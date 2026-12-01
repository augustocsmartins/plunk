import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {account, dailySchedule, freeze, NOW, queuePost, rawPost, resetStorage, setup, slotsFrom, timesOf, unfreeze} from './support';
import {prisma} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {withChannelLocks, lockChannels} = await import('../QueueLock.js');
const {deletePost} = await import('../DeletePost.js');
const {reflowLocked, updateIfScheduled} = await import('../ReflowQueue.js');
const {QueueBusyError} = await import('../PostErrors.js');

const schedule = dailySchedule();
const iso = (date: Date) => date.toISOString();

beforeEach(() => {
  resetStorage();
  freeze();
});
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/Posts/ReflowChannelQueueTest.php.
describe('ReflowQueue', () => {
  it('posts inserted at the end take the next slots in insertion order', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const slots = slotsFrom(schedule, 3);
    expect((await timesOf(ig.id)).map(([, at]) => at)).toEqual(slots.map(iso));
    expect((await timesOf(ig.id)).map(([id]) => id)).toEqual(posts.map(post => post.id));
  });

  it('a post inserted at the top pushes the others down', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const first = await queuePost(workspace.id, user.id, ig.id);
    const second = await queuePost(workspace.id, user.id, ig.id);
    const top = await queuePost(workspace.id, user.id, ig.id, 'top');
    const slots = slotsFrom(schedule, 3);
    expect(await timesOf(ig.id)).toEqual([[top.id, iso(slots[0]!)], [first.id, iso(slots[1]!)], [second.id, iso(slots[2]!)]]);
  });

  it('a reflow after a delete keeps every post in its slot and the next post fills the gap', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const [a, b, c] = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    await deletePost(workspace.id, b.id);
    await withChannelLocks([ig.id], tx => reflowLocked(tx, ig.id));
    const slots = slotsFrom(schedule, 3);
    expect(await timesOf(ig.id)).toEqual([[a.id, iso(slots[0]!)], [c.id, iso(slots[2]!)]]);
    const next = await queuePost(workspace.id, user.id, ig.id);
    expect((await prisma.post.findUniqueOrThrow({where: {id: next.id}})).scheduledAt).toEqual(slots[1]);
  });

  it('a custom post on a slot instant occupies that slot for the queue', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const slots = slotsFrom(schedule, 3);
    await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: slots[0]});
    const queued = await queuePost(workspace.id, user.id, ig.id);
    expect((await prisma.post.findUniqueOrThrow({where: {id: queued.id}})).scheduledAt).toEqual(slots[1]);
  });

  it('two queued posts on one slot keep the first and re-place the second', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
    const slots = slotsFrom(schedule, 3);
    const a = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'queue', scheduledAt: slots[0]});
    const b = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'queue', scheduledAt: slots[0]});
    await withChannelLocks([ig.id], tx => reflowLocked(tx, ig.id));
    const [first, second] = [a, b].sort((x, y) => (x.id < y.id ? -1 : 1));
    expect((await prisma.post.findUniqueOrThrow({where: {id: first!.id}})).scheduledAt).toEqual(slots[0]);
    expect((await prisma.post.findUniqueOrThrow({where: {id: second!.id}})).scheduledAt).toEqual(slots[1]);
  });

  it('changing the schedule reassigns every queued post in order', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const evening = dailySchedule(['20:00']);
    await prisma.socialAccount.update({where: {id: ig.id}, data: {postingSchedule: evening as never}});
    await withChannelLocks([ig.id], tx => reflowLocked(tx, ig.id));
    expect(await timesOf(ig.id)).toEqual(posts.map((post, index) => [post.id, iso(slotsFrom(evening, 3)[index]!)]));
  });

  it('posts outside the future queue of the channel are untouched', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
    const other = await account(workspace.id);
    const when = new Date(NOW.getTime() + 86_400_000 * 2 + 7 * 60_000);
    const untouched = [
      await rawPost(workspace.id, ig.id, {status: 'draft', scheduledAt: when}),
      await rawPost(workspace.id, ig.id, {status: 'published', scheduleMode: 'queue', scheduledAt: when}),
      await rawPost(workspace.id, ig.id, {status: 'failed', scheduleMode: 'queue', scheduledAt: when}),
      await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: when}),
      await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'queue', scheduledAt: new Date(NOW.getTime() - 3_600_000)}),
      await rawPost(workspace.id, other.id, {status: 'scheduled', scheduleMode: 'queue', scheduledAt: when}),
    ];
    await withChannelLocks([ig.id], tx => reflowLocked(tx, ig.id));
    for (const post of untouched) {
      const fresh = await prisma.post.findUniqueOrThrow({where: {id: post.id}});
      expect([fresh.scheduledAt, fresh.scheduleMode, fresh.status]).toEqual([post.scheduledAt, post.scheduleMode, post.status]);
    }
  });

  it('an empty schedule turns future queued posts into custom keeping their time', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const before = await timesOf(ig.id);
    await prisma.socialAccount.update({where: {id: ig.id}, data: {postingSchedule: null as never}});
    await prisma.socialAccount.update({where: {id: ig.id}, data: {postingSchedule: {set: null} as never}}).catch(() => undefined);
    await withChannelLocks([ig.id], tx => reflowLocked(tx, ig.id));
    expect(await timesOf(ig.id)).toEqual(before);
    for (const post of posts) expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).scheduleMode).toBe('custom');
  });

  it('only changed rows are written', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const a = await queuePost(workspace.id, user.id, ig.id);
    await queuePost(workspace.id, user.id, ig.id);
    const before = await prisma.post.findUniqueOrThrow({where: {id: a.id}});
    await withChannelLocks([ig.id], tx => reflowLocked(tx, ig.id));
    expect((await prisma.post.findUniqueOrThrow({where: {id: a.id}})).updatedAt).toEqual(before.updatedAt);
  });

  it('a held lock makes the reflow throw after the wait timeout', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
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
    await expect(withChannelLocks([ig.id], async () => undefined, 200)).rejects.toBeInstanceOf(QueueBusyError);
    release();
    await holder;
    await expect(withChannelLocks([ig.id], async () => 'ok', 200)).resolves.toBe('ok');
  });

  it('a post the scheduler already claimed is not rewritten', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
    const slots = slotsFrom(schedule, 2);
    const claimed = await rawPost(workspace.id, ig.id, {status: 'publishing', scheduleMode: 'queue', scheduledAt: slots[0]});
    await withChannelLocks([ig.id], async tx => {
      expect(await updateIfScheduled(tx, claimed.id, {scheduledAt: slots[1]})).toBe(false);
    });
    expect((await prisma.post.findUniqueOrThrow({where: {id: claimed.id}})).scheduledAt).toEqual(slots[0]);
  });

  it('a post switched to a custom time after the reflow selected it is not rewritten', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
    const slots = slotsFrom(schedule, 2);
    const custom = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: slots[0]});
    await withChannelLocks([ig.id], async tx => {
      expect(await updateIfScheduled(tx, custom.id, {scheduledAt: slots[1]})).toBe(false);
    });
    expect((await prisma.post.findUniqueOrThrow({where: {id: custom.id}})).scheduledAt).toEqual(slots[0]);
  });

  it('a post due within the next minute is left alone while later posts still reflow', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
    const soon = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'queue', scheduledAt: new Date(NOW.getTime() + 30_000)});
    const later = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'queue', scheduledAt: new Date(NOW.getTime() + 5 * 3_600_000 + 17 * 60_000)});
    await withChannelLocks([ig.id], tx => reflowLocked(tx, ig.id));
    expect((await prisma.post.findUniqueOrThrow({where: {id: soon.id}})).scheduledAt).toEqual(new Date(NOW.getTime() + 30_000));
    expect((await prisma.post.findUniqueOrThrow({where: {id: later.id}})).scheduledAt).toEqual(slotsFrom(schedule, 1)[0]);
  });

  it('withLock releases earlier locks when a later one is busy', async () => {
    const {workspace} = await setup();
    const [a, b] = [await account(workspace.id), await account(workspace.id)];
    const [first, second] = [a.id, b.id].sort();
    let release!: () => void;
    let locked!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    const taken = new Promise<void>(resolve => (locked = resolve));
    const holder = prisma.$transaction(async tx => {
      await lockChannels(tx, [second!]);
      locked();
      await held;
    }, {timeout: 30_000});
    await taken;
    await expect(withChannelLocks([first!, second!], async () => undefined, 200)).rejects.toBeInstanceOf(QueueBusyError);
    await expect(withChannelLocks([first!], async () => 'free', 200)).resolves.toBe('free');
    release();
    await holder;
  });
});
