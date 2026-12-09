import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {approvalScene, fresh, mailbox, member, refused} from './approvalSupport';
import {account, dailySchedule, freeze, NOW, prisma, queuePost, rawPost, resetStorage, schedulePost, unfreeze} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {setPublishDispatcher} = await import('../PublishDispatch.js');
const {approvePost, rejectPost} = await import('../Approvals.js');
const {updatePost} = await import('../UpdatePost.js');
const {PostEvents} = await import('../PostEvents.js');
const {approvalLockKey} = await import('../PostApproval.js');

const dispatched: string[] = [];
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const codes = (error: {errors?: Array<{code: string}>} | null) => (error?.errors ?? []).map(item => item.code);

beforeEach(() => {
  resetStorage();
  freeze();
  dispatched.length = 0;
  setPublishDispatcher(post => void dispatched.push(post.id));
  PostEvents.clear();
  mailbox();
});
afterEach(unfreeze);

/** Holds a post's approval lock in another connection until `release()`. */
async function holdLock(postId: string) {
  let release!: () => void;
  const held = new Promise<void>(resolve => void (release = resolve));
  let locked!: () => void;
  const ready = new Promise<void>(resolve => void (locked = resolve));
  const running = prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${approvalLockKey(postId)}))`;
    locked();
    await held;
  });
  await ready;
  return async () => {
    release();
    await running;
  };
}

// Ported from TryPost: tests/Feature/Posts/PostApprovalActionsTest.php.
describe('approve and reject', () => {
  it('approving a queue request adds it to the queue where the author asked', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const first = await queuePost(workspace.id, publisher.id, ig.id);
    const top = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'top'});
    const result = await approvePost(workspace.id, top.id, publisher.id);
    expect(result.action).toBe('scheduled');
    expect(result.post).toMatchObject({status: 'scheduled', scheduleMode: 'queue', approvedBy: publisher.id, approvalQueuePosition: null});
    expect(result.post.scheduledAt!.getTime()).toBeLessThan((await fresh(first.id)).scheduledAt!.getTime());
  });

  it('approving a custom request schedules it at the requested time', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const at = hours(30);
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: at.toISOString()});
    const result = await approvePost(workspace.id, request.id, publisher.id);
    expect(result.post).toMatchObject({status: 'scheduled', scheduleMode: 'custom', scheduledAt: at});
  });

  it('approving after the requested time asks for a new time', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(2).toISOString()});
    vi.setSystemTime(hours(3));
    const error = await refused(approvePost(workspace.id, request.id, publisher.id));
    expect(error).toMatchObject({code: 422});
    expect(codes(error)).toEqual(['posts.approvals.errors.time_passed']);
    expect((await fresh(request.id)).status).toBe('pending_approval');
    const retry = await approvePost(workspace.id, request.id, publisher.id, {scheduled_at: hours(10).toISOString()});
    expect(retry.post.scheduledAt).toEqual(hours(10));
  });

  it('approving after the requested time can publish now', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(2).toISOString()});
    vi.setSystemTime(hours(3));
    const result = await approvePost(workspace.id, request.id, publisher.id, {publish_now: true});
    expect(result.action).toBe('publishing');
    expect(dispatched).toEqual([request.id]);
  });

  it('approving a request without a time asks for one or publishes now', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {status: 'publishing'});
    expect(codes(await refused(approvePost(workspace.id, request.id, publisher.id)))).toEqual(['posts.approvals.errors.time_passed']);
    expect((await approvePost(workspace.id, request.id, publisher.id, {scheduled_at: hours(12).toISOString()})).post.status).toBe('scheduled');
    const other = await schedulePost(workspace.id, requester.id, ig.id, {status: 'publishing'});
    expect((await approvePost(workspace.id, other.id, publisher.id, {publish_now: true})).action).toBe('publishing');
  });

  it('approving a queue request on a channel without posting times keeps it pending', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    await prisma.socialAccount.update({where: {id: ig.id}, data: {postingSchedule: []}});
    const error = await refused(approvePost(workspace.id, request.id, publisher.id));
    expect(codes(error)).toEqual(['posts.errors.queue_requires_schedule']);
    expect((await fresh(request.id)).status).toBe('pending_approval');
  });

  it('a second approval is rejected', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    await approvePost(workspace.id, request.id, publisher.id);
    const error = await refused(approvePost(workspace.id, request.id, publisher.id));
    expect(error).toMatchObject({code: 422});
    expect(codes(error)).toEqual(['posts.approvals.errors.not_pending']);
  });

  it('rejecting moves the post back to drafts and keeps its time', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const at = hours(30);
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: at.toISOString()});
    const post = await rejectPost(workspace.id, request.id, publisher.id);
    expect(post).toMatchObject({status: 'draft', scheduledAt: at, scheduleMode: null, approvalRequestedBy: null, approvedBy: null});
  });

  it('a direct publisher who is not an admin can approve', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const membership = await prisma.membership.findUniqueOrThrow({where: {userId_workspaceId: {userId: publisher.id, workspaceId: workspace.id}}});
    expect(membership.role).toBe('MEMBER');
    const request = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    expect((await approvePost(workspace.id, request.id, publisher.id)).post.status).toBe('scheduled');
  });

  it('members who need approval cannot approve or reject', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const other = await member(workspace.id, true);
    const request = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    for (const actor of [requester, other]) {
      expect(await refused(approvePost(workspace.id, request.id, actor.id))).toMatchObject({code: 403});
      expect(await refused(rejectPost(workspace.id, request.id, actor.id))).toMatchObject({code: 403});
    }
    expect((await fresh(request.id)).status).toBe('pending_approval');
  });

  it('a post of another workspace is not found', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const other = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    expect(await refused(approvePost(other.workspace.id, request.id, other.publisher.id))).toMatchObject({code: 404});
    expect(await refused(rejectPost(other.workspace.id, request.id, other.publisher.id))).toMatchObject({code: 404});
    void publisher;
  });

  it('approving notifies the post scheduled event', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const events: Array<[string, string]> = [];
    PostEvents.subscribe(event => void events.push([event.type, event.postId]));
    await approvePost(workspace.id, request.id, publisher.id);
    expect(events).toEqual([['post.scheduled', request.id]]);
  });

  it('approving while another approval holds the post reports the queue as busy', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const release = await holdLock(request.id);
    const error = await refused(approvePost(workspace.id, request.id, publisher.id, {}, {lockWaitMs: 150}));
    await release();
    expect(error).toMatchObject({code: 409, name: 'QueueBusyError'});
    expect((await fresh(request.id)).status).toBe('pending_approval');
  });

  it('approving a request that misses what the network requires keeps it pending', async () => {
    const {workspace, publisher, requester, ig} = await approvalScene();
    const request = await rawPost(workspace.id, ig.id, {status: 'pending_approval', scheduleMode: 'custom', scheduledAt: hours(30), userId: requester.id, approvalRequestedBy: requester.id, approvalRequestedAt: NOW, media: []});
    const error = await refused(approvePost(workspace.id, request.id, publisher.id));
    expect(error).toMatchObject({code: 422});
    expect((await fresh(request.id)).status).toBe('pending_approval');
  });

  it('rejecting while another approval holds the post reports the queue as busy', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const release = await holdLock(request.id);
    const error = await refused(rejectPost(workspace.id, request.id, publisher.id, {lockWaitMs: 150}));
    await release();
    expect(error).toMatchObject({code: 409});
  });

  it('approving from the composer waits for the same approval lock', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const release = await holdLock(request.id);
    const error = await refused(updatePost(workspace.id, request.id, {status: 'scheduled', queue: 'next'}, publisher.id, {lockWaitMs: 150}));
    await release();
    expect(error).toMatchObject({code: 409});
    expect((await fresh(request.id)).status).toBe('pending_approval');
  });

  it('a queued post edited by a member who needs approval keeps reserving its slot until approved', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const queued = await queuePost(workspace.id, publisher.id, ig.id);
    const slot = queued.scheduledAt!;
    await updatePost(workspace.id, queued.id, {content: 'edit'}, requester.id);
    const other = await queuePost(workspace.id, publisher.id, ig.id);
    expect(other.scheduledAt!.getTime()).not.toBe(slot.getTime());
    const approved = await approvePost(workspace.id, queued.id, publisher.id);
    expect(approved.post).toMatchObject({status: 'scheduled', scheduledAt: slot, content: 'edit'});
  });

  it('rejecting a pending edit of a queued post frees its slot', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const queued = await queuePost(workspace.id, publisher.id, ig.id);
    const slot = queued.scheduledAt!;
    await updatePost(workspace.id, queued.id, {content: 'edit'}, requester.id);
    await rejectPost(workspace.id, queued.id, publisher.id);
    const next = await queuePost(workspace.id, publisher.id, ig.id);
    expect(next.scheduledAt).toEqual(slot);
  });

  it('approving a pending edit whose slot vanished places it in the first free slot', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const queued = await queuePost(workspace.id, publisher.id, ig.id);
    expect(queued.scheduledAt!.toISOString()).toBe('2030-03-10T15:00:00.000Z');
    await updatePost(workspace.id, queued.id, {content: 'edit'}, requester.id);
    await prisma.socialAccount.update({where: {id: ig.id}, data: {postingSchedule: dailySchedule(['18:00']) as never}});
    const approved = await approvePost(workspace.id, queued.id, publisher.id);
    expect(approved.post).toMatchObject({status: 'scheduled', scheduleMode: 'queue'});
    expect(approved.post.scheduledAt!.toISOString()).toBe('2030-03-10T18:00:00.000Z');
  });

  it('a request keeps its meta through approval (polls need Threads, which is still off)', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(30).toISOString()});
    const approved = await approvePost(workspace.id, request.id, publisher.id);
    expect(approved.post.meta).toEqual(request.meta);
  });

  it('approving a request on a channel that lost the publish scope is refused and the request stays pending', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(30).toISOString()});
    await prisma.socialAccount.update({where: {id: ig.id}, data: {scopes: ['instagram_business_basic']}});
    const error = await refused(approvePost(workspace.id, request.id, publisher.id));
    expect(codes(error)).toEqual(['reconnect.publish']);
    expect((await fresh(request.id)).status).toBe('pending_approval');
  });

  it('an approver who cannot manage channels is told an admin needs to reconnect the channel', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const admin = await member(workspace.id, false, 'ADMIN');
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(30).toISOString()});
    await prisma.socialAccount.update({where: {id: ig.id}, data: {scopes: ['instagram_business_basic']}});
    const asMember = await refused(approvePost(workspace.id, request.id, publisher.id));
    const asAdmin = await refused(approvePost(workspace.id, request.id, admin.id));
    expect(asMember?.errors?.[0]?.message).not.toBe(asAdmin?.errors?.[0]?.message);
    expect(asMember?.errors?.[0]?.message.toLowerCase()).toContain('admin');
  });

  it('rejects a choice with an invalid time or both a time and publish now', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    expect(codes(await refused(approvePost(workspace.id, request.id, publisher.id, {scheduled_at: 'nope'})))).toEqual(['validation.date']);
    expect(codes(await refused(approvePost(workspace.id, request.id, publisher.id, {scheduled_at: hours(-1).toISOString()})))).toEqual(['validation.after']);
    expect(codes(await refused(approvePost(workspace.id, request.id, publisher.id, {scheduled_at: hours(5).toISOString(), publish_now: true})))).toEqual(['validation.prohibits']);
  });
});

// Ported from TryPost: tests/Feature/Posts/PostLabelsApprovalMemberTest.php.
describe('labels of a request', () => {
  it('a member who needs approval can edit the labels of a post without changing its status', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const label = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'Promo', color: '#112233'}});
    await updatePost(workspace.id, request.id, {label_ids: [label.id]}, requester.id);
    const after = await prisma.post.findUniqueOrThrow({where: {id: request.id}, include: {labels: true}});
    expect(after.status).toBe('pending_approval');
    expect(after.labels.map(item => item.labelId)).toEqual([label.id]);
    void account;
  });
});
