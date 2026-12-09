import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {approvalScene, mailbox} from './approvalSupport';
import {account, freeze, NOW, prisma, queuePost, resetStorage, schedulePost, unfreeze, upload} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {createPosts} = await import('../CreatePosts.js');
const {updatePost} = await import('../UpdatePost.js');
const {notifyApprovalRequested} = await import('../ApprovalNotifications.js');
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);

let sent: Array<{to: string; subject: string}>;
beforeEach(() => {
  resetStorage();
  freeze();
  sent = mailbox();
});
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/Posts/ApprovalRequestEmailTest.php.
describe('approval request e-mail', () => {
  it('a multi-channel request sends every approver one email per post', async () => {
    const {workspace, owner, requester, publisher, ig} = await approvalScene();
    const second = await account(workspace.id, {username: 'filial', platformUserId: 'ig-second'});
    const {item} = await upload(workspace.id);
    const posts = await createPosts(workspace.id, requester.id, {
      status: 'scheduled',
      scheduled_at: hours(30).toISOString(),
      content: 'x',
      media: [item],
      destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}, {social_account_id: second.id, content_type: 'instagram_feed'}],
    });
    expect(posts).toHaveLength(2);
    const [ownerRow, publisherRow] = await Promise.all([prisma.user.findUniqueOrThrow({where: {id: owner.id}}), prisma.user.findUniqueOrThrow({where: {id: publisher.id}})]);
    expect(sent.map(mail => mail.to).sort()).toEqual([ownerRow.email, ownerRow.email, publisherRow.email, publisherRow.email].sort());
    const requesterRow = await prisma.user.findUniqueOrThrow({where: {id: requester.id}});
    expect(sent.every(mail => mail.to !== requesterRow.email)).toBe(true);
    expect(sent[0]!.subject).toBe(`${requesterRow.email} asked you to approve a post`);
  });

  it('a draft or a direct publisher sends no approval email', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    await schedulePost(workspace.id, requester.id, ig.id, {status: 'draft'});
    await queuePost(workspace.id, publisher.id, ig.id);
    expect(sent).toEqual([]);
  });

  it('editing a scheduled post into pending emails approvers once', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: hours(30).toISOString()});
    await updatePost(workspace.id, post.id, {content: 'edit'}, requester.id);
    const afterFirst = sent.length;
    expect(afterFirst).toBe(2);
    await updatePost(workspace.id, post.id, {content: 'edit again'}, requester.id);
    expect(sent.length).toBe(afterFirst);
  });

  it('the collaboration preference silences the email', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    await prisma.notificationPreference.create({data: {userId: publisher.id, collaboration: false}});
    await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const publisherRow = await prisma.user.findUniqueOrThrow({where: {id: publisher.id}});
    expect(sent.map(mail => mail.to)).not.toContain(publisherRow.email);
    expect(sent).toHaveLength(1);
  });

  it('the request email is not sent once its post is no longer pending', async () => {
    const {workspace, requester, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    sent.length = 0;
    await updatePost(workspace.id, post.id, {status: 'draft'}, requester.id);
    await notifyApprovalRequested([post.id], requester.id);
    expect(sent).toEqual([]);
  });
});
