import {readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {applyEnv, bytesResponse, calls, dnsModule, dnsTable, GIF, HEIC, JPEG, MP4, PNG, resetHarness, restoreEnv, s3Module, storage, stubFetch, TEXT} from '../../../controllers/__tests__/mediaSourcesHarness';

vi.mock('../../../database/prisma.js', async () => ({prisma: (await import('../../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../S3Service.js', async () => (await import('../../../controllers/__tests__/mediaSourcesHarness')).s3Module());
vi.mock('node:dns/promises', async () => (await import('../../../controllers/__tests__/mediaSourcesHarness')).dnsModule());

const {importRemoteFile, importFilename, sniffMime} = await import('../RemoteMediaImporter.js');
const prisma = getPrismaClient();
const leftovers = () => readdirSync(tmpdir()).filter(name => name.startsWith('plunk-media-'));
void s3Module;
void dnsModule;

// Ported from TryPost: tests/Feature/Media/RemoteMediaImporterTest.php. The importer streams to a temporary file and stores it in the bucket;
// nothing is decoded (plan section 11), so the type comes from the file's signature.
describe('RemoteMediaImporter', () => {
  let workspaceId: string;
  beforeEach(async () => {
    applyEnv();
    resetHarness();
    workspaceId = (await factories.createUserWithWorkspace()).workspace.id;
  });
  afterEach(() => {
    restoreEnv();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const file = (overrides: Record<string, unknown> = {}) => ({url: 'https://images.unsplash.test/p.jpg', filename: 'p.jpg', allowedHosts: ['images.unsplash.test'], ...overrides});

  it('imports each type as a temporary upload with its source meta', async () => {
    stubFetch(url => (url.pathname.endsWith('.mp4') ? bytesResponse(MP4) : url.pathname.endsWith('.gif') ? bytesResponse(GIF) : bytesResponse(JPEG)));
    for (const [name, kind, mime] of [['a.jpg', 'image', 'image/jpeg'], ['b.gif', 'image', 'image/gif'], ['c.mp4', 'video', 'video/mp4']] as const) {
      const result = await importRemoteFile(workspaceId, file({url: `https://images.unsplash.test/${name}`, filename: name, source: 'unsplash', sourceMeta: {photo_id: 'x1'}}), ['image', 'video']);
      expect(result.failure).toBeUndefined();
      const row = result.media!;
      expect(row).toMatchObject({type: kind, mimeType: mime, originalFilename: name, workspaceId, postId: null});
      expect(row.uploadToken).toMatch(/^[0-9a-f-]{36}$/);
      expect(row.meta).toMatchObject({source: 'unsplash', source_meta: {photo_id: 'x1'}});
      expect(storage.puts.get(row.path)).toMatchObject({contentType: mime});
    }
    expect(leftovers()).toEqual([]);
  });

  it('a host outside the allowlist fails without a request', async () => {
    stubFetch(() => bytesResponse(JPEG));
    expect(await importRemoteFile(workspaceId, file({url: 'https://evil.example/p.jpg'}), ['image'])).toEqual({failure: 'host_not_allowed'});
    expect(calls).toHaveLength(0);
  });

  it('a wildcard host matches subdomains only', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const wildcard = {allowedHosts: ['*.cdn.test']};
    expect(await importRemoteFile(workspaceId, file({url: 'https://cdn.test/p.jpg', ...wildcard}), ['image'])).toEqual({failure: 'host_not_allowed'});
    expect(await importRemoteFile(workspaceId, file({url: 'https://evilcdn.test/p.jpg', ...wildcard}), ['image'])).toEqual({failure: 'host_not_allowed'});
    expect((await importRemoteFile(workspaceId, file({url: 'https://a.cdn.test/p.jpg', ...wildcard}), ['image'])).media).toBeDefined();
  });

  it('a redirect to a disallowed host fails and the second host is never requested', async () => {
    stubFetch(url => (url.host === 'images.unsplash.test' ? new Response(null, {status: 302, headers: {Location: 'https://evil.example/p.jpg'}}) : bytesResponse(JPEG)));
    expect(await importRemoteFile(workspaceId, file(), ['image'], {followRedirects: true})).toEqual({failure: 'host_not_allowed'});
    expect(calls.map(call => new URL(call.url).host)).toEqual(['images.unsplash.test']);
  });

  it('a redirect within the allowlist is followed', async () => {
    stubFetch(url => (url.pathname === '/p.jpg' ? new Response(null, {status: 302, headers: {Location: '/final.jpg'}}) : bytesResponse(JPEG)));
    const result = await importRemoteFile(workspaceId, file(), ['image'], {followRedirects: true});
    expect(result.media?.mimeType).toBe('image/jpeg');
    expect(calls).toHaveLength(2);
  });

  it('redirects are refused unless asked for, and the target is never requested', async () => {
    stubFetch(url => (url.pathname === '/p.jpg' ? new Response(null, {status: 302, headers: {Location: '/final.jpg'}}) : bytesResponse(JPEG)));
    expect(await importRemoteFile(workspaceId, file(), ['image'])).toEqual({failure: 'unreachable'});
    expect(calls).toHaveLength(1);
  });

  it('a transfer that runs past its deadline fails as unreachable and leaves no row or temp file', async () => {
    stubFetch(() => bytesResponse(JPEG));
    expect(await importRemoteFile(workspaceId, file(), ['image'], {deadline: new Date(Date.now() - 1)})).toEqual({failure: 'unreachable'});
    stubFetch(async () => {
      await new Promise(resolve => setTimeout(resolve, 200));
      return bytesResponse(JPEG);
    });
    expect(await importRemoteFile(workspaceId, file(), ['image'], {deadline: new Date(Date.now() + 40)})).toEqual({failure: 'unreachable'});
    expect(await prisma.media.count()).toBe(0);
    expect(leftovers()).toEqual([]);
  });

  it('a transfer that ends past its deadline stores nothing', async () => {
    const now = Date.now();
    let later = false;
    vi.spyOn(Date, 'now').mockImplementation(() => (later ? now + 120_000 : now));
    stubFetch(() => {
      later = true;
      return bytesResponse(JPEG);
    });
    expect(await importRemoteFile(workspaceId, file(), ['image'], {deadline: new Date(now + 60_000)})).toEqual({failure: 'unreachable'});
    expect(storage.puts.size).toBe(0);
    expect(await prisma.media.count()).toBe(0);
  });

  it('a private address fails without a request', async () => {
    stubFetch(() => bytesResponse(JPEG));
    expect(await importRemoteFile(workspaceId, file({url: 'http://127.0.0.1/p.jpg', allowedHosts: null}), ['image'])).toEqual({failure: 'unreachable'});
    dnsTable['internal.unsplash.test'] = '10.0.0.5';
    expect(await importRemoteFile(workspaceId, file({url: 'https://internal.unsplash.test/p.jpg', allowedHosts: null}), ['image'])).toEqual({failure: 'unreachable'});
    expect(calls).toHaveLength(0);
  });

  it('HEIC bytes labelled as PNG are refused while conversion is off', async () => {
    stubFetch(() => bytesResponse(HEIC, 200, {'Content-Type': 'image/png'}));
    expect(sniffMime(HEIC)).toBe('image/heic');
    expect(await importRemoteFile(workspaceId, file({filename: 'p.png'}), ['image'])).toEqual({failure: 'type_not_allowed'});
    expect(storage.puts.size).toBe(0);
  });

  it('a type outside the allowed types is refused', async () => {
    stubFetch(() => bytesResponse(MP4, 200, {'Content-Type': 'image/jpeg'}));
    expect(await importRemoteFile(workspaceId, file(), ['image'])).toEqual({failure: 'type_not_allowed'});
    stubFetch(() => bytesResponse(TEXT, 200, {'Content-Type': 'image/png'}));
    expect(await importRemoteFile(workspaceId, file(), ['image'])).toEqual({failure: 'type_not_allowed'});
    expect(await importRemoteFile(workspaceId, file(), [])).toEqual({failure: 'type_not_allowed'});
  });

  it('an image over its cap fails and leaves no row, stored file or temp file', async () => {
    const big = Buffer.concat([JPEG, Buffer.alloc(10 * 1024 * 1024)]);
    stubFetch(() => bytesResponse(big));
    expect(await importRemoteFile(workspaceId, file(), ['image'])).toEqual({failure: 'too_large'});
    stubFetch(() => bytesResponse(big, 200, {'Content-Length': String(big.length)}));
    expect(await importRemoteFile(workspaceId, file(), ['image'])).toEqual({failure: 'too_large'});
    expect(await prisma.media.count()).toBe(0);
    expect(storage.puts.size).toBe(0);
    expect(leftovers()).toEqual([]);
  });

  it('an unsuccessful response is unreachable', async () => {
    stubFetch(() => new Response('nope', {status: 500}));
    expect(await importRemoteFile(workspaceId, file(), ['image'])).toEqual({failure: 'unreachable'});
    stubFetch(() => new Response(null, {status: 200}));
    expect(await importRemoteFile(workspaceId, file(), ['image'])).toEqual({failure: 'unreachable'});
  });

  it('custom headers are sent', async () => {
    stubFetch(() => bytesResponse(PNG));
    await importRemoteFile(workspaceId, file({headers: {Authorization: 'Bearer abc'}}), ['image']);
    expect(calls[0]!.headers.authorization).toBe('Bearer abc');
  });

  it('the filename is basenamed, capped at 255 characters and falls back to the MIME extension', async () => {
    stubFetch(() => bytesResponse(PNG));
    expect(importFilename('../../etc/passwd.png', 'image/png')).toBe('passwd.png');
    expect(importFilename('C:\\dir\\photo.png', 'image/png')).toBe('photo.png');
    expect(importFilename('', 'image/png')).toBe('download.png');
    expect(importFilename('..', 'video/mp4')).toBe('download.mp4');
    const long = importFilename(`${'a'.repeat(400)}.jpeg`, 'image/jpeg');
    expect([...long]).toHaveLength(255);
    expect(long.endsWith('.jpeg')).toBe(true);
    const stored = await importRemoteFile(workspaceId, file({filename: '/x/y/'}), ['image']);
    expect(stored.media?.originalFilename).toBe('download.png');
  });
});
