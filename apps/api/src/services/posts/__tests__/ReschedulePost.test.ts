import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {account, dailySchedule, freeze, NOW, prisma, queuePost, rawPost, resetStorage, schedulePost, setup, slotsFrom, unfreeze} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {reschedulePost} = await import('../ReschedulePost.js');
const schedule = dailySchedule();
const hours = (count: number, extraMinutes = 0) => new Date(NOW.getTime() + count * 3_600_000 + extraMinutes * 60_000);
const refused = async (promise: Promise<unknown>) => promise.then(() => null, (error: {code: number; errors?: Array<{field: string; code: string; message: string}>}) => error);
const fresh = (id: string) => prisma.post.findUniqueOrThrow({where: {id}});

beforeEach(() => {
  resetStorage();
  freeze();
});
afterEach(unfreeze);

async function scene() {
  const {workspace, user} = await setup();
  const ig = await account(workspace.id);
  const custom = (at = hours(40, 7)) => schedulePost(workspace.id, user.id, ig.id, {scheduled_at: at.toISOString()});
  return {workspace, user, ig, custom};
}

// Ported from TryPost: tests/Feature/Posts/ReschedulePostTest.php (calendar drops).
describe('ReschedulePost', () => {
  it('moves a custom post to the instant it receives', async () => {
    const {workspace, user, custom} = await scene();
    const post = await custom();
    const target = hours(60, 3);
    const result = await reschedulePost(workspace.id, post.id, target, user.id);
    expect(result.post).toMatchObject({status: 'scheduled', scheduleMode: 'custom', scheduledAt: target});
    expect(result.action).toBe('scheduled');
  });

  it('stores the instant it receives, not the channel clock', async () => {
    const {workspace, user} = await setup();
    const tokyo = await account(workspace.id, {timezone: 'Asia/Tokyo'});
    const post = await schedulePost(workspace.id, user.id, tokyo.id, {scheduled_at: hours(40, 7).toISOString()});
    const target = new Date('2030-03-15T03:30:00Z');
    expect((await reschedulePost(workspace.id, post.id, target, user.id)).post.scheduledAt).toEqual(target);
  });

  it('a queued post dropped on a slot of its own channel without queue_slot becomes custom at that instant', async () => {
    const {workspace, user, ig} = await scene();
    const post = await queuePost(workspace.id, user.id, ig.id);
    const slot = slotsFrom(schedule, 4)[3]!;
    const result = await reschedulePost(workspace.id, post.id, slot, user.id);
    expect(result.post).toMatchObject({scheduleMode: 'custom', scheduledAt: slot});
  });

  it('a post dropped on a slot another post already holds stacks on that instant', async () => {
    const {workspace, user, ig, custom} = await scene();
    const holder = await queuePost(workspace.id, user.id, ig.id);
    const post = await custom();
    await reschedulePost(workspace.id, post.id, holder.scheduledAt!, user.id);
    expect((await fresh(post.id)).scheduledAt).toEqual(holder.scheduledAt);
    expect((await fresh(holder.id)).scheduledAt).toEqual(holder.scheduledAt);
  });

  it('makes a queued post custom when the target is not a slot, and keeps a custom post custom on a free slot', async () => {
    const {workspace, user, ig, custom} = await scene();
    const queued = await queuePost(workspace.id, user.id, ig.id);
    const offGrid = hours(70, 11);
    expect((await reschedulePost(workspace.id, queued.id, offGrid, user.id)).post).toMatchObject({scheduleMode: 'custom', scheduledAt: offGrid});
    const post = await custom();
    expect((await reschedulePost(workspace.id, post.id, slotsFrom(schedule, 6)[5]!, user.id)).post.scheduleMode).toBe('custom');
  });

  it('a custom post sent to a free slot of its channel goes into the queue at that slot', async () => {
    const {workspace, user, ig, custom} = await scene();
    const post = await custom();
    const slot = slotsFrom(schedule, 3)[2]!;
    expect((await reschedulePost(workspace.id, post.id, slot, user.id, {queueSlot: true})).post).toMatchObject({scheduleMode: 'queue', scheduledAt: slot});
    expect(ig.id).toBeTruthy();
  });

  it('a queued post sent to another free slot stays in the queue there and frees its old slot', async () => {
    const {workspace, user, ig} = await scene();
    const post = await queuePost(workspace.id, user.id, ig.id);
    const old = (await fresh(post.id)).scheduledAt!;
    const slot = slotsFrom(schedule, 5)[4]!;
    expect((await reschedulePost(workspace.id, post.id, slot, user.id, {queueSlot: true})).post).toMatchObject({scheduleMode: 'queue', scheduledAt: slot});
    expect((await queuePost(workspace.id, user.id, ig.id)).scheduledAt).toEqual(old);
  });

  it('a post sent to a slot another post holds, or to an instant that is not a slot, is refused and keeps its time', async () => {
    const {workspace, user, ig, custom} = await scene();
    const holder = await queuePost(workspace.id, user.id, ig.id);
    const post = await custom();
    const before = (await fresh(post.id)).scheduledAt;
    const taken = await refused(reschedulePost(workspace.id, post.id, holder.scheduledAt!, user.id, {queueSlot: true}));
    expect(taken).toMatchObject({code: 422, errors: [{field: 'scheduled_at', code: 'calendar.reschedule.errors.slot_taken'}]});
    const offGrid = await refused(reschedulePost(workspace.id, post.id, hours(60, 1), user.id, {queueSlot: true}));
    expect(offGrid).toMatchObject({code: 422, errors: [{field: 'scheduled_at'}]});
    expect((await fresh(post.id)).scheduledAt).toEqual(before);
    expect((await fresh(post.id)).scheduleMode).toBe('custom');
  });

  it('a post sent to a slot past the queue window becomes custom at that slot', async () => {
    const {workspace, user, custom} = await scene();
    const post = await custom();
    const far = slotsFrom(schedule, 400)[399]!;
    expect(far.getTime()).toBeGreaterThan(NOW.getTime() + 90 * 86_400_000);
    expect((await reschedulePost(workspace.id, post.id, far, user.id, {queueSlot: true})).post).toMatchObject({scheduleMode: 'custom', scheduledAt: far});
  });

  it('a post that started publishing says so and keeps its time', async () => {
    const {workspace, user, ig} = await scene();
    const at = hours(2, 5);
    const post = await rawPost(workspace.id, ig.id, {status: 'publishing', scheduledAt: at});
    const result = await reschedulePost(workspace.id, post.id, slotsFrom(schedule, 3)[2]!, user.id, {queueSlot: true});
    expect(result.action).toBe('finalized');
    expect((await fresh(post.id)).scheduledAt).toEqual(at);
  });

  it('a draft sent to a slot stays a draft with that date; with no time it loses the date', async () => {
    const {workspace, user, ig} = await scene();
    const draft = await schedulePost(workspace.id, user.id, ig.id, {status: 'draft'});
    const slot = slotsFrom(schedule, 3)[2]!;
    expect((await reschedulePost(workspace.id, draft.id, slot, user.id, {queueSlot: true})).post).toMatchObject({status: 'draft', scheduledAt: slot, scheduleMode: null});
    expect((await reschedulePost(workspace.id, draft.id, null, user.id)).post).toMatchObject({status: 'draft', scheduledAt: null});
  });

  it('a null time takes a scheduled post off the schedule as a draft without a date', async () => {
    const {workspace, user, custom} = await scene();
    const post = await custom();
    expect((await reschedulePost(workspace.id, post.id, null, user.id)).post).toMatchObject({status: 'draft', scheduledAt: null, scheduleMode: null});
  });

  it('a null time takes a queued post out of the queue and frees its slot', async () => {
    const {workspace, user, ig} = await scene();
    const [a, b] = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    await reschedulePost(workspace.id, a.id, null, user.id);
    expect((await fresh(a.id)).status).toBe('draft');
    expect((await fresh(b.id)).scheduledAt).toEqual(slotsFrom(schedule, 2)[1]);
    expect((await queuePost(workspace.id, user.id, ig.id)).scheduledAt).toEqual(slotsFrom(schedule, 1)[0]);
  });

  it('refuses a post without a channel and a post of another workspace', async () => {
    const {workspace, user} = await setup();
    const orphan = await prisma.post.create({data: {workspaceId: workspace.id, status: 'draft'}});
    expect(await refused(reschedulePost(workspace.id, orphan.id, hours(5), user.id))).toMatchObject({code: 422, errors: [{field: 'scheduled_at', code: 'posts.errors.choose_channel'}]});
    const outsider = await setup();
    expect(await refused(reschedulePost(outsider.workspace.id, orphan.id, hours(5), outsider.user.id))).toMatchObject({code: 404});
  });

  it('a published, failed or publishing post does nothing', async () => {
    const {workspace, user, ig} = await scene();
    for (const status of ['published', 'failed', 'publishing'] as const) {
      const post = await rawPost(workspace.id, ig.id, {status, content: 'keep'});
      const result = await reschedulePost(workspace.id, post.id, hours(50), user.id);
      expect(result.action).toBe('finalized');
      expect((await fresh(post.id)).scheduledAt).toBeNull();
    }
  });

  it('a pending post is refused and keeps the request as it is', async () => {
    const {workspace, user, ig} = await scene();
    const post = await rawPost(workspace.id, ig.id, {status: 'pending_approval', scheduleMode: 'custom', scheduledAt: hours(40)});
    expect(await refused(reschedulePost(workspace.id, post.id, hours(50), user.id))).toMatchObject({code: 422, errors: [{code: 'calendar.reschedule.errors.pending'}]});
  });

  it('a scheduled post due within a minute or overdue is refused; one due in two minutes moves', async () => {
    const {workspace, user, ig} = await scene();
    const soon = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: new Date(NOW.getTime() + 30_000)});
    const overdue = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: new Date(NOW.getTime() - 60_000)});
    for (const post of [soon, overdue]) {
      expect(await refused(reschedulePost(workspace.id, post.id, hours(50), user.id))).toMatchObject({code: 422, errors: [{code: 'calendar.reschedule.errors.publishing_soon'}]});
    }
    const later = await schedulePost(workspace.id, user.id, ig.id, {scheduled_at: new Date(NOW.getTime() + 2 * 60_000).toISOString()});
    expect((await reschedulePost(workspace.id, later.id, hours(50), user.id)).post.scheduledAt).toEqual(hours(50));
  });

  it('a post that stopped being editable after the request was validated is answered as finalized', async () => {
    const {workspace, user, custom} = await scene();
    const post = await custom();
    await prisma.post.update({where: {id: post.id}, data: {status: 'published'}});
    expect((await reschedulePost(workspace.id, post.id, null, user.id)).action).toBe('finalized');
    expect((await fresh(post.id)).status).toBe('published');
  });
});
