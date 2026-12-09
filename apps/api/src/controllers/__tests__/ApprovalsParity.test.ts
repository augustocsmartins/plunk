import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {jwt} from '../../middleware/auth.js';
import {approvalScene, mailbox, member} from '../../services/posts/__tests__/approvalSupport';
import {buildApp, freeze, NOW, prisma, queuePost, resetStorage, schedulePost, unfreeze} from '../../services/posts/__tests__/support';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const app = await buildApp();
const as = (userId: string) => ({Cookie: `next_token=${jwt.sign(userId)}`});
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const url = (workspaceId: string, path: string) => `/workspaces/${workspaceId}/posts/${path}`;

beforeEach(() => {
  resetStorage();
  freeze();
  mailbox();
});
afterEach(unfreeze);

/**
 * Ported from TryPost: tests/Feature/Parity/ApprovalsParityTest.php. TryPost runs each case through the web, the API and MCP; Plunk's
 * API keys (E1) and MCP tools (E3) do not exist yet, so these run the session endpoints, whose rules live in services every entry point
 * will share (the service tests cover the gate itself).
 */
describe('approvals through the session API', () => {
  it('an approver approves with the requested time, with a new time, or rejects, and the post goes back to a draft', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const requested = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(30).toISOString()});
    const asked = await request(app).post(url(workspace.id, `${requested.id}/approve`)).set(as(publisher.id)).send({});
    expect(asked.status).toBe(200);
    expect(asked.body.data).toMatchObject({action: 'scheduled', post: {status: 'scheduled', scheduledAt: hours(30).toISOString(), approvedBy: publisher.id}});

    const late = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(31).toISOString()});
    const newTime = await request(app).post(url(workspace.id, `${late.id}/approve`)).set(as(publisher.id)).send({scheduled_at: hours(60).toISOString()});
    expect(newTime.body.data.post.scheduledAt).toBe(hours(60).toISOString());

    const toReject = await queuePost(workspace.id, requester.id, ig.id);
    const rejected = await request(app).post(url(workspace.id, `${toReject.id}/reject`)).set(as(publisher.id)).send({});
    expect(rejected.body.data.post).toMatchObject({status: 'draft', approvalRequestedBy: null});
  });

  it('a member who needs approval cannot approve or reject; a direct publisher who is not an admin can', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    for (const action of ['approve', 'reject']) expect((await request(app).post(url(workspace.id, `${post.id}/${action}`)).set(as(requester.id)).send({})).status).toBe(403);
    expect((await request(app).post(url(workspace.id, `${post.id}/reject`)).set(as(publisher.id)).send({})).status).toBe(200);
  });

  it('a post that is no longer pending cannot be approved, with the same message everywhere', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    await request(app).post(url(workspace.id, `${post.id}/approve`)).set(as(publisher.id)).send({});
    const again = await request(app).post(url(workspace.id, `${post.id}/approve`)).set(as(publisher.id)).send({});
    expect(again.status).toBe(422);
    expect(again.body.errors[0]).toMatchObject({field: 'post', message: 'This post is no longer waiting for approval.'});
  });

  it('approving with an invalid time, or with both a time and publish now, gives the validation message', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const bad = await request(app).post(url(workspace.id, `${post.id}/approve`)).set(as(publisher.id)).send({scheduled_at: 'tomorrow-ish'});
    expect(bad.status).toBe(422);
    expect(bad.body.errors[0]).toMatchObject({field: 'scheduled_at', code: 'validation.date'});
    const both = await request(app).post(url(workspace.id, `${post.id}/approve`)).set(as(publisher.id)).send({scheduled_at: hours(10).toISOString(), publish_now: true});
    expect(both.body.errors[0]).toMatchObject({field: 'scheduled_at', code: 'validation.prohibits'});
  });

  it('a requester gets not found for another member request on read, edit, approve and notes, and still reaches their own', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const other = await member(workspace.id, true);
    const theirs = await schedulePost(workspace.id, other.id, ig.id, {queue: 'next'});
    const mine = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    for (const [method, path] of [['get', theirs.id], ['put', theirs.id], ['post', `${theirs.id}/approve`], ['get', `${theirs.id}/notes`]] as const) {
      expect((await request(app)[method](url(workspace.id, path)).set(as(requester.id)).send({})).status, `${method} ${path}`).toBe(404);
    }
    expect((await request(app).get(url(workspace.id, mine.id)).set(as(requester.id))).status).toBe(200);
    expect((await request(app).get(url(workspace.id, theirs.id)).set(as(publisher.id))).status).toBe(200);
  });

  it('a requester editing an approved scheduled post sends it back for approval', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: hours(30).toISOString()});
    const res = await request(app).put(url(workspace.id, post.id)).set(as(requester.id)).send({content: 'changed'});
    expect(res.body.data).toMatchObject({action: 'pending_approval', post: {status: 'pending_approval'}});
  });

  it('a requester queueing or publishing now ends pending, from the schedule action too', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const draft = await schedulePost(workspace.id, requester.id, ig.id, {status: 'draft'});
    const queued = await request(app).put(url(workspace.id, `${draft.id}/schedule`)).set(as(requester.id)).send({action: 'queue_next'});
    expect(queued.body.data.post).toMatchObject({status: 'pending_approval', scheduleMode: 'queue'});
    const other = await schedulePost(workspace.id, requester.id, ig.id, {status: 'draft'});
    const now = await request(app).put(url(workspace.id, `${other.id}/schedule`)).set(as(requester.id)).send({action: 'publish_now'});
    expect(now.body.data.post.status).toBe('pending_approval');
  });

  it('a member who needs approval deletes only their own posts, or a request they made while pending', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const others = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: hours(30).toISOString()});
    const own = await schedulePost(workspace.id, requester.id, ig.id, {status: 'draft'});
    const requested = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const approved = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: hours(31).toISOString()});
    await prisma.post.update({where: {id: approved.id}, data: {approvalRequestedBy: requester.id}});
    expect((await request(app).delete(url(workspace.id, others.id)).set(as(requester.id))).status).toBe(403);
    expect((await request(app).delete(url(workspace.id, approved.id)).set(as(requester.id))).status).toBe(403);
    expect((await request(app).delete(url(workspace.id, own.id)).set(as(requester.id))).status).toBe(204);
    expect((await request(app).delete(url(workspace.id, requested.id)).set(as(requester.id))).status).toBe(204);
    expect((await request(app).delete(url(workspace.id, others.id)).set(as(publisher.id))).status).toBe(204);
  });

  it('post routes answer not found for an id that is not a uuid and for a user outside the workspace', async () => {
    const {workspace, requester, publisher} = await approvalScene();
    expect((await request(app).post(url(workspace.id, 'nope/approve')).set(as(publisher.id)).send({})).status).toBe(404);
    expect((await request(app).get(url(workspace.id, 'nope/notes')).set(as(requester.id))).status).toBe(404);
    const stranger = await approvalScene();
    expect((await request(app).post(url(workspace.id, '00000000-0000-4000-8000-000000000000/approve')).set(as(stranger.publisher.id)).send({})).status).toBe(404);
  });
});

describe('the "needs approval" switch of a member', () => {
  it('owners and admins set it for members, never for owners and admins, and it gates the next save at once', async () => {
    const {workspace, owner, publisher, ig} = await approvalScene();
    const admin = await member(workspace.id, false, 'ADMIN');
    const path = (userId: string) => `/workspaces/${workspace.id}/members/${userId}/requires-approval`;
    expect((await request(app).put(path(publisher.id)).set(as(publisher.id)).send({requires_approval: true})).status).toBe(403);
    expect((await request(app).put(path(publisher.id)).set(as(owner.id)).send({requires_approval: 'yes'})).status).toBe(422);
    expect((await request(app).put(path(admin.id)).set(as(owner.id)).send({requires_approval: true})).status).toBe(422);
    expect((await request(app).put(path(publisher.id)).set(as(admin.id)).send({requires_approval: true})).body.data).toEqual({userId: publisher.id, requiresApproval: true});
    expect((await schedulePost(workspace.id, publisher.id, ig.id, {queue: 'next'})).status).toBe('pending_approval');
    expect((await request(app).put(path(publisher.id)).set(as(owner.id)).send({requires_approval: false})).status).toBe(200);
    expect((await schedulePost(workspace.id, publisher.id, ig.id, {queue: 'next'})).status).toBe('scheduled');
    const members = await request(app).get(`/workspaces/${workspace.id}/members`).set(as(owner.id));
    void members;
  });
});

describe('recurrence through the session API', () => {
  it('a direct publisher makes a scheduled post recurring and stops it; a requester may only stop it', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: hours(30).toISOString()});
    const path = url(workspace.id, `${post.id}/recurrence`);
    const set = await request(app).put(path).set(as(publisher.id)).send({interval: 1, frequency: 'week', times: 3});
    expect(set.body.data.recurrence).toEqual({interval: 1, frequency: 'week', remaining: 3, originAt: null, anchorAt: null});
    expect((await request(app).put(path).set(as(requester.id)).send({interval: 1, frequency: 'week', times: 3})).status).toBe(403);
    expect((await request(app).put(path).set(as(publisher.id)).send({interval: 0, frequency: 'week', times: 3})).status).toBe(422);
    expect((await request(app).delete(path).set(as(requester.id))).body.data.recurrence).toBeNull();
    const draft = await schedulePost(workspace.id, publisher.id, ig.id, {status: 'draft'});
    const refused = await request(app).put(url(workspace.id, `${draft.id}/recurrence`)).set(as(publisher.id)).send({interval: 1, frequency: 'day', times: 2});
    expect(refused.body.errors[0].message).toBe('Only scheduled posts can repeat.');
  });
});
