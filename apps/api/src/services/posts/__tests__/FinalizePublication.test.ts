import {randomUUID} from 'node:crypto';

import {PostPublishedEmail, PostPublishFailedEmail} from '@plunk/email';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {notifyPostSettled, setPlatformMailer} from '../../publishing/PostNotifications.js';
import {finalizePublication, setSettledNotifier} from '../../publishing/PublicationState.js';

const prisma = getPrismaClient();
type Sent = {to: string; subject: string; element: {type: unknown; props: Record<string, unknown>}};
let sent: Sent[];
let workspaceId: string;
let ownerId: string;
let accountId: string;

async function member(role: 'OWNER' | 'ADMIN' | 'MEMBER', preference?: Record<string, boolean>) {
  const {user} = await factories.createUserWithWorkspace();
  await prisma.membership.deleteMany({where: {userId: user.id}});
  await prisma.membership.create({data: {userId: user.id, workspaceId, role}});
  if (preference) await prisma.notificationPreference.create({data: {userId: user.id, ...preference}});
  return user;
}

async function post(data: Record<string, unknown> = {}) {
  return prisma.post.create({
    data: {
      workspaceId, userId: ownerId, socialAccountId: accountId, platform: 'INSTAGRAM', contentType: 'instagram_feed', content: 'Hello <b>world</b>',
      status: 'publishing', publishStatus: 'published', platformPostId: 'ig-1', platformUrl: 'https://www.instagram.com/p/ABC/', media: [], meta: {}, ...data,
    } as never,
  });
}
const reload = (id: string) => prisma.post.findUniqueOrThrow({where: {id}});

beforeEach(async () => {
  sent = [];
  setPlatformMailer(async (to, subject, element) => void sent.push({to, subject, element: element as unknown as Sent['element']}));
  setSettledNotifier(notifyPostSettled);
  const {workspace} = await factories.createUserWithWorkspace();
  workspaceId = workspace.id;
  await prisma.membership.deleteMany({where: {workspaceId}});
  ownerId = (await member('OWNER')).id;
  accountId = (await prisma.socialAccount.create({data: {workspaceId, platform: 'INSTAGRAM', platformUserId: `ig-${randomUUID()}`, accessToken: 'enc', displayName: 'InboxPlacement.io', username: 'inbox'}})).id;
});

// Ported from TryPost: tests/Feature/Actions/Post/FinalizePostPublicationTest.php.
describe('finalizing a publication', () => {
  it('a post the network deleted before it was finalized still counts as published', async () => {
    const deleted = await post({publishStatus: 'deleted', status: 'scheduled'});
    await finalizePublication(deleted.id);
    expect((await reload(deleted.id)).status).toBe('published');
    expect(sent.map(mail => mail.element.type)).toEqual([PostPublishedEmail]);
  });

  it('a published post e-mails the owner the published message with its channel and link', async () => {
    const published = await post({status: 'scheduled'});
    await finalizePublication(published.id);
    expect((await reload(published.id)).status).toBe('published');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({subject: expect.stringMatching(/^Your post was published in /)});
    expect(sent[0]!.element.type).toBe(PostPublishedEmail);
    expect(sent[0]!.element.props).toMatchObject({channelName: 'InboxPlacement.io', networkLabel: 'Instagram', publishedUrl: 'https://www.instagram.com/p/ABC/', preview: {text: 'Hello world'}});
  });

  it('every member of the workspace gets the e-mail, the owner included', async () => {
    const admin = await member('ADMIN');
    const plain = await member('MEMBER');
    const owner = await prisma.user.findUniqueOrThrow({where: {id: ownerId}});
    await finalizePublication((await post({status: 'scheduled', userId: plain.id})).id);
    expect(sent.map(mail => mail.to).sort()).toEqual([owner.email, admin.email, plain.email].sort());
  });

  it('a failed post e-mails the failed message with the reason and a link to the post', async () => {
    const failed = await post({status: 'scheduled', publishStatus: 'failed', errorMessage: 'Failed to publish', platformPostId: null, platformUrl: null});
    await finalizePublication(failed.id);
    expect((await reload(failed.id)).status).toBe('failed');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toMatch(/^Your post failed to publish in /);
    expect(sent[0]!.element.type).toBe(PostPublishFailedEmail);
    expect(sent[0]!.element.props).toMatchObject({error: 'Failed to publish', channelName: 'InboxPlacement.io', url: expect.stringContaining(`post=${failed.id}`)});
  });

  it('a publishing post without a destination is failed and the failed message goes out', async () => {
    const orphan = await post({socialAccountId: null, platform: null, contentType: null, publishStatus: 'pending', platformPostId: null, platformUrl: null});
    await finalizePublication(orphan.id);
    expect((await reload(orphan.id)).status).toBe('failed');
    expect(sent.map(mail => mail.element.type)).toEqual([PostPublishFailedEmail]);
  });

  it('a draft without a destination is left alone', async () => {
    const draft = await post({socialAccountId: null, status: 'draft', publishStatus: 'pending', platformPostId: null, platformUrl: null});
    await finalizePublication(draft.id);
    expect((await reload(draft.id)).status).toBe('draft');
    expect(sent).toEqual([]);
  });

  it('a second settle does not notify again', async () => {
    const once = await post();
    await finalizePublication(once.id);
    await finalizePublication(once.id);
    expect((await reload(once.id)).status).toBe('published');
    expect(sent).toHaveLength(1);
  });

  it.each(['published', 'failed'] as const)('an already settled %s post is left alone', async status => {
    const settled = await post({status, publishedAt: status === 'failed' ? null : new Date()});
    await finalizePublication(settled.id);
    expect((await reload(settled.id)).status).toBe(status);
    expect(sent).toEqual([]);
  });

  it('a post still in review whose channel is gone is left to the review ceiling', async () => {
    const review = await post({socialAccountId: null, publishStatus: 'pending_review', platformPostId: 'accounts/1/localPosts/9'});
    await finalizePublication(review.id);
    expect(await reload(review.id)).toMatchObject({status: 'publishing', publishStatus: 'pending_review', platformPostId: 'accounts/1/localPosts/9'});
    expect(sent).toEqual([]);
  });

  it('a post still settles when its notification fails', async () => {
    setSettledNotifier(() => {
      throw new Error('mail is down');
    });
    const settled = await post();
    await expect(finalizePublication(settled.id)).resolves.toMatchObject({successful: true});
    expect((await reload(settled.id)).status).toBe('published');
  });
});

// Ported from TryPost: tests/Feature/Settings/NotificationPreferenceTest.php (send notification respects email preferences).
describe('who is e-mailed', () => {
  it('a member who turned the published e-mail off is skipped, the others still get it', async () => {
    const quiet = await member('MEMBER', {postPublished: false});
    const loud = await member('ADMIN');
    await finalizePublication((await post()).id);
    const to = sent.map(mail => mail.to);
    expect(to).not.toContain(quiet.email);
    expect(to).toContain(loud.email);
  });

  it('the failed e-mail follows its own switch', async () => {
    const onlyPublished = await member('MEMBER', {postFailed: false});
    await finalizePublication((await post({status: 'scheduled', publishStatus: 'failed', errorMessage: 'No'})).id);
    expect(sent.map(mail => mail.to)).not.toContain(onlyPublished.email);
    expect(sent).toHaveLength(1);
  });

  it('a mailer that fails for one member does not stop the others', async () => {
    const other = await member('MEMBER');
    const mailer = vi.fn(async (to: string) => {
      if (to !== other.email) throw new Error('smtp down');
    });
    setPlatformMailer(mailer as never);
    await finalizePublication((await post()).id);
    expect(mailer).toHaveBeenCalledTimes(2);
  });
});
