import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {getPrismaClient, factories} from '../../../../../test/helpers';
import {applyEnv, buildApp, bytesResponse, calls, flushRedis, JPEG, jsonResponse, queued, resetHarness, restoreEnv, sessionFor, storage, stubFetch, TEXT} from './mediaSourcesHarness';

vi.mock('../../database/prisma.js', async () => ({prisma: (await import('../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../services/S3Service.js', async () => (await import('./mediaSourcesHarness')).s3Module());
vi.mock('../../services/media/MediaImportQueue.js', async importOriginal => (await import('./mediaSourcesHarness')).queueModule(importOriginal as never));
vi.mock('node:dns/promises', async () => (await import('./mediaSourcesHarness')).dnsModule());

const {MediaUnsplash} = await import('../MediaUnsplash.js');
const {MediaImport} = await import('../MediaImport.js');
const {processMediaImportJob} = await import('../../jobs/media-import-processor.js');
const app = await buildApp(new MediaUnsplash(), new MediaImport());
const prisma = getPrismaClient();

const photo = (id: string) => ({
  id,
  urls: {small: `https://images.unsplash.test/${id}?w=400`, regular: `https://images.unsplash.test/${id}?w=1080`, full: `https://images.unsplash.test/${id}`},
  links: {download_location: `https://api.unsplash.test/photos/${id}/download`},
  alt_description: `photo ${id}`,
  width: 4000,
  height: 3000,
  user: {name: 'Ada Lens', links: {html: 'https://unsplash.test/@ada'}},
});

// Ported from TryPost: tests/Feature/Media/MediaUploadControllerTest.php and UploadHardeningTest.php (the Unsplash cases).
describe('Unsplash picker', () => {
  let workspaceId: string;
  let cookie: string;
  beforeEach(async () => {
    applyEnv();
    resetHarness();
    await flushRedis();
    const {user, workspace} = await factories.createUserWithWorkspace();
    workspaceId = workspace.id;
    cookie = await sessionFor(user.id);
  });
  afterEach(() => {
    restoreEnv();
    vi.unstubAllGlobals();
  });
  const get = (path: string) => request(app).get(`/workspaces/${workspaceId}/media/unsplash/${path}`).set('Cookie', cookie);
  const body = (overrides: Record<string, unknown> = {}) => ({
    source: 'unsplash',
    url: 'https://images.unsplash.test/abc?w=1080',
    filename: 'unsplash-abc.jpg',
    download_location: 'https://api.unsplash.test/photos/abc/download',
    photo_id: 'abc',
    author_name: 'Ada Lens',
    author_url: 'https://unsplash.test/@ada?utm_source=plunk',
    ...overrides,
  });
  const pick = (overrides: Record<string, unknown> = {}) => request(app).post(`/workspaces/${workspaceId}/media/imports`).set('Cookie', cookie).send(body(overrides));
  const runQueued = async () => {
    const job = queued.shift()!;
    await processMediaImportJob({name: job.name, data: {sealed: job.sealed}});
    return request(app).get(`/workspaces/${workspaceId}/media/imports/${job.importId}`).set('Cookie', cookie);
  };

  it('an unsplash photo imports through the queue as a temporary upload and sends the tracking hit', async () => {
    stubFetch(url => (url.host === 'api.unsplash.test' ? jsonResponse({url: 'x'}) : bytesResponse(JPEG)));
    expect((await pick()).status).toBe(202);
    const status = await runQueued();
    expect(status.body.data.status).toBe('done');
    expect(status.body.data.media.meta).toMatchObject({source: 'unsplash', source_meta: {photo_id: 'abc', author_name: 'Ada Lens', download_location: 'https://api.unsplash.test/photos/abc/download'}});
    const track = calls.find(call => call.url.includes('/download'));
    expect(track?.headers.authorization).toBe('Client-ID unsplash-test-key');
    expect(await prisma.media.count({where: {workspaceId, postId: null}})).toBe(1);
  });

  it('the attribution is required and the author link stays on the unsplash website', async () => {
    expect((await pick({author_name: undefined})).status).toBe(422);
    expect((await pick({photo_id: undefined})).status).toBe(422);
    expect((await pick({author_url: 'https://evil.example/@ada'})).status).toBe(422);
    expect((await pick({download_location: 'https://evil.example/download'})).status).toBe(422);
    expect((await pick({author_url: undefined})).status).toBe(202);
  });

  it('unsplash picks are refused while unsplash is not configured', async () => {
    applyEnv({UNSPLASH_ACCESS_KEY: undefined});
    expect((await pick()).status).toBe(422);
    expect(queued).toHaveLength(0);
  });

  it('unsplash search and trending are served under media', async () => {
    stubFetch(url => (url.pathname === '/photos' ? jsonResponse([photo('t1')]) : jsonResponse({results: [photo('s1')], total: 1, total_pages: 1})));
    expect((await get('search?query=sea')).body.data).toMatchObject({total: 1, total_pages: 1, results: [{id: 's1'}]});
    const trending = await get('trending');
    expect(trending.body.data.results[0]).toMatchObject({id: 't1', url_small: 'https://images.unsplash.test/t1?w=400', width: 4000});
    expect(new URL(calls[1]!.url).searchParams.get('order_by')).toBe('popular');
    expect((await request(app).get(`/workspaces/${workspaceId}/media/unsplash/search?query=sea`)).status).toBe(401);
  });

  it('an unsplash body that is not an image fails the import whatever its content type says', async () => {
    stubFetch(() => bytesResponse(TEXT, 200, {'Content-Type': 'image/jpeg'}));
    await pick();
    expect((await runQueued()).body.data).toMatchObject({status: 'failed', reason: 'type_not_allowed', media: null});
  });

  it('an unsplash photo over the image cap is rejected and leaves no row or file', async () => {
    stubFetch(() => bytesResponse(Buffer.concat([JPEG, Buffer.alloc(10 * 1024 * 1024)])));
    await pick();
    expect((await runQueued()).body.data).toMatchObject({status: 'failed', reason: 'too_large'});
    expect(await prisma.media.count()).toBe(0);
    expect(storage.puts.size).toBe(0);
  });

  it('unsplash results carry referral links for the photographer and unsplash', async () => {
    stubFetch(() => jsonResponse({results: [photo('r1')], total: 1, total_pages: 1}));
    const result = (await get('search?query=ref')).body.data.results[0];
    expect(result.author).toEqual({name: 'Ada Lens', url: 'https://unsplash.test/@ada?utm_source=plunk&utm_medium=referral'});
    expect(result.unsplash_url).toBe('https://unsplash.test/?utm_source=plunk&utm_medium=referral');
    expect(result.download_location).toBe('https://api.unsplash.test/photos/r1/download');
  });

  it('an unsplash search failure is an error, not an empty result, and searches every orientation', async () => {
    stubFetch(() => new Response('rate limited', {status: 403}));
    const failed = await get('search?query=sea');
    expect(failed.status).toBe(503);
    expect(failed.body.message).toMatch(/Unsplash/);
    stubFetch(() => jsonResponse({results: [], total: 0, total_pages: 0}));
    await get('search?query=sea');
    const url = new URL(calls[0]!.url);
    expect([...url.searchParams.keys()].sort()).toEqual(['page', 'per_page', 'query']);
  });

  it('unsplash browsing is throttled per user', async () => {
    stubFetch(() => jsonResponse({results: [], total: 0, total_pages: 0}));
    for (let i = 0; i < 30; i += 1) expect((await get(`search?query=q${i}`)).status).toBe(200);
    expect((await get('search?query=more')).status).toBe(429);
    const other = await factories.createUserWithWorkspace();
    await request(app).get(`/workspaces/${other.workspace.id}/media/unsplash/search?query=free`).set('Cookie', await sessionFor(other.user.id)).expect(200);
  });

  it('unsplash picks share the media imports throttle', async () => {
    for (let i = 0; i < 30; i += 1) expect((await pick({photo_id: `p${i}`})).status).toBe(202);
    expect((await pick()).status).toBe(429);
  });

  it('unsplash search and trending reject pages past the cap', async () => {
    stubFetch(() => jsonResponse([]));
    expect((await get('search?query=sea&page=101')).status).toBe(422);
    expect((await get('trending?page=101')).status).toBe(422);
    expect((await get('trending?page=0')).status).toBe(422);
    expect((await get('trending?page=100')).status).toBe(200);
  });

  it('unsplash results are cached per query, page and page size', async () => {
    stubFetch(() => jsonResponse({results: [photo('c1')], total: 1, total_pages: 1}));
    await get('search?query=Sea');
    await get('search?query=%20sea%20');
    expect(calls).toHaveLength(1);
    await get('search?query=sea&page=2');
    await get('search?query=lake');
    expect(calls).toHaveLength(3);
  });
});
