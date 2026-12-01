import {beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';

const files = vi.hoisted(() => ({queued: [] as string[][], removed: [] as string[], failQueue: false}));

vi.mock('../MediaFileQueue.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../MediaFileQueue.js')>()),
  enqueueMediaFileDeletion: async (paths: string[]) => void files.queued.push(paths),
}));
vi.mock('../../../database/prisma.js', async () => ({prisma: (await import('../../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../S3Service.js', () => ({deleteObject: async (key: string) => void files.removed.push(key), isS3Enabled: () => true}));

const {deleteOrphanedMediaFiles, withMediaDeletion, MEDIA_DELETE_CHUNK} = await import('../DeleteMedia.js');
const {MEDIA_FILE_JOB_OPTIONS, MEDIA_FILE_BACKOFF_SECONDS, mediaFileBackoffMs} = await import('../MediaFileQueue.js');
const {processMediaJob} = await import('../../../jobs/media-processor.js');

const prisma = getPrismaClient();
let counter = 0;

async function seed() {
  const {workspace} = await factories.createUserWithWorkspace();
  const post = await prisma.post.create({data: {workspaceId: workspace.id}});
  const other = await prisma.post.create({data: {workspaceId: workspace.id}});
  const idea = await prisma.idea.create({data: {workspaceId: workspace.id, title: 'idea'}});
  return {workspace, post, other, idea};
}

const row = (workspaceId: string, owner: {postId?: string; ideaId?: string} = {}, path = `ws/${++counter}-${Math.random()}.jpg`) =>
  prisma.media.create({data: {workspaceId, ...owner, type: 'image', path, originalFilename: 'a.jpg', mimeType: 'image/jpeg', size: BigInt(10)}});

// Ported from TryPost: tests/Feature/Media/DeleteOwnedMediaTest.php (DeleteOwnedMedia / DeleteOrphanedMediaFiles / DeleteMediaFiles).
describe('DeleteMedia', () => {
  beforeEach(() => {
    files.queued.length = 0;
    files.removed.length = 0;
  });

  it('forPosts deletes the post rows and queues their files after commit, and leaves other posts alone', async () => {
    const {workspace, post, other} = await seed();
    const owned = await row(workspace.id, {postId: post.id});
    const kept = await row(workspace.id, {postId: other.id});

    await withMediaDeletion(async deleter => {
      expect(await deleter.forPosts([post.id])).toBe(1);
      expect(files.queued).toEqual([]);
    });

    expect(await prisma.media.findUnique({where: {id: owned.id}})).toBeNull();
    expect(await prisma.media.findUnique({where: {id: kept.id}})).not.toBeNull();
    expect(files.queued).toEqual([[owned.path]]);
    await processMediaJob({name: 'delete-files', data: {paths: files.queued[0]}});
    expect(files.removed).toEqual([owned.path]);
  });

  it('removes a post with its rows once the media is purged (restrict otherwise)', async () => {
    const {workspace, post} = await seed();
    const first = await row(workspace.id, {postId: post.id});
    const second = await row(workspace.id, {postId: post.id});

    await expect(prisma.post.delete({where: {id: post.id}})).rejects.toMatchObject({code: 'P2003'});
    await withMediaDeletion(async deleter => {
      await deleter.forPosts([post.id]);
      await deleter.tx.post.delete({where: {id: post.id}});
    });

    expect(await prisma.post.findUnique({where: {id: post.id}})).toBeNull();
    expect(await prisma.media.count({where: {id: {in: [first.id, second.id]}}})).toBe(0);
    expect(files.queued.flat().sort()).toEqual([first.path, second.path].sort());
  });

  it('a rolled back delete keeps the rows and never queues the file deletion', async () => {
    const {workspace, post} = await seed();
    const media = await row(workspace.id, {postId: post.id});

    await expect(
      withMediaDeletion(async deleter => {
        await deleter.forPosts([post.id]);
        throw new Error('Rolled back');
      }),
    ).rejects.toThrow('Rolled back');

    expect(await prisma.media.findUnique({where: {id: media.id}})).not.toBeNull();
    expect(files.queued).toEqual([]);

    await withMediaDeletion(deleter => deleter.forPosts([post.id]));
    expect(files.queued).toEqual([[media.path]]);
  });

  it('the file job keeps a path another row still references', async () => {
    const {workspace, post, other} = await seed();
    const media = await row(workspace.id, {postId: post.id});
    await row(workspace.id, {postId: other.id}, media.path);

    await withMediaDeletion(deleter => deleter.forPosts([post.id]));
    await processMediaJob({name: 'delete-files', data: {paths: files.queued.flat()}});

    expect(await prisma.media.count({where: {path: media.path}})).toBe(1);
    expect(files.removed).toEqual([]);
  });

  it('orphan file cleanup checks paths in one query per chunk and keeps referenced ones', async () => {
    const {workspace, post} = await seed();
    const referenced = await row(workspace.id, {postId: post.id});
    const spy = vi.spyOn(prisma.media, 'findMany');

    await deleteOrphanedMediaFiles(['ws/orphan-1.jpg', 'ws/orphan-2.jpg', 'ws/orphan-3.jpg', referenced.path, referenced.path, null, undefined, '']);

    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect(files.removed.sort()).toEqual(['ws/orphan-1.jpg', 'ws/orphan-2.jpg', 'ws/orphan-3.jpg']);
  });

  it('medias.path is indexed', async () => {
    const indexes = await prisma.$queryRaw<Array<{indexdef: string}>>`SELECT indexdef FROM pg_indexes WHERE tablename = 'medias'`;
    expect(indexes.some(index => /\(path\)$/.test(index.indexdef))).toBe(true);
  });

  it('the file job is retried five times with backoff', () => {
    expect(MEDIA_FILE_JOB_OPTIONS.attempts).toBe(5);
    expect(MEDIA_FILE_BACKOFF_SECONDS).toEqual([10, 60, 300, 900]);
    expect([1, 2, 3, 4].map(mediaFileBackoffMs)).toEqual([10_000, 60_000, 300_000, 900_000]);
  });

  it('empty id lists do nothing', async () => {
    const spy = vi.spyOn(prisma.media, 'findMany');
    await withMediaDeletion(async deleter => {
      expect(await deleter.forPosts([])).toBe(0);
      expect(await deleter.forIdeas([])).toBe(0);
      expect(await deleter.forRows([])).toBe(0);
    });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(files.queued).toEqual([]);
  });

  it('forRows deletes exactly the given rows', async () => {
    const {workspace, post} = await seed();
    const gone = await row(workspace.id, {postId: post.id});
    const kept = await row(workspace.id, {postId: post.id});

    await withMediaDeletion(deleter => deleter.forRows([gone.id]));

    expect((await prisma.media.findMany({where: {postId: post.id}})).map(media => media.id)).toEqual([kept.id]);
    expect(files.queued).toEqual([[gone.path]]);
  });

  it('forRows leaves a row that stopped matching its scope since the caller read it', async () => {
    const {workspace, post} = await seed();
    const adopted = await row(workspace.id, {postId: post.id});
    const loose = await row(workspace.id);

    const deleted = await withMediaDeletion(deleter => deleter.forRows([adopted.id, loose.id], {postId: null}));

    expect(deleted).toBe(1);
    expect(await prisma.media.findUnique({where: {id: adopted.id}})).not.toBeNull();
    expect(files.queued).toEqual([[loose.path]]);
  });

  it('forIdeas removes the idea rows, scoped to the given ideas', async () => {
    const {workspace, idea} = await seed();
    const otherIdea = await prisma.idea.create({data: {workspaceId: workspace.id, title: 'other'}});
    const media = await row(workspace.id, {ideaId: idea.id});
    const foreign = await row(workspace.id, {ideaId: otherIdea.id});

    expect(await withMediaDeletion(deleter => deleter.forIdeas([idea.id]))).toBe(1);

    expect((await prisma.media.findMany({where: {workspaceId: workspace.id}})).map(item => item.id)).toEqual([foreign.id]);
    expect(files.queued).toEqual([[media.path]]);
  });

  it('large owner sets are deleted in chunks, one file job per chunk', async () => {
    const {workspace, post} = await seed();
    for (let i = 0; i < 5; i++) await row(workspace.id, {postId: post.id});

    expect(await withMediaDeletion(deleter => deleter.forPosts([post.id]), 2)).toBe(5);

    expect(files.queued.map(paths => paths.length)).toEqual([2, 2, 1]);
    expect(await prisma.media.count({where: {postId: post.id}})).toBe(0);
    expect(MEDIA_DELETE_CHUNK).toBe(500);
  });

  it('a workspace delete removes post, idea and library rows and queues their files', async () => {
    const {workspace, post, idea} = await seed();
    const rows = [await row(workspace.id, {postId: post.id}), await row(workspace.id, {ideaId: idea.id}), await row(workspace.id)];

    await withMediaDeletion(async deleter => {
      await deleter.forWorkspace(workspace.id);
      await deleter.tx.workspace.delete({where: {id: workspace.id}});
    });

    expect(await prisma.workspace.findUnique({where: {id: workspace.id}})).toBeNull();
    expect(await prisma.media.count({where: {id: {in: rows.map(media => media.id)}}})).toBe(0);
    expect(files.queued.flat().sort()).toEqual(rows.map(media => media.path).sort());
  });

  it('deleting a workspace that still owns media outside the purge fails on the foreign key', async () => {
    const {workspace} = await seed();
    await row(workspace.id);
    await expect(prisma.workspace.delete({where: {id: workspace.id}})).rejects.toMatchObject({code: 'P2003'});
    expect(await prisma.workspace.findUnique({where: {id: workspace.id}})).not.toBeNull();
  });
});
