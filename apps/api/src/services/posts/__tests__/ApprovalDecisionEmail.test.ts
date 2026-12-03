import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {approvalScene, mailbox, member, refused} from './approvalSupport';
import {account, freeze, NOW, prisma, resetStorage, schedulePost, unfreeze, upload} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {createPosts} = await import('../CreatePosts.js');
const {updatePost} = await import('../UpdatePost.js');
const {approvePost, rejectPost} = await import('../Approvals.js');
const {notifyApprovalDecision} = await import('../ApprovalNotifications.js');
const {deletePost} = await import('../DeletePost.js');
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const emailOf = async (id: string) => (await prisma.user.findUniqueOrThrow({where: {id}})).email;

let sent: Array<{to: string; subject: string}>;
beforeEach(() => {
  resetStorage();
  freeze();
  sent = mailbox();
});
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/Posts/ApprovalDecisionEmailTest.php.
describe('approval decision e-mail', () => {
  it('approving every card of a request sends one email per post', async () => {
    const {workspace, requester, owner, ig} = await approvalScene();
    const second = await account(workspace.id, {username: 'filial', platformUserId: 'ig-second'});
    const {item} = await upload(workspace.id);
    const posts = await createPosts(workspace.id, requester.id, {status: 'scheduled', scheduled_at: hours(30).toISOString(), content: 'x', media: [item], destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}, {social_account_id: second.id, content_type: 'instagram_feed'}]});
    sent.length = 0;
    for (const post of posts) await approvePost(workspace.id, post.id, owner.id);
    expect(sent).toHaveLength(2);
    expect(sent.every(mail => mail.subject.endsWith('approved your post'))).toBe(true);
    expect(new Set(sent.map(mail => mail.to))).toEqual(new Set([await emailOf(requester.id)]));
  });

  it('rejecting sends the rejected email to the author', async () => {
    const {workspace, requester, owner, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    sent.length = 0;
    await rejectPost(workspace.id, post.id, owner.id);
    expect(sent).toEqual([{to: await emailOf(requester.id), subject: `${await emailOf(owner.id)} did not approve your post`}]);
  });

  it('deciding your own post sends no decision email', async () => {
    const {workspace, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {status: 'draft'});
    await prisma.post.update({where: {id: post.id}, data: {status: 'pending_approval', scheduleMode: 'custom', scheduledAt: hours(30), approvalRequestedBy: publisher.id, approvalRequestedAt: NOW}});
    sent.length = 0;
    await approvePost(workspace.id, post.id, publisher.id);
    expect(sent).toEqual([]);
  });

  it('a decision email whose post was deleted is not sent', async () => {
    const {workspace, requester, owner, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    sent.length = 0;
    await deletePost(workspace.id, post.id);
    await notifyApprovalDecision(post.id, 'approved', owner.id, requester.id);
    expect(sent).toEqual([]);
  });

  it('approving a post someone else edited emails the member who asked, not the author', async () => {
    const {workspace, requester, publisher, owner, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: hours(30).toISOString()});
    await updatePost(workspace.id, post.id, {content: 'edit'}, requester.id);
    sent.length = 0;
    await approvePost(workspace.id, post.id, owner.id);
    expect(sent.map(mail => mail.to)).toEqual([await emailOf(requester.id)]);
  });

  it('rejecting a post someone else edited emails the member who asked, not the author', async () => {
    const {workspace, requester, publisher, owner, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: hours(30).toISOString()});
    await updatePost(workspace.id, post.id, {content: 'edit'}, requester.id);
    sent.length = 0;
    await rejectPost(workspace.id, post.id, owner.id);
    expect(sent.map(mail => mail.to)).toEqual([await emailOf(requester.id)]);
  });

  it('rejecting a post another approver already approved fails and sends no email', async () => {
    const {workspace, requester, owner, ig} = await approvalScene();
    const admin = await member(workspace.id, false, 'ADMIN');
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    await approvePost(workspace.id, post.id, owner.id);
    sent.length = 0;
    const error = await refused(rejectPost(workspace.id, post.id, admin.id));
    expect(error).toMatchObject({code: 422});
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).status).toBe('scheduled');
    expect(sent).toEqual([]);
  });

  it('saving a post in the composer after it was rejected finds a draft and sends no approval', async () => {
    const {workspace, requester, owner, ig} = await approvalScene();
    const admin = await member(workspace.id, false, 'ADMIN');
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    await rejectPost(workspace.id, post.id, owner.id);
    sent.length = 0;
    const error = await refused(approvePost(workspace.id, post.id, admin.id));
    expect(error).toMatchObject({code: 422});
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).status).toBe('draft');
    expect(sent).toEqual([]);
  });
});
