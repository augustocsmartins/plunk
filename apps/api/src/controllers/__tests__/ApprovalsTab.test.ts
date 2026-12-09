import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {jwt} from '../../middleware/auth.js';
import {approvalScene, mailbox, member} from '../../services/posts/__tests__/approvalSupport';
import {account, buildApp, freeze, NOW, prisma, queuePost, rawPost, resetStorage, schedulePost, unfreeze} from '../../services/posts/__tests__/support';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const list = (workspaceId: string, userId: string, query: Record<string, unknown> = {}, channelId?: string) =>
  request(app).get(`/workspaces/${workspaceId}${channelId ? `/social-channels/${channelId}` : ''}/publish/list`).query(query).set('Cookie', cookie(userId));
const ids = (body: {data: {posts: {data: Array<{id: string}>}}}) => body.data.posts.data.map(card => card.id);

beforeEach(() => {
  resetStorage();
  freeze();
  mailbox();
});
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/Posts/ApprovalsTabTest.php.
describe('approvals tab', () => {
  it('approvers count and list every pending post, timed first then unscheduled', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const other = await member(workspace.id, true);
    const noTime = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const later = await schedulePost(workspace.id, other.id, ig.id, {scheduled_at: hours(50).toISOString()});
    const sooner = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(30).toISOString()});
    const res = await list(workspace.id, publisher.id, {tab: 'approvals'});
    expect(res.body.data.tab).toBe('approvals');
    expect(res.body.data.counts.approvals).toBe(3);
    expect(ids(res.body)).toEqual([sooner.id, later.id, noTime.id]);
    expect(res.body.data.posts.data[2].approvalRequester).toMatchObject({id: requester.id});
  });

  it('requesters only count and see their own pending posts', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const other = await member(workspace.id, true);
    const mine = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    await schedulePost(workspace.id, other.id, ig.id, {queue: 'next'});
    const res = await list(workspace.id, requester.id, {tab: 'approvals'});
    expect(res.body.data.counts.approvals).toBe(1);
    expect(ids(res.body)).toEqual([mine.id]);
  });

  it('the approvals count follows the channel scope', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const second = await account(workspace.id, {username: 'filial', platformUserId: 'ig-second'});
    await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    await schedulePost(workspace.id, requester.id, second.id, {queue: 'next'});
    expect((await list(workspace.id, publisher.id)).body.data.counts.approvals).toBe(2);
    expect((await list(workspace.id, publisher.id, {}, ig.id)).body.data.counts.approvals).toBe(1);
  });

  it('pending posts never show in the queue or drafts tabs', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request_ = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(30).toISOString()});
    for (const tab of ['queue', 'drafts']) expect(ids((await list(workspace.id, publisher.id, {tab})).body)).not.toContain(request_.id);
  });

  it('a notes link to a pending post opens the approvals tab', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request_ = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const res = await list(workspace.id, publisher.id, {post: request_.id, note: '00000000-0000-4000-8000-000000000000'});
    expect(res.body.data.tab).toBe('approvals');
    expect(res.body.data.openPostDetails.id).toBe(request_.id);
  });

  it('a requester sees in approvals the scheduled post they sent back for approval', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const queued = await queuePost(workspace.id, publisher.id, ig.id);
    await request(app).put(`/workspaces/${workspace.id}/posts/${queued.id}`).set('Cookie', cookie(requester.id)).send({content: 'edit'});
    const res = await list(workspace.id, requester.id, {tab: 'approvals'});
    expect(ids(res.body)).toEqual([queued.id]);
    expect(res.body.data.posts.data[0].approvalRequester).toMatchObject({id: requester.id});
  });

  it("a requester does not see another member's request, even by a deep link", async () => {
    const {workspace, requester, ig} = await approvalScene();
    const other = await member(workspace.id, true);
    const theirs = await schedulePost(workspace.id, other.id, ig.id, {queue: 'next'});
    const res = await list(workspace.id, requester.id, {tab: 'approvals', post: theirs.id});
    expect(ids(res.body)).toEqual([]);
    expect(res.body.data.openPostDetails ?? null).toBeNull();
    expect(res.body.data.counts.approvals ?? 0).toBe(0);
  });

  it('the board gains the approvals column once the workspace uses approval, after drafts', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const own = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const res = await request(app).get(`/workspaces/${workspace.id}/publish/board`).set('Cookie', cookie(publisher.id));
    expect(res.body.data.boardColumns.map((column: {key: string}) => column.key)).toEqual(['draft', 'approvals', 'scheduled', 'published', 'failed']);
    expect(res.body.data.columns.approvals.posts.data.map((card: {id: string}) => card.id)).toEqual([own.id]);
    const plain = await approvalScene();
    await prisma.membership.updateMany({where: {workspaceId: plain.workspace.id}, data: {requiresApproval: false}});
    const flat = await request(app).get(`/workspaces/${plain.workspace.id}/publish/board`).set('Cookie', cookie(plain.owner.id));
    expect(flat.body.data.boardColumns.map((column: {key: string}) => column.key)).toEqual(['draft', 'scheduled', 'published', 'failed']);
    void rawPost;
  });
});
