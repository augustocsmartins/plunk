import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {CANVA, canvaProvider} from '../../controllers/__tests__/mediaCanvaHarness';
import {applyEnv, bytesResponse, calls, flushRedis, jsonResponse, PNG, queued, resetHarness, restoreEnv, storage, stubFetch} from '../../controllers/__tests__/mediaSourcesHarness';

const files = vi.hoisted(() => ({queued: [] as string[][]}));
vi.mock('../../database/prisma.js', async () => ({prisma: (await import('../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../services/S3Service.js', async () => (await import('../../controllers/__tests__/mediaSourcesHarness')).s3Module());
vi.mock('../../services/media/MediaImportQueue.js', async importOriginal => (await import('../../controllers/__tests__/mediaSourcesHarness')).queueModule(importOriginal as never));
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => ({...(await importOriginal<typeof import('../../services/media/MediaFileQueue.js')>()), enqueueMediaFileDeletion: async (paths: string[]) => void files.queued.push(paths)}));
vi.mock('node:dns/promises', async () => (await import('../../controllers/__tests__/mediaSourcesHarness')).dnsModule());

const {exportCanvaDesign} = await import('../../services/media/ExportCanvaDesign.js');
const {processMediaImportJob} = await import('../media-import-processor.js');
const {CANVA_EXPORT_JOB, MEDIA_IMPORT_QUEUE} = await import('../../services/media/MediaImportQueue.js');
const {pendingImport, findImport, sealJob} = await import('../../services/media/MediaImports.js');
const {pruneTemporaryUploads} = await import('../../services/media/PruneUploads.js');
const {mediaSecretKey} = await import('../../services/media/sources/MediaSources.js');
const {encryptSocialToken} = await import('../../services/social/socialTokenCrypto.js');
const prisma = getPrismaClient();

const seal = (value: string) => encryptSocialToken(value, mediaSecretKey());
const noSleep = async () => undefined;
let workspaceId: string;
let userId: string;
let connectionId: string;
const IMPORT = '8f1c1c1e-1b0e-4c53-9d0e-2a2d6d6a8c09';

beforeEach(async () => {
  applyEnv();
  resetHarness();
  files.queued.length = 0;
  await flushRedis();
  const {user, workspace} = await factories.createUserWithWorkspace();
  workspaceId = workspace.id;
  userId = user.id;
  connectionId = (await prisma.mediaSourceConnection.create({data: {userId, source: 'canva', externalUserId: 'U1', externalTeamId: 'T1', accessToken: seal(CANVA.access), refreshToken: seal(CANVA.refresh), expiresAt: new Date(Date.now() + 3_600_000)}})).id;
  await pendingImport(IMPORT, userId, workspaceId);
});
afterEach(() => {
  restoreEnv();
  vi.unstubAllGlobals();
});

const payload = (overrides: Record<string, unknown> = {}) => ({importId: IMPORT, connectionId, designId: 'D1', workspaceId, userId, ...overrides});
const exportApi = (steps: Array<{status: string; urls?: string[]}>, download: () => Response = () => bytesResponse(PNG), extra: Parameters<typeof canvaProvider>[0] = () => undefined) => {
  let polled = 0;
  stubFetch(
    canvaProvider(async (url, call) => {
      const custom = await extra(url, call);
      if (custom) return custom;
      if (url.pathname.endsWith('/exports') && call.method === 'POST') return jsonResponse({job: {id: 'job-1', status: 'in_progress'}});
      if (url.pathname.endsWith('/exports/job-1')) return jsonResponse({job: {id: 'job-1', ...(steps[Math.min(polled++, steps.length - 1)] ?? {status: 'in_progress'})}});
      if (url.hostname.endsWith('canva.test') && url.hostname !== 'api.canva.test') return download();
      return undefined;
    }),
  );
};
const done = {status: 'success', urls: ['https://export.canva.test/D1-page-1.png']};
const outcome = async () => findImport(IMPORT, userId, workspaceId);

// Ported from TryPost: tests/Feature/Jobs/ExportCanvaDesignTest.php.
describe('ExportCanvaDesign job', () => {
  it('the export job runs on the media-imports queue', async () => {
    expect(MEDIA_IMPORT_QUEUE).toBe('media-imports');
    expect(CANVA_EXPORT_JOB).toBe('export-canva');
    const {enqueueMediaImport} = await import('../../services/media/MediaImportQueue.js');
    await enqueueMediaImport(CANVA_EXPORT_JOB, sealJob(payload()), IMPORT);
    expect(queued[0]).toMatchObject({name: 'export-canva', importId: IMPORT});
  });

  it('a finished PNG export of page 1 becomes one temporary upload with the design id', async () => {
    exportApi([{status: 'in_progress'}, done]);
    await exportCanvaDesign(payload(), {sleep: noSleep});
    const start = calls.find(call => call.url.endsWith('/exports') && call.method === 'POST')!;
    expect(JSON.parse(start.body!)).toEqual({design_id: 'D1', format: {type: 'png', pages: [1]}});
    const entry = await outcome();
    expect(entry?.status).toBe('done');
    const rows = await prisma.media.findMany({where: {workspaceId}});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({id: entry!.mediaId, originalFilename: 'canva-D1.png', mimeType: 'image/png', postId: null});
    expect(rows[0]!.uploadToken).not.toBeNull();
    expect(rows[0]!.meta).toMatchObject({source: 'canva', source_meta: {design_id: 'D1'}});
  });

  it('an unused Canva upload is pruned after the retention window', async () => {
    exportApi([done]);
    await exportCanvaDesign(payload(), {sleep: noSleep});
    const row = (await prisma.media.findFirst({where: {workspaceId}}))!;
    expect((await pruneTemporaryUploads(new Date())).uploads).toBe(0);
    expect((await pruneTemporaryUploads(new Date(Date.now() + 25 * 3_600_000))).uploads).toBe(1);
    expect(await prisma.media.count()).toBe(0);
    expect(files.queued.flat()).toContain(row.path);
  });

  it('a failed export fails the import', async () => {
    exportApi([{status: 'failed'}]);
    await exportCanvaDesign(payload(), {sleep: noSleep});
    expect(await outcome()).toMatchObject({status: 'failed', reason: 'canva_export_failed'});
    expect(await prisma.media.count()).toBe(0);
  });

  it('an export still running past the export timeout fails the import', async () => {
    applyEnv({CANVA_EXPORT_TIMEOUT_SECONDS: '3', CANVA_EXPORT_POLL_SECONDS: '1'});
    exportApi([{status: 'in_progress'}]);
    const naps: number[] = [];
    const start = Date.now();
    await exportCanvaDesign(payload(), {sleep: async seconds => void naps.push(seconds)});
    expect(await outcome()).toMatchObject({status: 'failed', reason: 'canva_export_failed'});
    // The poll loop gave up on its own deadline, not after sleeping forever.
    expect(Date.now() - start).toBeLessThan(5000);
    expect(naps.length).toBeGreaterThan(0);
  });

  it('an export URL outside the Canva download hosts is never fetched', async () => {
    exportApi([{status: 'success', urls: ['https://evil.example/D1.png']}]);
    await exportCanvaDesign(payload(), {sleep: noSleep});
    expect(await outcome()).toMatchObject({status: 'failed', reason: 'host_not_allowed'});
    expect(calls.some(call => call.url.includes('evil.example'))).toBe(false);
  });

  it('an export URL on a wildcard Canva host is fetched', async () => {
    exportApi([{status: 'success', urls: ['https://export-1.cdn.canva.test/D1.png']}]);
    await exportCanvaDesign(payload(), {sleep: noSleep});
    expect((await outcome())?.status).toBe('done');
    expect(calls.some(call => call.url === 'https://export-1.cdn.canva.test/D1.png')).toBe(true);
  });

  it('an expired access token is refreshed before exporting', async () => {
    await prisma.mediaSourceConnection.update({where: {id: connectionId}, data: {expiresAt: new Date(Date.now() - 1000)}});
    exportApi([done], () => bytesResponse(PNG), url => (url.pathname.endsWith('/oauth/token') ? jsonResponse({access_token: 'fresh-access', refresh_token: 'fresh-refresh', expires_in: 14_400}) : undefined));
    await exportCanvaDesign(payload(), {sleep: noSleep});
    expect(calls.findIndex(call => call.url.endsWith('/oauth/token'))).toBeLessThan(calls.findIndex(call => call.url.endsWith('/exports')));
    expect(calls.find(call => call.url.endsWith('/exports'))!.headers.authorization).toBe('Bearer fresh-access');
    expect((await outcome())?.status).toBe('done');
  });

  it('a refresh another worker already did is reused instead of spending the rotated token', async () => {
    await prisma.mediaSourceConnection.update({where: {id: connectionId}, data: {expiresAt: new Date(Date.now() - 1000)}});
    exportApi([done], () => bytesResponse(PNG), async url => {
      if (!url.pathname.endsWith('/oauth/token')) return undefined;
      await prisma.mediaSourceConnection.update({where: {id: connectionId}, data: {accessToken: seal('other-worker-access'), refreshToken: seal('other-worker-refresh'), expiresAt: new Date(Date.now() + 3_600_000)}});
      return jsonResponse({error: 'invalid_grant'}, 400);
    });
    await exportCanvaDesign(payload(), {sleep: noSleep});
    expect(calls.find(call => call.url.endsWith('/exports'))!.headers.authorization).toBe('Bearer other-worker-access');
    expect((await outcome())?.status).toBe('done');
    expect(await prisma.mediaSourceConnection.count()).toBe(1);
  });

  it('a revoked refresh token deletes the connection and fails the import', async () => {
    await prisma.mediaSourceConnection.update({where: {id: connectionId}, data: {expiresAt: new Date(Date.now() - 1000)}});
    exportApi([done], () => bytesResponse(PNG), url => (url.pathname.endsWith('/oauth/token') ? jsonResponse({error: 'invalid_grant'}, 400) : undefined));
    await exportCanvaDesign(payload(), {sleep: noSleep});
    expect(await prisma.mediaSourceConnection.count()).toBe(0);
    expect(await outcome()).toMatchObject({status: 'failed', reason: 'canva_export_failed'});
  });

  it('a connection of another user or a lost workspace access fails without calling Canva', async () => {
    exportApi([done]);
    const other = await factories.createUser();
    await exportCanvaDesign(payload({userId: other.id}), {sleep: noSleep});
    expect(await outcome()).toMatchObject({status: 'failed', reason: 'canva_export_failed'});
    await pendingImport(IMPORT, userId, workspaceId);
    await prisma.membership.delete({where: {userId_workspaceId: {userId, workspaceId}}});
    await exportCanvaDesign(payload(), {sleep: noSleep});
    expect(await outcome()).toMatchObject({status: 'failed', reason: 'canva_export_failed'});
    await prisma.membership.create({data: {userId, workspaceId, role: 'ADMIN'}});
    await pendingImport(IMPORT, userId, workspaceId);
    await exportCanvaDesign(payload({connectionId: crypto.randomUUID()}), {sleep: noSleep});
    expect(await outcome()).toMatchObject({status: 'failed'});
    expect(calls).toHaveLength(0);
  });

  it('a crashed export job fails the import', async () => {
    exportApi([done]);
    storage.failPut = true;
    await expect(processMediaImportJob({name: CANVA_EXPORT_JOB, data: {sealed: sealJob(payload())}})).rejects.toThrow('storage down');
    expect(await outcome()).toMatchObject({status: 'failed', reason: 'canva_export_failed'});
  });
});
