import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {applyEnv, bytesResponse, calls, dnsTable, flushRedis, JPEG, queued, resetHarness, restoreEnv, storage, stubFetch} from '../../controllers/__tests__/mediaSourcesHarness';

vi.mock('../../database/prisma.js', async () => ({prisma: (await import('../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../services/S3Service.js', async () => (await import('../../controllers/__tests__/mediaSourcesHarness')).s3Module());
vi.mock('../../services/media/MediaImportQueue.js', async importOriginal => (await import('../../controllers/__tests__/mediaSourcesHarness')).queueModule(importOriginal as never));
vi.mock('node:dns/promises', async () => (await import('../../controllers/__tests__/mediaSourcesHarness')).dnsModule());

const {startMediaImport, findImport, openJob, pullImportHeaders} = await import('../../services/media/MediaImports.js');
const {processMediaImportJob, importRemoteMediaFailed} = await import('../media-import-processor.js');
const {MEDIA_IMPORT_JOB, MEDIA_IMPORT_QUEUE, importTimeoutSeconds} = await import('../../services/media/MediaImportQueue.js');
const {redis} = await import('../../database/redis.js');
const prisma = getPrismaClient();
void dnsTable;

// Ported from TryPost: tests/Feature/Jobs/ImportRemoteMediaTest.php.
describe('ImportRemoteMedia job', () => {
  let workspaceId: string;
  let userId: string;
  beforeEach(async () => {
    applyEnv();
    resetHarness();
    await flushRedis();
    const {user, workspace} = await factories.createUserWithWorkspace();
    workspaceId = workspace.id;
    userId = user.id;
  });
  afterEach(() => {
    restoreEnv();
    vi.unstubAllGlobals();
  });
  const file = (overrides: Record<string, unknown> = {}) => ({url: 'https://media1.giphy.com/media/a/giphy.gif', filename: 'giphy-a.gif', allowedHosts: ['*.giphy.com'], source: 'giphy' as const, sourceMeta: {gif_id: 'a'}, ...overrides});
  const run = async (index = 0) => processMediaImportJob({name: queued[index]!.name, data: {sealed: queued[index]!.sealed}});

  it('starting an import queues an encrypted job and records it as pending', async () => {
    const [importId] = await startMediaImport(userId, workspaceId, file({headers: {Authorization: 'Bearer secret-token'}}), ['image']);
    expect(await findImport(importId!, userId, workspaceId)).toMatchObject({status: 'pending', mediaId: null});
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({name: MEDIA_IMPORT_JOB, importId});
    expect(queued[0]!.sealed).not.toContain('giphy');
    const payload = openJob<{file: {url: string; headers: Record<string, string>}}>(queued[0]!.sealed);
    expect(payload.file.url).toBe('https://media1.giphy.com/media/a/giphy.gif');
    expect(JSON.stringify(payload)).not.toContain('secret-token');
    expect(await pullImportHeaders(importId!)).toEqual({Authorization: 'Bearer secret-token'});
  });

  it('a successful job ends done with one temporary upload the status endpoint returns', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const [importId] = await startMediaImport(userId, workspaceId, file(), ['image']);
    await run();
    const entry = await findImport(importId!, userId, workspaceId);
    expect(entry?.status).toBe('done');
    const rows = await prisma.media.findMany({where: {workspaceId}});
    expect(rows).toHaveLength(1);
    expect(entry?.mediaId).toBe(rows[0]!.id);
    expect(rows[0]).toMatchObject({postId: null, mimeType: 'image/jpeg'});
    expect(rows[0]!.uploadToken).not.toBeNull();
  });

  it('a disallowed host ends failed with host_not_allowed', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const [importId] = await startMediaImport(userId, workspaceId, file({url: 'https://evil.example/a.gif'}), ['image']);
    await run();
    expect(await findImport(importId!, userId, workspaceId)).toMatchObject({status: 'failed', reason: 'host_not_allowed'});
    expect(calls).toHaveLength(0);
  });

  it('a job that dies marks the import failed', async () => {
    stubFetch(() => bytesResponse(JPEG));
    storage.failPut = true;
    const [importId] = await startMediaImport(userId, workspaceId, file(), ['image']);
    await expect(run()).rejects.toThrow('storage down');
    expect(await findImport(importId!, userId, workspaceId)).toMatchObject({status: 'failed', reason: 'unreachable'});
    // The worker's failed hook (a crash or the timeout) does the same on its own.
    const [second] = await startMediaImport(userId, workspaceId, file(), ['image']);
    await importRemoteMediaFailed(openJob(queued[1]!.sealed));
    expect((await findImport(second!, userId, workspaceId))?.status).toBe('failed');
  });

  it('a deleted workspace ends failed', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const [importId] = await startMediaImport(userId, workspaceId, file(), ['image']);
    await prisma.membership.deleteMany({where: {workspaceId}});
    await prisma.workspace.delete({where: {id: workspaceId}});
    await run();
    expect(await findImport(importId!, userId, workspaceId)).toMatchObject({status: 'failed', reason: 'unreachable'});
  });

  it('the job runs on the media-imports queue', async () => {
    expect(MEDIA_IMPORT_QUEUE).toBe('media-imports');
    expect(importTimeoutSeconds()).toBe(600);
    process.env.MEDIA_IMPORT_TIMEOUT_SECONDS = '90';
    expect(importTimeoutSeconds()).toBe(90);
  });

  it('the transfer gets a deadline well inside the job timeout and follows redirects', async () => {
    process.env.MEDIA_IMPORT_TIMEOUT_SECONDS = '20';
    const seen: number[] = [];
    stubFetch((url, call) => {
      void call;
      seen.push(Date.now());
      return url.pathname === '/media/a/giphy.gif' ? new Response(null, {status: 302, headers: {Location: '/media/b/final.gif'}}) : bytesResponse(JPEG);
    });
    const [importId] = await startMediaImport(userId, workspaceId, file(), ['image']);
    const before = Date.now();
    await run();
    expect((await findImport(importId!, userId, workspaceId))?.status).toBe('done');
    expect(calls).toHaveLength(2);
    expect(Math.max(...seen) - before).toBeLessThan(10_000);
  });

  it('a user who lost access by the time the job runs gets nothing imported', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const [importId] = await startMediaImport(userId, workspaceId, file(), ['image']);
    await prisma.membership.delete({where: {userId_workspaceId: {userId, workspaceId}}});
    await run();
    expect(await findImport(importId!, userId, workspaceId)).toMatchObject({status: 'failed', reason: 'unreachable'});
    expect(calls).toHaveLength(0);
    expect(await prisma.media.count()).toBe(0);
    expect(await redis.exists(`media-import-headers:${importId}`)).toBe(0);
  });
});
