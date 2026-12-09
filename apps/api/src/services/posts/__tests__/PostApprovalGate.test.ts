import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {approvalScene, fresh, mailbox, member} from './approvalSupport';
import {freeze, NOW, prisma, queuePost, rawPost, resetStorage, schedulePost, unfreeze, upload} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {setPublishDispatcher} = await import('../PublishDispatch.js');
const {updatePost} = await import('../UpdatePost.js');
const {createPosts} = await import('../CreatePosts.js');
const {PostEvents} = await import('../PostEvents.js');
const {claimDueScheduledPosts} = await import('../../../jobs/post-publish-scheduler.js');

const dispatched: string[] = [];
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);

beforeEach(() => {
  resetStorage();
  freeze();
  dispatched.length = 0;
  setPublishDispatcher(post => void dispatched.push(post.id));
  PostEvents.clear();
  mailbox();
});
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/Posts/PostApprovalGateTest.php (a requester's schedule, queue and publish-now wait for approval).
describe('post approval gate', () => {
  it('a requester queue request waits for approval without taking a slot', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await queuePost(workspace.id, requester.id, ig.id);
    expect(request).toMatchObject({status: 'pending_approval', scheduleMode: 'queue', scheduledAt: null, approvalQueuePosition: 'next', approvalRequestedBy: requester.id, approvedBy: null});
    expect(request.approvalRequestedAt).toBeInstanceOf(Date);
    const direct = await queuePost(workspace.id, publisher.id, ig.id);
    expect(direct.scheduledAt?.toISOString()).toBe('2030-03-10T15:00:00.000Z');
  });

  it('a requester custom time waits for approval with that time', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const at = hours(30);
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: at.toISOString()});
    expect(request).toMatchObject({status: 'pending_approval', scheduleMode: 'custom', scheduledAt: at});
  });

  it('a requester publish now request waits for approval without a time', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {status: 'publishing'});
    expect(request).toMatchObject({status: 'pending_approval', scheduledAt: null, scheduleMode: null});
    expect(dispatched).toEqual([]);
  });

  it('a requester draft stays a draft', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const draft = await schedulePost(workspace.id, requester.id, ig.id, {status: 'draft'});
    expect(draft).toMatchObject({status: 'draft', approvalRequestedAt: null, approvalRequestedBy: null});
  });

  it('a direct publisher is never gated', async () => {
    const {workspace, publisher, owner, ig} = await approvalScene();
    const admin = await member(workspace.id, true, 'ADMIN');
    expect((await schedulePost(workspace.id, publisher.id, ig.id, {queue: 'next'})).status).toBe('scheduled');
    expect((await schedulePost(workspace.id, owner.id, ig.id, {scheduled_at: hours(40).toISOString()})).status).toBe('scheduled');
    // An admin always publishes directly, even with the switch on.
    expect((await schedulePost(workspace.id, admin.id, ig.id, {scheduled_at: hours(41).toISOString()})).status).toBe('scheduled');
  });

  it('a requester can never bypass approval, whatever the entry point (the public api and mcp share the service)', async () => {
    const {workspace, requester, ig} = await approvalScene();
    for (const via of ['api', 'web', 'mcp'] as const) {
      const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next', created_via: via});
      expect(post).toMatchObject({status: 'pending_approval', createdVia: via});
    }
  });

  it('mcp publishing by a requester is stored as pending', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, requester.id, ig.id, {status: 'publishing', created_via: 'mcp'});
    expect(post).toMatchObject({status: 'pending_approval', createdVia: 'mcp'});
  });

  it('editing an approved queued post returns it to pending and keeps reserving its slot', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const queued = await queuePost(workspace.id, publisher.id, ig.id);
    const slot = queued.scheduledAt!;
    const result = await updatePost(workspace.id, queued.id, {content: 'edited'}, requester.id);
    expect(result.action).toBe('pending_approval');
    expect(await fresh(queued.id)).toMatchObject({status: 'pending_approval', scheduleMode: 'queue', scheduledAt: slot, approvalRequestedBy: requester.id, content: 'edited'});
    const next = await queuePost(workspace.id, publisher.id, ig.id);
    expect(next.scheduledAt!.getTime()).toBeGreaterThan(slot.getTime());
  });

  it('editing a pending post keeps the original request time', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const request = await queuePost(workspace.id, requester.id, ig.id);
    vi.setSystemTime(new Date(NOW.getTime() + 600_000));
    await updatePost(workspace.id, request.id, {content: 'second thoughts'}, requester.id);
    const after = await fresh(request.id);
    expect(after.status).toBe('pending_approval');
    expect(after.approvalRequestedAt).toEqual(request.approvalRequestedAt);
    expect(after.approvalQueuePosition).toBe('next');
  });

  it('moving a pending post back to drafts clears the request', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const request = await queuePost(workspace.id, requester.id, ig.id);
    await updatePost(workspace.id, request.id, {status: 'draft'}, requester.id);
    expect(await fresh(request.id)).toMatchObject({status: 'draft', approvalRequestedAt: null, approvalRequestedBy: null, approvedBy: null, approvalQueuePosition: null});
  });

  it('a direct publisher saving a pending post approves it', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await queuePost(workspace.id, requester.id, ig.id);
    const result = await updatePost(workspace.id, request.id, {status: 'scheduled', queue: 'next'}, publisher.id);
    expect(result.action).toBe('scheduled');
    expect(await fresh(request.id)).toMatchObject({status: 'scheduled', approvedBy: publisher.id, approvalRequestedBy: requester.id, approvalQueuePosition: null});
  });

  it('the scheduler never publishes a pending post', async () => {
    const {workspace, ig} = await approvalScene();
    const pending = await rawPost(workspace.id, ig.id, {status: 'pending_approval', scheduleMode: 'custom', scheduledAt: new Date(NOW.getTime() - 3_600_000)});
    const claimed = await claimDueScheduledPosts({now: () => NOW, start: async id => void dispatched.push(id), enqueueRetry: async () => undefined});
    expect(claimed).toBe(0);
    expect((await fresh(pending.id)).status).toBe('pending_approval');
  });

  it('a pending post opens in the composer: the request is editable and keeps its stored fields', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const request = await queuePost(workspace.id, requester.id, ig.id);
    const result = await updatePost(workspace.id, request.id, {content: 'opened and saved'}, requester.id);
    expect(result.action).toBe('pending_approval');
    expect(result.post).toMatchObject({status: 'pending_approval', content: 'opened and saved'});
  });

  it('a requester publish now request with a time waits for approval without the time', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {status: 'publishing', scheduled_at: hours(5).toISOString()});
    expect(request).toMatchObject({status: 'pending_approval', scheduledAt: null});
  });

  it('an mcp edit of a pending post without a status keeps the request', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(30).toISOString()});
    await updatePost(workspace.id, request.id, {content: 'by mcp'}, requester.id);
    expect(await fresh(request.id)).toMatchObject({status: 'pending_approval', scheduledAt: request.scheduledAt, scheduleMode: 'custom', content: 'by mcp'});
  });

  it('a request records who asked and moving it to drafts clears it', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(30).toISOString()});
    expect(request.approvalRequestedBy).toBe(requester.id);
    await updatePost(workspace.id, request.id, {status: 'draft'}, publisher.id);
    expect((await fresh(request.id)).approvalRequestedBy).toBeNull();
  });

  it("a requester editing someone else's scheduled post becomes the one who asked, the author stays", async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: hours(30).toISOString()});
    await updatePost(workspace.id, post.id, {content: 'edit by requester'}, requester.id);
    expect(await fresh(post.id)).toMatchObject({status: 'pending_approval', userId: publisher.id, approvalRequestedBy: requester.id});
  });

  it('an approved request keeps who asked', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(30).toISOString()});
    await updatePost(workspace.id, request.id, {status: 'scheduled', scheduled_at: hours(30).toISOString()}, publisher.id);
    expect(await fresh(request.id)).toMatchObject({status: 'scheduled', approvalRequestedBy: requester.id, approvedBy: publisher.id});
  });

  it('returning an approved post to approval queues a post.unscheduled event', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: hours(30).toISOString()});
    const events: string[] = [];
    PostEvents.subscribe(event => void events.push(event.type));
    await updatePost(workspace.id, post.id, {content: 'again'}, requester.id);
    expect(events).toEqual(['post.unscheduled']);
  });

  it('a requester publishing or queueing a draft from its card waits for approval', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const draft = await schedulePost(workspace.id, requester.id, ig.id, {status: 'draft'});
    const queued = await updatePost(workspace.id, draft.id, {status: 'scheduled', queue: 'top'}, requester.id);
    expect(queued.post).toMatchObject({status: 'pending_approval', scheduleMode: 'queue', scheduledAt: null, approvalQueuePosition: 'top'});
    const other = await schedulePost(workspace.id, requester.id, ig.id, {status: 'draft'});
    expect((await updatePost(workspace.id, other.id, {status: 'publishing'}, requester.id)).post.status).toBe('pending_approval');
    expect(dispatched).toEqual([]);
  });

  it('a requester creating posts for several channels waits for approval on each', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const {item} = await upload(workspace.id);
    const posts = await createPosts(workspace.id, requester.id, {status: 'scheduled', queue: 'next', content: 'x', media: [item], created_via: 'mcp', destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}]});
    expect(posts.map(post => post.status)).toEqual(['pending_approval']);
  });

  it('a requester editing an approved post through mcp returns it to approval', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: hours(30).toISOString(), created_via: 'mcp'});
    const result = await updatePost(workspace.id, post.id, {status: 'scheduled', content: 'tweak'}, requester.id);
    expect(result.action).toBe('pending_approval');
  });

  it('a requester editing a custom-time post returns it to approval at the same time', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const at = hours(30);
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: at.toISOString()});
    await updatePost(workspace.id, post.id, {content: 'edit'}, requester.id);
    expect(await fresh(post.id)).toMatchObject({status: 'pending_approval', scheduleMode: 'custom', scheduledAt: at});
  });

  it('approving a custom-time request to publish now drops the requested time', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const request = await schedulePost(workspace.id, requester.id, ig.id, {scheduled_at: hours(30).toISOString()});
    const result = await updatePost(workspace.id, request.id, {status: 'publishing'}, publisher.id);
    expect(result.action).toBe('publishing');
    expect((await fresh(request.id)).scheduledAt?.toISOString()).toBe(NOW.toISOString());
    expect(dispatched).toEqual([request.id]);
  });

  it('the first save of a member whose switch is off is not gated, and turning it on gates the next one', async () => {
    const {workspace, ig} = await approvalScene();
    const flexible = await member(workspace.id, false);
    expect((await schedulePost(workspace.id, flexible.id, ig.id, {scheduled_at: hours(40).toISOString()})).status).toBe('scheduled');
    await prisma.membership.update({where: {userId_workspaceId: {userId: flexible.id, workspaceId: workspace.id}}, data: {requiresApproval: true}});
    expect((await schedulePost(workspace.id, flexible.id, ig.id, {scheduled_at: hours(41).toISOString()})).status).toBe('pending_approval');
  });
});
