import {hasSlotAt} from '@plunk/shared';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {account, dailySchedule, freeze, NOW, prisma, queuePost, rawPost, resetStorage, schedulePost, setup, slotsFrom, timesOf, unfreeze} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {createPosts} = await import('../CreatePosts.js');
const {updatePost} = await import('../UpdatePost.js');
const {deletePost} = await import('../DeletePost.js');
const {ChannelSettings} = await import('../../social/ChannelSettings.js');
const {upload} = await import('./support');

const schedule = dailySchedule();
const iso = (date: Date) => date.toISOString();
const destination = (accountId: string) => ({social_account_id: accountId, content_type: 'instagram_feed'});
const rejects = async (promise: Promise<unknown>) => (await promise.then(() => null, (error: {errors?: Array<{field: string; code: string}>}) => error))?.errors ?? [];
const modeOf = async (id: string) => (await prisma.post.findUniqueOrThrow({where: {id}})).scheduleMode;
const atOf = async (id: string) => (await prisma.post.findUniqueOrThrow({where: {id}})).scheduledAt;

beforeEach(() => {
  resetStorage();
  freeze();
});
afterEach(unfreeze);

async function storeWith(workspaceId: string, userId: string, body: Record<string, unknown>, accountIds: string[]) {
  const {item} = await upload(workspaceId);
  return createPosts(workspaceId, userId, {status: 'scheduled', content: 'x', media: [item], destinations: accountIds.map(destination), ...body});
}

// Ported from TryPost: tests/Feature/Posts/PostQueueTest.php.
describe('storing into the queue', () => {
  it('queue next gives each channel its own first slot', async () => {
    const {workspace, user} = await setup();
    const [a, b] = [await account(workspace.id), await account(workspace.id)];
    const posts = await storeWith(workspace.id, user.id, {queue: 'next'}, [a.id, b.id]);
    expect(posts.map(post => post.scheduledAt)).toEqual([slotsFrom(schedule, 1)[0], slotsFrom(schedule, 1)[0]]);
    expect(posts.every(post => post.scheduleMode === 'queue' && post.status === 'scheduled')).toBe(true);
  });

  it('back to back on one channel takes distinct ordered slots', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    for (let i = 0; i < 3; i++) await queuePost(workspace.id, user.id, ig.id);
    expect((await timesOf(ig.id)).map(([, at]) => at)).toEqual(slotsFrom(schedule, 3).map(iso));
  });

  it('queue top takes the first slot and shifts the others', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const [a, b] = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const [top] = await storeWith(workspace.id, user.id, {queue: 'top'}, [ig.id]);
    const slots = slotsFrom(schedule, 3);
    expect(await timesOf(ig.id)).toEqual([[top!.id, iso(slots[0]!)], [a.id, iso(slots[1]!)], [b.id, iso(slots[2]!)]]);
  });

  it('queue with scheduled_at is rejected, and queue on a draft is rejected', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const both = await rejects(storeWith(workspace.id, user.id, {queue: 'next', scheduled_at: iso(slotsFrom(schedule, 1)[0]!)}, [ig.id]));
    expect(both.map(error => error.code)).toContain('posts.errors.queue_with_scheduled_at');
    const draft = await rejects(storeWith(workspace.id, user.id, {status: 'draft', queue: 'next'}, [ig.id]));
    expect(draft.map(error => error.code)).toContain('validation.prohibited_unless');
    expect(await prisma.post.count()).toBe(0);
  });

  it('queue for a channel without slots is rejected on that destination', async () => {
    const {workspace, user} = await setup();
    const [withSlots, without] = [await account(workspace.id), await account(workspace.id, {postingSchedule: null})];
    const errors = await rejects(storeWith(workspace.id, user.id, {queue: 'next'}, [withSlots.id, without.id]));
    expect(errors).toContainEqual(expect.objectContaining({field: 'destinations.1.social_account_id', code: 'posts.errors.queue_requires_schedule'}));
    expect(await prisma.post.count()).toBe(0);
  });

  it('scheduled_at without a queue makes a custom post, and a draft leaves the mode empty', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const [custom] = await storeWith(workspace.id, user.id, {scheduled_at: iso(new Date(NOW.getTime() + 5 * 3_600_000))}, [ig.id]);
    expect(custom).toMatchObject({scheduleMode: 'custom', status: 'scheduled'});
    const [draft] = await storeWith(workspace.id, user.id, {status: 'draft'}, [ig.id]);
    expect(draft!.scheduleMode).toBeNull();
  });

  it('storing at a free posting slot places the post there as a queue post', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const slot = slotsFrom(schedule, 4)[3]!;
    const [post] = await storeWith(workspace.id, user.id, {queue_slot: iso(slot)}, [ig.id]);
    expect(post).toMatchObject({scheduleMode: 'queue', scheduledAt: slot});
  });

  it('storing at a slot taken meanwhile fails without double booking, and at an instant that is not a slot fails', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const slot = slotsFrom(schedule, 2)[1]!;
    await storeWith(workspace.id, user.id, {queue_slot: iso(slot)}, [ig.id]);
    expect((await rejects(storeWith(workspace.id, user.id, {queue_slot: iso(slot)}, [ig.id]))).map(error => error.field)).toContain('queue_slot');
    expect((await rejects(storeWith(workspace.id, user.id, {queue_slot: iso(new Date(slot.getTime() + 60_000))}, [ig.id]))).map(error => error.field)).toContain('queue_slot');
    expect(await prisma.post.count({where: {socialAccountId: ig.id}})).toBe(1);
  });

  it('queue_slot is refused with queue, without status scheduled, and for several channels', async () => {
    const {workspace, user} = await setup();
    const [a, b] = [await account(workspace.id), await account(workspace.id)];
    const slot = iso(slotsFrom(schedule, 1)[0]!);
    expect((await rejects(storeWith(workspace.id, user.id, {queue_slot: slot, queue: 'next'}, [a.id]))).map(error => error.code)).toContain('validation.prohibits');
    expect((await rejects(storeWith(workspace.id, user.id, {status: 'draft', queue_slot: slot}, [a.id]))).map(error => error.code)).toContain('validation.prohibited_unless');
    expect((await rejects(storeWith(workspace.id, user.id, {queue_slot: slot}, [a.id, b.id]))).map(error => error.field)).toContain('queue_slot');
  });

  it('enqueueing rolls back when the channel has no slot left', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const now = new Date('2037-12-31T22:00:00Z');
    const {item} = await upload(workspace.id);
    const errors = await rejects(createPosts(workspace.id, user.id, {status: 'scheduled', queue: 'next', content: 'x', media: [item], destinations: [destination(ig.id)]}, {now}));
    expect(errors.map(error => error.code)).toContain('posts.errors.queue_requires_schedule');
    expect(await prisma.post.count()).toBe(0);
    expect((await prisma.media.findUniqueOrThrow({where: {id: item.id}})).uploadToken).not.toBeNull();
  });
});

describe('editing queued posts', () => {
  it('updating only the content of a queued post keeps every slot', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    for (let i = 0; i < 3; i++) await queuePost(workspace.id, user.id, ig.id);
    const before = await timesOf(ig.id);
    await updatePost(workspace.id, before[1]![0], {status: 'scheduled', content: 'changed'}, user.id);
    expect(await timesOf(ig.id)).toEqual(before);
    expect(await modeOf(before[1]![0])).toBe('queue');
  });

  it('re-sending queue next on a queued post keeps its slot, and queue top moves it to the top', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const slots = slotsFrom(schedule, 3);
    await updatePost(workspace.id, posts[1]!.id, {status: 'scheduled', queue: 'next'}, user.id);
    expect(await atOf(posts[1]!.id)).toEqual(slots[1]);
    await updatePost(workspace.id, posts[2]!.id, {status: 'scheduled', queue: 'top'}, user.id);
    expect(await timesOf(ig.id)).toEqual([[posts[2]!.id, iso(slots[0]!)], [posts[0]!.id, iso(slots[1]!)], [posts[1]!.id, iso(slots[2]!)]]);
  });

  it('giving a queued post a custom time pins it and the others keep their slots', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const custom = new Date(NOW.getTime() + 40 * 3_600_000 + 11 * 60_000);
    await updatePost(workspace.id, posts[0]!.id, {status: 'scheduled', scheduled_at: custom.toISOString()}, user.id);
    expect(await modeOf(posts[0]!.id)).toBe('custom');
    expect(await atOf(posts[0]!.id)).toEqual(custom);
    expect(await atOf(posts[1]!.id)).toEqual(slotsFrom(schedule, 2)[1]);
  });

  it('moving a queued post to draft clears its mode and leaves its slot free', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    await updatePost(workspace.id, posts[0]!.id, {status: 'draft'}, user.id);
    expect(await modeOf(posts[0]!.id)).toBeNull();
    expect(await atOf(posts[1]!.id)).toEqual(slotsFrom(schedule, 2)[1]);
    expect(await atOf((await queuePost(workspace.id, user.id, ig.id)).id)).toEqual(slotsFrom(schedule, 1)[0]);
  });

  it('publishing a queued post now leaves the others in their slots', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const result = await updatePost(workspace.id, posts[0]!.id, {status: 'publishing'}, user.id);
    expect(result.action).toBe('publishing');
    expect(await atOf(posts[1]!.id)).toEqual(slotsFrom(schedule, 2)[1]);
  });

  it('adding a draft to the queue puts it at the end', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    await queuePost(workspace.id, user.id, ig.id);
    const draft = await schedulePost(workspace.id, user.id, ig.id, {status: 'draft'});
    const result = await updatePost(workspace.id, draft.id, {status: 'scheduled', queue: 'next'}, user.id);
    expect(result.post).toMatchObject({status: 'scheduled', scheduleMode: 'queue', scheduledAt: slotsFrom(schedule, 2)[1]});
  });

  it('updating with queue is rejected when the channel has no slots, or together with scheduled_at', async () => {
    const {workspace, user} = await setup();
    const [bare, ig] = [await account(workspace.id, {postingSchedule: null}), await account(workspace.id)];
    const draft = await schedulePost(workspace.id, user.id, bare.id, {status: 'draft'});
    expect((await rejects(updatePost(workspace.id, draft.id, {status: 'scheduled', queue: 'next'}, user.id))).map(error => error.code)).toContain('posts.errors.queue_requires_schedule');
    expect((await prisma.post.findUniqueOrThrow({where: {id: draft.id}})).status).toBe('draft');
    const other = await schedulePost(workspace.id, user.id, ig.id, {status: 'draft'});
    const both = await rejects(updatePost(workspace.id, other.id, {status: 'scheduled', queue: 'next', scheduled_at: iso(new Date(NOW.getTime() + 3_600_000))}, user.id));
    expect(both.map(error => error.code)).toContain('posts.errors.queue_with_scheduled_at');
  });

  it('queue top shifts only the run of queued posts up to the first gap', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const slots = slotsFrom(schedule, 5);
    const [a, b, d] = [slots[0], slots[1], slots[3]].map(slot => rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'queue', scheduledAt: slot}));
    const posts = await Promise.all([a, b, d]);
    const [top] = await storeWith(workspace.id, user.id, {queue: 'top'}, [ig.id]);
    expect(await timesOf(ig.id)).toEqual([[top!.id, iso(slots[0]!)], [posts[0]!.id, iso(slots[1]!)], [posts[1]!.id, iso(slots[2]!)], [posts[2]!.id, iso(slots[3]!)]]);
  });

  it('a due queued post is published and a failed one is never reflowed', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const slots = slotsFrom(schedule, 2);
    const failed = await rawPost(workspace.id, ig.id, {status: 'failed', scheduleMode: 'queue', scheduledAt: slots[0]});
    const queued = await queuePost(workspace.id, user.id, ig.id);
    expect(await atOf(failed.id)).toEqual(slots[0]);
    expect(await atOf(queued.id)).toEqual(slots[0]);
  });

  it('deleting a queued post leaves its slot free and the others in place', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    await deletePost(workspace.id, posts[1]!.id);
    const slots = slotsFrom(schedule, 3);
    expect(await timesOf(ig.id)).toEqual([[posts[0]!.id, iso(slots[0]!)], [posts[2]!.id, iso(slots[2]!)]]);
  });
});

describe('changing the channel schedule', () => {
  const settings = (overrides: Record<string, unknown>) => ({timezone: 'UTC', postingGoal: 4, postingSchedule: schedule, ...overrides});

  it('a schedule change keeps posts whose slot still exists and re-places only the others', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const before = await timesOf(ig.id);
    const afternoon = dailySchedule(['15:00']);
    await ChannelSettings.update(workspace.id, ig.id, settings({postingSchedule: afternoon}));
    const after = Object.fromEntries(await timesOf(ig.id));
    // The 15:00 posts keep their instant, the 09:00 one moves to the first free 15:00 slot.
    expect(after[posts[0]!.id]).toBe(before[0]![1]);
    expect(after[posts[2]!.id]).toBe(before[2]![1]);
    expect(hasSlotAt(afternoon, new Date(after[posts[1]!.id]!), 'UTC')).toBe(true);
    expect(new Set(Object.values(after)).size).toBe(3);
    expect(new Date(after[posts[1]!.id]!).getTime()).toBeGreaterThan(new Date(before[2]![1]!).getTime());
  });

  it('a time zone change keeps the local clock time of every queued post', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id, {timezone: 'America/Sao_Paulo'});
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    // 09:00 and 15:00 in São Paulo (UTC-3): 12:00Z and 18:00Z.
    expect((await timesOf(ig.id)).map(([, at]) => at)).toEqual(['2030-03-10T18:00:00.000Z', '2030-03-11T12:00:00.000Z', '2030-03-11T18:00:00.000Z']);
    await ChannelSettings.update(workspace.id, ig.id, settings({timezone: 'Europe/Warsaw'}));
    // The same wall clock in Warsaw (UTC+1): 15:00 -> 14:00Z, 09:00 -> 08:00Z.
    expect(await timesOf(ig.id)).toEqual([[posts[0]!.id, '2030-03-10T14:00:00.000Z'], [posts[1]!.id, '2030-03-11T08:00:00.000Z'], [posts[2]!.id, '2030-03-11T14:00:00.000Z']]);
    expect(await modeOf(posts[0]!.id)).toBe('queue');
  });

  it('a time zone change keeps each local clock time even when the old instant is another slot', async () => {
    const {workspace, user} = await setup();
    const two = dailySchedule(['09:00', '10:00']);
    const ig = await account(workspace.id, {timezone: 'UTC', postingSchedule: two});
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    expect((await timesOf(ig.id)).map(([, at]) => at)).toEqual(['2030-03-11T09:00:00.000Z', '2030-03-11T10:00:00.000Z']);
    await ChannelSettings.update(workspace.id, ig.id, settings({timezone: 'Europe/Warsaw', postingSchedule: two}));
    expect(await timesOf(ig.id)).toEqual([[posts[0]!.id, '2030-03-11T08:00:00.000Z'], [posts[1]!.id, '2030-03-11T09:00:00.000Z']]);
  });

  it('a time zone change keeps the local clock time of hourly slots', async () => {
    const {workspace, user} = await setup();
    const hourly = dailySchedule(['09:00', '10:00', '11:00', '12:00']);
    const ig = await account(workspace.id, {timezone: 'UTC', postingSchedule: hourly});
    const posts = [];
    for (let i = 0; i < 4; i++) posts.push(await queuePost(workspace.id, user.id, ig.id));
    const before = await timesOf(ig.id);
    await ChannelSettings.update(workspace.id, ig.id, settings({timezone: 'Europe/Warsaw', postingSchedule: hourly}));
    expect(await timesOf(ig.id)).toEqual(before.map(([id, at]) => [id, new Date(new Date(at!).getTime() - 3_600_000).toISOString()]));
  });

  it('a time zone change keeps a custom post at its instant', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id, {timezone: 'America/Sao_Paulo'});
    const at = new Date(NOW.getTime() + 30 * 3_600_000 + 7 * 60_000);
    const [custom] = await storeWith(workspace.id, user.id, {scheduled_at: iso(at)}, [ig.id]);
    await ChannelSettings.update(workspace.id, ig.id, settings({timezone: 'Europe/Warsaw'}));
    expect(await atOf(custom!.id)).toEqual(at);
    expect(await modeOf(custom!.id)).toBe('custom');
  });

  it('a busy queue fails the whole settings change and stores nothing', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id, {timezone: 'UTC'});
    const post = await queuePost(workspace.id, user.id, ig.id);
    const before = await atOf(post.id);
    const {lockChannels, queueLockConfig} = await import('../QueueLock.js');
    let release!: () => void;
    let locked!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    const taken = new Promise<void>(resolve => (locked = resolve));
    const holder = prisma.$transaction(async tx => {
      await lockChannels(tx, [ig.id]);
      locked();
      await held;
    }, {timeout: 30_000});
    await taken;
    queueLockConfig.waitMs = 200;
    try {
      const errors = await ChannelSettings.update(workspace.id, ig.id, settings({timezone: 'Europe/Warsaw'})).then(() => null, (error: {code: number}) => error);
      expect(errors).toMatchObject({code: 409});
    } finally {
      queueLockConfig.waitMs = 5000;
      release();
      await holder;
    }
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: ig.id}})).timezone).toBe('UTC');
    expect(await atOf(post.id)).toEqual(before);
  });

  it('clearing the posting schedule turns queued posts custom at their times', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const before = await timesOf(ig.id);
    const cleared = dailySchedule([]);
    await ChannelSettings.update(workspace.id, ig.id, settings({postingSchedule: cleared}));
    expect(await timesOf(ig.id)).toEqual(before);
    for (const post of posts) expect(await modeOf(post.id)).toBe('custom');
  });

  it('generating a posting schedule reflows the queue onto the new slots', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const dto = await ChannelSettings.generate(workspace.id, ig.id, 'recommended');
    for (const post of posts) {
      const fresh = await prisma.post.findUniqueOrThrow({where: {id: post.id}});
      expect(fresh.scheduleMode).toBe('queue');
      expect(hasSlotAt(dto.postingSchedule!, fresh.scheduledAt!, 'UTC')).toBe(true);
    }
  });

  it('copying a posting schedule reflows the queue onto the copied slots', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const source = await account(workspace.id, {postingSchedule: dailySchedule(['20:00'])});
    const post = await queuePost(workspace.id, user.id, ig.id);
    await ChannelSettings.copy(workspace.id, ig.id, source.id);
    expect(await atOf(post.id)).toEqual(slotsFrom(dailySchedule(['20:00']), 1)[0]);
  });
});
