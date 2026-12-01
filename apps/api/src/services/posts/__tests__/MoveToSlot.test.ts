import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {holdLock} from './QueueOps.shared';
import {account, dailySchedule, freeze, NOW, prisma, queuePost, rawPost, resetStorage, schedulePost, setup, slotsFrom, timesOf, unfreeze} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {moveToSlot} = await import('../MoveToSlot.js');
const schedule = dailySchedule();
const refused = async (promise: Promise<unknown>) => promise.then(() => null, (error: {code: number; errors?: Array<{field: string; code: string; message: string}>}) => error);
const custom = (workspaceId: string, userId: string, accountId: string, at: Date) => schedulePost(workspaceId, userId, accountId, {scheduled_at: at.toISOString()});

beforeEach(() => {
  resetStorage();
  freeze();
});
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/Posts/MoveChannelPostToQueueSlotTest.php.
describe('MoveToSlot', () => {
  it('a custom post dropped on a free slot becomes a queue post at that slot', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const slot = slotsFrom(schedule, 3)[2]!;
    const post = await custom(workspace.id, user.id, ig.id, new Date(NOW.getTime() + 30 * 3_600_000 + 17 * 60_000));
    const result = await moveToSlot(workspace.id, ig.id, post.id, slot, user.id);
    expect(result.post).toMatchObject({scheduleMode: 'queue', status: 'scheduled', scheduledAt: slot.toISOString() && slot});
  });

  it('moving to a slot leaves a post in drafts when another request took it off the schedule', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await schedulePost(workspace.id, user.id, ig.id, {status: 'draft'});
    expect(await refused(moveToSlot(workspace.id, ig.id, post.id, slotsFrom(schedule, 1)[0]!, user.id))).toMatchObject({code: 422, errors: [{field: 'slot_at'}]});
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).status).toBe('draft');
  });

  it('a queued post dropped on a later free slot moves there and leaves the others in place', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const slots = slotsFrom(schedule, 5);
    await moveToSlot(workspace.id, ig.id, posts[0]!.id, slots[4]!, user.id);
    expect(await timesOf(ig.id)).toEqual([[posts[1]!.id, slots[1]!.toISOString()], [posts[0]!.id, slots[4]!.toISOString()]]);
  });

  it('a target that is not a free future slot of the channel is rejected', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const [a, b] = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const slots = slotsFrom(schedule, 2);
    const targets = [
      new Date(slots[1]!.getTime() + 60_000), // not a slot
      slots[1]!, // taken by b
      new Date(NOW.getTime() - 86_400_000), // past
      new Date(NOW.getTime() + 100 * 86_400_000), // beyond the queue window
    ];
    for (const target of targets) expect(await refused(moveToSlot(workspace.id, ig.id, a.id, target, user.id))).toMatchObject({code: 422, errors: [{field: 'slot_at'}]});
    expect((await prisma.post.findUniqueOrThrow({where: {id: a.id}})).scheduledAt).toEqual(slots[0]);
    expect(b.id).toBeTruthy();
  });

  it('a slot taken by a custom post is not free', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const queued = await queuePost(workspace.id, user.id, ig.id);
    const slot = slotsFrom(schedule, 4)[3]!;
    await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: slot});
    expect(await refused(moveToSlot(workspace.id, ig.id, queued.id, slot, user.id))).toMatchObject({code: 422});
  });

  it('a post that does not belong to the channel or is not scheduled is rejected', async () => {
    const {workspace, user} = await setup();
    const [ig, other] = [await account(workspace.id), await account(workspace.id)];
    const mine = await queuePost(workspace.id, user.id, ig.id);
    const published = await rawPost(workspace.id, ig.id, {status: 'published', scheduledAt: new Date(NOW.getTime() + 3_600_000)});
    const slot = slotsFrom(schedule, 3)[2]!;
    expect(await refused(moveToSlot(workspace.id, other.id, mine.id, slot, user.id))).toMatchObject({code: 422});
    expect(await refused(moveToSlot(workspace.id, ig.id, published.id, slot, user.id))).toMatchObject({code: 422});
  });

  it('a channel of another workspace is not found', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await queuePost(workspace.id, user.id, ig.id);
    const outsider = await setup();
    expect(await refused(moveToSlot(outsider.workspace.id, ig.id, post.id, slotsFrom(schedule, 3)[2]!, outsider.user.id))).toMatchObject({code: 404});
  });

  it('a busy queue lock returns a conflict and moves nothing', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await queuePost(workspace.id, user.id, ig.id);
    const release = await holdLock(ig.id);
    try {
      expect(await refused(moveToSlot(workspace.id, ig.id, post.id, slotsFrom(schedule, 3)[2]!, user.id))).toMatchObject({code: 409});
    } finally {
      await release();
    }
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).scheduledAt).toEqual(slotsFrom(schedule, 1)[0]);
  });

  it('a dropped post keeps its slot when another post is added to the queue', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await custom(workspace.id, user.id, ig.id, new Date(NOW.getTime() + 20 * 3_600_000 + 5 * 60_000));
    const slot = slotsFrom(schedule, 4)[3]!;
    await moveToSlot(workspace.id, ig.id, post.id, slot, user.id);
    const added = await queuePost(workspace.id, user.id, ig.id);
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).scheduledAt).toEqual(slot);
    expect((await prisma.post.findUniqueOrThrow({where: {id: added.id}})).scheduledAt).toEqual(slotsFrom(schedule, 1)[0]);
  });

  it('slots are validated in the channel time zone across a daylight saving change', async () => {
    const {workspace, user} = await setup();
    const warsaw = await account(workspace.id, {timezone: 'Europe/Warsaw', postingSchedule: dailySchedule(['09:00'])});
    const post = await custom(workspace.id, user.id, warsaw.id, new Date(NOW.getTime() + 20 * 3_600_000 + 5 * 60_000));
    // 31 March 2030 is the first day of summer time: 09:00 local is 07:00Z, not 08:00Z.
    expect(await refused(moveToSlot(workspace.id, warsaw.id, post.id, new Date('2030-03-31T08:00:00Z'), user.id))).toMatchObject({code: 422});
    const moved = await moveToSlot(workspace.id, warsaw.id, post.id, new Date('2030-03-31T07:00:00Z'), user.id);
    expect(moved.post.scheduledAt).toEqual(new Date('2030-03-31T07:00:00Z'));
  });

  it('a post on a channel without the publish scope is not moved and the refusal names the network', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await queuePost(workspace.id, user.id, ig.id);
    await prisma.socialAccount.update({where: {id: ig.id}, data: {scopes: ['instagram_business_basic']}});
    const error = await refused(moveToSlot(workspace.id, ig.id, post.id, slotsFrom(schedule, 3)[2]!, user.id));
    expect(error).toMatchObject({code: 422});
    expect(error!.errors![0]!.message).toContain('Instagram');
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).scheduledAt).toEqual(slotsFrom(schedule, 1)[0]);
  });
});
