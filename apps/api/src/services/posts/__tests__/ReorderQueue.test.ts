import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {holdLock} from './QueueOps.shared';
import {account, dailySchedule, freeze, NOW, prisma, queuePost, rawPost, resetStorage, setup, slotsFrom, timesOf, unfreeze} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {reorderQueue} = await import('../ReorderQueue.js');
const schedule = dailySchedule();
const refused = async (promise: Promise<unknown>) => promise.then(() => null, (error: {code: number; errors?: Array<{field: string; code: string; message: string}>}) => error);

beforeEach(() => {
  resetStorage();
  freeze();
});
afterEach(unfreeze);

async function queue(count: number, accountOverrides: Record<string, unknown> = {}) {
  const {workspace, user} = await setup();
  const ig = await account(workspace.id, accountOverrides);
  const posts = [];
  for (let i = 0; i < count; i++) posts.push(await queuePost(workspace.id, user.id, ig.id));
  return {workspace, user, ig, posts};
}

// Ported from TryPost: tests/Feature/Posts/ReorderChannelQueueTest.php.
describe('ReorderQueue', () => {
  it('reordering gives the posts the occupied slots in the new order', async () => {
    const {workspace, ig, posts} = await queue(3);
    const slots = slotsFrom(schedule, 3).map(slot => slot.toISOString());
    await reorderQueue(workspace.id, ig.id, [posts[2]!.id, posts[0]!.id, posts[1]!.id]);
    expect(await timesOf(ig.id)).toEqual([[posts[2]!.id, slots[0]], [posts[0]!.id, slots[1]], [posts[1]!.id, slots[2]]]);
  });

  it('a leading prefix of the queue is reordered and the posts after it are untouched', async () => {
    const {workspace, ig, posts} = await queue(4);
    const slots = slotsFrom(schedule, 4).map(slot => slot.toISOString());
    await reorderQueue(workspace.id, ig.id, [posts[1]!.id, posts[0]!.id]);
    expect(await timesOf(ig.id)).toEqual([[posts[1]!.id, slots[0]], [posts[0]!.id, slots[1]], [posts[2]!.id, slots[2]], [posts[3]!.id, slots[3]]]);
  });

  it('ids that skip a queued post, or reach beyond the queue, are rejected and change nothing', async () => {
    const {workspace, ig, posts} = await queue(3);
    const before = await timesOf(ig.id);
    for (const ids of [[posts[0]!.id, posts[2]!.id], [posts[0]!.id, posts[1]!.id, posts[2]!.id, '00000000-0000-4000-8000-000000000000']]) {
      const error = await refused(reorderQueue(workspace.id, ig.id, ids));
      expect(error).toMatchObject({code: 422, errors: [{field: 'post_ids', code: 'posts.errors.queue_order_stale'}]});
    }
    expect(await timesOf(ig.id)).toEqual(before);
  });

  it('duplicate ids are rejected', async () => {
    const {workspace, ig, posts} = await queue(2);
    expect(await refused(reorderQueue(workspace.id, ig.id, [posts[0]!.id, posts[0]!.id]))).toMatchObject({code: 422});
  });

  it('a custom post or another channel post cannot be part of the order', async () => {
    const {workspace, ig, posts} = await queue(2);
    const other = await account(workspace.id);
    const custom = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: new Date(NOW.getTime() + 3 * 86_400_000 + 13 * 60_000)});
    const foreign = await rawPost(workspace.id, other.id, {status: 'scheduled', scheduleMode: 'queue', scheduledAt: slotsFrom(schedule, 1)[0]});
    const before = await timesOf(ig.id);
    expect(await refused(reorderQueue(workspace.id, ig.id, [posts[0]!.id, custom.id]))).toMatchObject({code: 422});
    expect(await refused(reorderQueue(workspace.id, ig.id, [posts[0]!.id, foreign.id]))).toMatchObject({code: 422});
    expect(await timesOf(ig.id)).toEqual(before);
  });

  it('a queued post due within a minute is not reorderable and never moves', async () => {
    const {workspace, ig, posts} = await queue(1);
    const soon = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'queue', scheduledAt: new Date(NOW.getTime() + 30_000)});
    expect(await refused(reorderQueue(workspace.id, ig.id, [soon.id, posts[0]!.id]))).toMatchObject({code: 422});
    expect((await prisma.post.findUniqueOrThrow({where: {id: soon.id}})).scheduledAt).toEqual(new Date(NOW.getTime() + 30_000));
  });

  it('a busy queue lock returns a conflict and moves nothing', async () => {
    const {workspace, ig, posts} = await queue(2);
    const before = await timesOf(ig.id);
    const release = await holdLock(ig.id);
    try {
      expect(await refused(reorderQueue(workspace.id, ig.id, [posts[1]!.id, posts[0]!.id]))).toMatchObject({code: 409});
    } finally {
      await release();
    }
    expect(await timesOf(ig.id)).toEqual(before);
  });

  it('a channel of another workspace is not found', async () => {
    const {ig, posts} = await queue(1);
    const outsider = await setup();
    expect(await refused(reorderQueue(outsider.workspace.id, ig.id, [posts[0]!.id]))).toMatchObject({code: 404});
  });

  it('only posts changing slots need the channel permission, and the refusal names the network', async () => {
    const {workspace, ig, posts} = await queue(2);
    await prisma.socialAccount.update({where: {id: ig.id}, data: {scopes: ['instagram_business_basic']}});
    const before = await timesOf(ig.id);
    await reorderQueue(workspace.id, ig.id, [posts[0]!.id, posts[1]!.id]);
    const error = await refused(reorderQueue(workspace.id, ig.id, [posts[1]!.id, posts[0]!.id]));
    expect(error).toMatchObject({code: 422});
    expect(error!.errors![0]!.message).toContain('Instagram');
    expect(await timesOf(ig.id)).toEqual(before);
  });
});
