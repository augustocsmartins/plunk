import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {jwt} from '../../middleware/auth.js';
import {holdLock} from '../../services/posts/__tests__/QueueOps.shared';
import {account, buildApp, codesOf, dailySchedule, fieldsOf, freeze, NOW, prisma, queuePost, rawPost, resetStorage, schedulePost, setup, slotsFrom, unfreeze} from '../../services/posts/__tests__/support';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const {setPublishDispatcher} = await import('../../services/posts/PublishDispatch.js');
const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const schedule = dailySchedule();
const hours = (count: number, extraMinutes = 0) => new Date(NOW.getTime() + count * 3_600_000 + extraMinutes * 60_000).toISOString();

const put = (workspaceId: string, userId: string, path: string, body: unknown) =>
  request(app).put(`/workspaces/${workspaceId}/${path}`).set('Cookie', cookie(userId)).send(body as object);
const act = (workspaceId: string, userId: string, postId: string, body: unknown) => put(workspaceId, userId, `posts/${postId}/schedule`, body);

beforeEach(() => {
  resetStorage();
  setPublishDispatcher(() => undefined);
  freeze();
});
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/Posts/PostScheduleActionTest.php and the request rules of ReschedulePostTest.php.
describe('PUT posts/:id/schedule', () => {
  it('draft on a queued post unqueues it and the rest of the queue keeps its slots', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const res = await act(workspace.id, user.id, posts[0]!.id, {action: 'draft'});
    expect(res.status).toBe(200);
    expect(res.body.data.post).toMatchObject({status: 'draft', scheduleMode: null});
    expect(res.body.data.notice).toBeNull();
    expect((await prisma.post.findUniqueOrThrow({where: {id: posts[1]!.id}})).scheduledAt).toEqual(slotsFrom(schedule, 2)[1]);
  });

  it('queue next on a draft adds it to the queue and says it was added', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const draft = await schedulePost(workspace.id, user.id, ig.id, {status: 'draft'});
    const res = await act(workspace.id, user.id, draft.id, {action: 'queue_next'});
    expect(res.body.data).toMatchObject({action: 'scheduled', notice: 'queue_added', post: {status: 'scheduled', scheduleMode: 'queue', scheduledAt: slotsFrom(schedule, 1)[0]!.toISOString()}});
  });

  it('queue next on a channel without posting times is rejected and the draft stays a draft', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id, {postingSchedule: null});
    const draft = await schedulePost(workspace.id, user.id, ig.id, {status: 'draft'});
    const res = await act(workspace.id, user.id, draft.id, {action: 'queue_next'});
    expect(res.status).toBe(422);
    expect(codesOf(res.body)).toContain('posts.errors.queue_requires_schedule');
    expect((await prisma.post.findUniqueOrThrow({where: {id: draft.id}})).status).toBe('draft');
  });

  it('queue top moves the last queued post to the front and says it went to the top', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const res = await act(workspace.id, user.id, posts[2]!.id, {action: 'queue_top'});
    expect(res.body.data.notice).toBe('queue_moved_to_top');
    expect(res.body.data.post.scheduledAt).toBe(slotsFrom(schedule, 1)[0]!.toISOString());
    expect((await prisma.post.findUniqueOrThrow({where: {id: posts[0]!.id}})).scheduledAt).toEqual(slotsFrom(schedule, 2)[1]);
  });

  it('publish now hands the post to the publisher', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await queuePost(workspace.id, user.id, ig.id);
    const dispatched: string[] = [];
    setPublishDispatcher(p => void dispatched.push(p.id));
    const res = await act(workspace.id, user.id, post.id, {action: 'publish_now'});
    expect(res.body.data).toMatchObject({action: 'publishing', post: {status: 'publishing'}});
    expect(dispatched).toEqual([post.id]);
  });

  it('publish now on a post without a channel is rejected', async () => {
    const {workspace, user} = await setup();
    const orphan = await prisma.post.create({data: {workspaceId: workspace.id, content: 'x'}});
    const res = await act(workspace.id, user.id, orphan.id, {action: 'publish_now'});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toContain('social_account_id');
  });

  it('a user outside the workspace, an unknown action, a list action and a post of another workspace are refused', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await queuePost(workspace.id, user.id, ig.id);
    const outsider = await setup();
    expect((await act(workspace.id, outsider.user.id, post.id, {action: 'draft'})).status).toBe(404);
    expect((await act(outsider.workspace.id, outsider.user.id, post.id, {action: 'draft'})).status).toBe(404);
    expect(fieldsOf((await act(workspace.id, user.id, post.id, {action: 'explode'})).body)).toContain('action');
    expect(fieldsOf((await act(workspace.id, user.id, post.id, {action: ['draft']})).body)).toContain('action');
    expect(fieldsOf((await act(workspace.id, user.id, post.id, {})).body)).toContain('action');
    expect((await request(app).put(`/workspaces/${workspace.id}/posts/${post.id}/schedule`).send({action: 'draft'})).status).toBe(401);
  });

  it('a post that can no longer be edited answers finalized with no notice', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await rawPost(workspace.id, ig.id, {status: 'published'});
    const res = await act(workspace.id, user.id, post.id, {action: 'queue_next'});
    expect(res.body.data).toMatchObject({action: 'finalized', notice: null});
  });
});

describe('reschedule request rules', () => {
  const scene = async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await schedulePost(workspace.id, user.id, ig.id, {scheduled_at: hours(40, 7)});
    return {workspace, user, ig, post};
  };

  it('moves the post to the instant it receives', async () => {
    const {workspace, user, post} = await scene();
    const target = hours(80, 3);
    const res = await act(workspace.id, user.id, post.id, {action: 'reschedule', scheduled_at: target});
    expect(res.body.data.post).toMatchObject({scheduledAt: target, scheduleMode: 'custom'});
  });

  it('refuses a past instant, a time past the 2038 ceiling, a number, a malformed time and a missing field', async () => {
    const {workspace, user, post} = await scene();
    const before = (await prisma.post.findUniqueOrThrow({where: {id: post.id}})).scheduledAt;
    const send = (body: Record<string, unknown>) => act(workspace.id, user.id, post.id, {action: 'reschedule', ...body});
    expect(codesOf((await send({scheduled_at: hours(-3)})).body)).toContain('calendar.reschedule.errors.past');
    expect(codesOf((await send({scheduled_at: '2038-01-19T10:00:00Z'})).body)).toContain('calendar.reschedule.errors.too_far');
    expect((await send({scheduled_at: 1_900_000_000})).status).toBe(422);
    expect((await send({scheduled_at: 'tomorrow-ish'})).status).toBe(422);
    expect((await act(workspace.id, user.id, post.id, {action: 'reschedule'})).status).toBe(422);
    expect((await send({scheduled_at: hours(80), queue_slot: 'yes'})).status).toBe(422);
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).scheduledAt).toEqual(before);
  });

  it('another action ignores a stray past time and a stray queue_slot', async () => {
    const {workspace, user, post} = await scene();
    const res = await act(workspace.id, user.id, post.id, {action: 'draft', scheduled_at: hours(-5), queue_slot: true});
    expect(res.status).toBe(200);
    expect(res.body.data.post.status).toBe('draft');
  });

  it('a null time takes a post scheduled after the request was validated off the schedule', async () => {
    const {workspace, user, post} = await scene();
    const res = await act(workspace.id, user.id, post.id, {action: 'reschedule', scheduled_at: null});
    expect(res.body.data.post).toMatchObject({status: 'draft', scheduledAt: null});
  });

  it('queue_slot sends a custom post to a free slot as a queue post', async () => {
    const {workspace, user, post} = await scene();
    const slot = slotsFrom(schedule, 3)[2]!.toISOString();
    const res = await act(workspace.id, user.id, post.id, {action: 'reschedule', scheduled_at: slot, queue_slot: true});
    expect(res.body.data.post).toMatchObject({scheduleMode: 'queue', scheduledAt: slot});
  });
});

// Ported from TryPost: ChannelQueueController, ReorderChannelQueueTest, MoveChannelPostToQueueSlotTest, ListFreeQueueSlots.
describe('queue routes', () => {
  it('lists the free slots of a channel, skipping held ones, and refuses a foreign channel', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const held = await queuePost(workspace.id, user.id, ig.id);
    const res = await request(app).get(`/workspaces/${workspace.id}/social-channels/${ig.id}/queue/slots`).set('Cookie', cookie(user.id));
    expect(res.status).toBe(200);
    expect(res.body.data.slots).toHaveLength(30);
    expect(res.body.data.slots).not.toContain(held.scheduledAt!.toISOString());
    expect(res.body.data.slots[0]).toBe(slotsFrom(schedule, 2)[1]!.toISOString());
    const outsider = await setup();
    expect((await request(app).get(`/workspaces/${outsider.workspace.id}/social-channels/${ig.id}/queue/slots`).set('Cookie', cookie(outsider.user.id))).status).toBe(404);
  });

  it('every listed slot is accepted by move to slot', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await schedulePost(workspace.id, user.id, ig.id, {scheduled_at: hours(30, 9)});
    const slots = (await request(app).get(`/workspaces/${workspace.id}/social-channels/${ig.id}/queue/slots`).set('Cookie', cookie(user.id))).body.data.slots as string[];
    const res = await put(workspace.id, user.id, `social-channels/${ig.id}/queue/slot`, {post_id: post.id, slot_at: slots.at(-1)});
    expect(res.status).toBe(200);
    expect(res.body.data.post).toMatchObject({scheduleMode: 'queue', scheduledAt: slots.at(-1)});
  });

  it('reorders the head of the queue and refuses ids that are not the head, duplicates and bad bodies', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const path = `social-channels/${ig.id}/queue/order`;
    expect((await put(workspace.id, user.id, path, {post_ids: [posts[1]!.id, posts[0]!.id]})).status).toBe(200);
    expect((await prisma.post.findUniqueOrThrow({where: {id: posts[1]!.id}})).scheduledAt).toEqual(slotsFrom(schedule, 1)[0]);
    const stale = await put(workspace.id, user.id, path, {post_ids: [posts[0]!.id, posts[2]!.id]});
    expect(stale.status).toBe(422);
    expect(codesOf(stale.body)).toContain('posts.errors.queue_order_stale');
    expect((await put(workspace.id, user.id, path, {post_ids: [posts[0]!.id, posts[0]!.id]})).status).toBe(422);
    expect((await put(workspace.id, user.id, path, {post_ids: []})).status).toBe(422);
    expect((await put(workspace.id, user.id, path, {post_ids: ['nope']})).status).toBe(422);
    expect((await put(workspace.id, user.id, path, {})).status).toBe(422);
  });

  it('the slot route requires a post id and a slot instant', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const path = `social-channels/${ig.id}/queue/slot`;
    expect((await put(workspace.id, user.id, path, {})).status).toBe(422);
    expect((await put(workspace.id, user.id, path, {post_id: '00000000-0000-4000-8000-000000000000'})).status).toBe(422);
    expect(fieldsOf((await put(workspace.id, user.id, path, {post_id: '00000000-0000-4000-8000-000000000000', slot_at: 'nope'})).body)).toContain('slot_at');
  });

  it('foreign channels are refused on the order and slot routes', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await queuePost(workspace.id, user.id, ig.id);
    const outsider = await setup();
    expect((await put(outsider.workspace.id, outsider.user.id, `social-channels/${ig.id}/queue/order`, {post_ids: [post.id]})).status).toBe(404);
    expect((await put(outsider.workspace.id, outsider.user.id, `social-channels/${ig.id}/queue/slot`, {post_id: post.id, slot_at: slotsFrom(schedule, 3)[2]!.toISOString()})).status).toBe(404);
  });

  it('a busy channel lock answers 409 on the order and slot routes and changes nothing', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [await queuePost(workspace.id, user.id, ig.id), await queuePost(workspace.id, user.id, ig.id)];
    const release = await holdLock(ig.id);
    try {
      expect((await put(workspace.id, user.id, `social-channels/${ig.id}/queue/order`, {post_ids: [posts[1]!.id, posts[0]!.id]})).status).toBe(409);
      expect((await put(workspace.id, user.id, `social-channels/${ig.id}/queue/slot`, {post_id: posts[0]!.id, slot_at: slotsFrom(schedule, 4)[3]!.toISOString()})).status).toBe(409);
      expect((await act(workspace.id, user.id, posts[0]!.id, {action: 'queue_top'})).status).toBe(409);
    } finally {
      await release();
    }
    expect((await prisma.post.findUniqueOrThrow({where: {id: posts[0]!.id}})).scheduledAt).toEqual(slotsFrom(schedule, 1)[0]);
  });
});
