import {beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';

const files = vi.hoisted(() => ({queued: [] as string[][]}));

vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/media/MediaFileQueue.js')>()),
  enqueueMediaFileDeletion: async (paths: string[]) => void files.queued.push(paths),
}));
vi.mock('../../database/prisma.js', async () => ({prisma: (await import('../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../services/S3Service.js', () => ({isS3Enabled: () => true, deleteObject: async () => undefined}));

const {pruneTemporaryUploads, MEDIA_UPLOAD_RETENTION_HOURS} = await import('../../services/media/PruneUploads.js');
const {processMediaJob, syncMediaScheduler} = await import('../media-processor.js');
const {MEDIA_PRUNE_EVERY_MS, MEDIA_PRUNE_JOB, MEDIA_PRUNE_SCHEDULER_ID} = await import('../../services/media/MediaFileQueue.js');

const prisma = getPrismaClient();
const HOUR = 3_600_000;
let counter = 0;

async function upload(workspaceId: string, hoursOld: number, extra: {postId?: string} = {}) {
  return prisma.media.create({
    data: {
      workspaceId,
      ...extra,
      uploadToken: extra.postId ? null : crypto.randomUUID(),
      type: 'image',
      path: `ws/prune-${++counter}-${Math.random()}.jpg`,
      originalFilename: 'a.jpg',
      mimeType: 'image/jpeg',
      size: BigInt(1),
      createdAt: new Date(Date.now() - hoursOld * HOUR),
    },
  });
}

// Ported from TryPost: tests/Feature/Media/PruneTemporaryUploadsTest.php. Crops and chunk files do not exist in Plunk
// (no server-side media processing), so only the upload prune applies.
describe('pruneTemporaryUploads', () => {
  beforeEach(() => {
    files.queued.length = 0;
  });

  it('deletes an upload past the retention with its file; younger and adopted ones are kept', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const post = await prisma.post.create({data: {workspaceId: workspace.id}});
    const expired = await upload(workspace.id, 25);
    const fresh = await upload(workspace.id, 23);
    const adopted = await upload(workspace.id, 72, {postId: post.id});

    expect(await pruneTemporaryUploads(new Date())).toEqual({uploads: 1});

    expect(await prisma.media.findUnique({where: {id: expired.id}})).toBeNull();
    expect(await prisma.media.count({where: {id: {in: [fresh.id, adopted.id]}}})).toBe(2);
    expect(files.queued).toEqual([[expired.path]]);
  });

  it('a pruned upload token no longer resolves (the save that follows reports it expired)', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const expired = await upload(workspace.id, 25);
    await pruneTemporaryUploads(new Date());
    expect(await prisma.media.findUnique({where: {uploadToken: expired.uploadToken!}})).toBeNull();
  });

  it('a dry run counts without deleting anything', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const expired = await upload(workspace.id, 25);
    expect(await pruneTemporaryUploads(new Date(), {dryRun: true})).toEqual({uploads: 1});
    expect(await prisma.media.findUnique({where: {id: expired.id}})).not.toBeNull();
    expect(files.queued).toEqual([]);
  });

  it('the job deletes through the queue after commit', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const expired = await upload(workspace.id, 30);
    expect(await processMediaJob({name: MEDIA_PRUNE_JOB, data: {}})).toEqual({uploads: 1});
    expect(await prisma.media.findUnique({where: {id: expired.id}})).toBeNull();
    expect(files.queued).toEqual([[expired.path]]);
  });

  it('refuses a retention below one hour', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const media = await upload(workspace.id, 1);
    await expect(pruneTemporaryUploads(new Date(), {retentionHours: 0})).rejects.toThrow(RangeError);
    expect(await prisma.media.findUnique({where: {id: media.id}})).not.toBeNull();
    expect(MEDIA_UPLOAD_RETENTION_HOURS).toBe(24);
  });

  it('is scheduled hourly under one fixed scheduler id', async () => {
    const upserts: unknown[][] = [];
    const removals: string[] = [];
    const queue = {upsertJobScheduler: async (...args: unknown[]) => void upserts.push(args), removeJobScheduler: async (id: string) => void removals.push(id)};
    await syncMediaScheduler(queue as never, true);
    expect(upserts[0]?.slice(0, 2)).toEqual([MEDIA_PRUNE_SCHEDULER_ID, {every: MEDIA_PRUNE_EVERY_MS}]);
    expect(MEDIA_PRUNE_EVERY_MS).toBe(HOUR);
    await syncMediaScheduler(queue as never, false);
    expect(removals).toEqual([MEDIA_PRUNE_SCHEDULER_ID]);
  });

  it('does not delete a row adopted between the read and the locked delete', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const post = await prisma.post.create({data: {workspaceId: workspace.id}});
    const racing = await upload(workspace.id, 25);
    const expired = await upload(workspace.id, 26);
    const original = prisma.media.findMany.bind(prisma.media);
    let adoptedOnce = false;
    const spy = vi.spyOn(prisma.media, 'findMany').mockImplementation(((args: Parameters<typeof original>[0]) => {
      const result = original(args);
      if (!adoptedOnce) {
        adoptedOnce = true;
        return result.then(async rows => {
          await prisma.media.update({where: {id: racing.id}, data: {postId: post.id, uploadToken: null}});
          return rows;
        });
      }
      return result;
    }) as never);

    expect((await pruneTemporaryUploads(new Date())).uploads).toBe(1);
    spy.mockRestore();

    expect((await prisma.media.findUniqueOrThrow({where: {id: racing.id}})).postId).toBe(post.id);
    expect(await prisma.media.findUnique({where: {id: expired.id}})).toBeNull();
    expect(files.queued).toEqual([[expired.path]]);
  });
});
