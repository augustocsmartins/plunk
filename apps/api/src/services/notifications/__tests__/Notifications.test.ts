/** The notifications of members (TryPost `SendNotificationTest`, `AccountDisconnectedTest`, `NotificationPreferenceTest`; the inbox is decision D6). */
import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {InAppNotifications} from '../../../controllers/InAppNotifications.js';
import {HttpException} from '../../../exceptions/index.js';
import {registerNotificationHandlers, resetNotificationHandlers} from '../../../jobs/notification-processor.js';
import {clearStage6Handlers, processStage6Job} from '../../../jobs/stage6-processors.js';
import {jwt} from '../../../middleware/auth.js';
import {notificationsQueue} from '../../Stage6Queues.js';
import {markAccountTokenExpired} from '../../publishing/PublishCredentials.js';
import {notifyPostSettled, setPlatformMailer} from '../../publishing/PostNotifications.js';
import {type NotificationRequest, notify, notifyAccountDisconnected, pruneInAppNotifications, sendNotification, setNotificationEnqueuer} from '../Notifications.js';

const prisma = getPrismaClient();

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new InAppNotifications()]);
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error instanceof HttpException ? error.code : 500).json({success: false, message: (error as Error).message});
    });
  }
}
const app = new TestServer().app;
const as = (userId: string) => ({Cookie: `next_token=${jwt.sign(userId)}`});

let queued: NotificationRequest[];
let mails: Array<{to: string; subject: string}>;
beforeEach(() => {
  queued = [];
  mails = [];
  setNotificationEnqueuer(async request => void queued.push(request));
  setPlatformMailer(async (to, subject) => void mails.push({to, subject}));
  clearStage6Handlers();
  resetNotificationHandlers();
});
afterEach(() => setNotificationEnqueuer(null));

async function scene() {
  const {user, workspace} = await factories.createUserWithWorkspace();
  await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'OWNER'}});
  const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: 'u1', username: 'loja', displayName: 'Loja'}});
  const post = await prisma.post.create({data: {workspaceId: workspace.id, userId: user.id, socialAccountId: account.id, platform: 'INSTAGRAM', content: 'Oi', status: 'published', platformUrl: 'https://instagram.com/p/x'}});
  return {user, workspace, account, post};
}
const job = (request: NotificationRequest) => ({kind: 'send' as const, ...request});
const inbox = (userId: string) => prisma.inAppNotification.findMany({where: {userId}, orderBy: {createdAt: 'asc'}});

describe('the job', () => {
  it('retries 3 times, 10 seconds apart', () => {
    expect(notificationsQueue.opts.defaultJobOptions).toMatchObject({attempts: 3, backoff: {type: 'fixed', delay: 10_000}});
  });

  it('writes the published and failed notices with their texts and links', async () => {
    const s = await scene();
    expect(await sendNotification(job({type: 'post_published', userId: s.user.id, subjectId: s.post.id}))).toBe('delivered');
    await prisma.post.update({where: {id: s.post.id}, data: {status: 'failed', errorMessage: 'Token expired'}});
    expect(await sendNotification(job({type: 'post_failed', userId: s.user.id, subjectId: s.post.id}))).toBe('delivered');
    const [published, failed] = await inbox(s.user.id);
    expect(published).toMatchObject({type: 'post_published', workspaceId: s.workspace.id, readAt: null});
    expect(published!.data).toMatchObject({title: 'Your post was published', body: `Your post in the ${s.workspace.name} workspace has been published successfully.`, url: 'https://instagram.com/p/x', postId: s.post.id});
    expect(failed!.data).toMatchObject({title: 'Your post failed to publish', body: 'Token expired'});
    expect((failed!.data as {url: string}).url).toContain(`/publish/sent?channel=${s.account.id}&post=${s.post.id}`);
  });

  it('honors the switches: a notification turned off is not delivered; the account switch also covers posts at risk', async () => {
    const s = await scene();
    await prisma.notificationPreference.create({data: {userId: s.user.id, postPublished: false, accountDisconnected: false}});
    expect(await sendNotification(job({type: 'post_published', userId: s.user.id, subjectId: s.post.id}))).toBe('switched_off');
    expect(await sendNotification(job({type: 'post_at_risk', userId: s.user.id, subjectId: s.workspace.id, data: {count: 2}}))).toBe('switched_off');
    expect(await sendNotification(job({type: 'post_failed', userId: s.user.id, subjectId: s.post.id}))).toBe('delivered');
    expect(await inbox(s.user.id)).toHaveLength(1);
  });

  it('drops a job whose user or subject is gone', async () => {
    const s = await scene();
    const gone = '00000000-0000-0000-0000-000000000000';
    expect(await sendNotification(job({type: 'post_published', userId: gone, subjectId: s.post.id}))).toBe('dropped');
    expect(await sendNotification(job({type: 'post_published', userId: s.user.id, subjectId: gone}))).toBe('dropped');
    expect(await sendNotification(job({type: 'post_note_added', userId: s.user.id, subjectId: gone}))).toBe('dropped');
    expect(await sendNotification(job({type: 'account_disconnected', userId: s.user.id, subjectId: gone}))).toBe('dropped');
    expect(await sendNotification(job({type: 'unknown_kind', userId: s.user.id, subjectId: s.post.id}))).toBe('switched_off');
    expect(await inbox(s.user.id)).toHaveLength(0);
  });

  it('delivers an approval request only while the post is pending, and a decision while it exists', async () => {
    const s = await scene();
    const requester = await factories.createUser();
    const pending = await prisma.post.create({data: {workspaceId: s.workspace.id, userId: requester.id, content: 'x', status: 'pending_approval'}});
    const request = (kind: string, subjectId: string) => job({type: 'collaboration', userId: s.user.id, subjectId, data: {kind, actorId: requester.id}});
    expect(await sendNotification(request('post_approval_requested', pending.id))).toBe('delivered');
    expect((await inbox(s.user.id))[0]!.data).toMatchObject({title: `${requester.email} asked you to approve a post`});
    expect((await inbox(s.user.id))[0]!.data).toMatchObject({url: expect.stringContaining('/publish/approvals?')});
    await prisma.post.update({where: {id: pending.id}, data: {status: 'scheduled'}});
    expect(await sendNotification(request('post_approval_requested', pending.id))).toBe('dropped');
    expect(await sendNotification(request('post_approved', pending.id))).toBe('delivered');
    expect(await sendNotification(request('post_rejected', pending.id))).toBe('delivered');
    await prisma.post.delete({where: {id: pending.id}});
    expect(await sendNotification(request('post_rejected', pending.id))).toBe('dropped');
  });

  it('writes the note and mention notices with the author', async () => {
    const s = await scene();
    const note = await prisma.postNote.create({data: {postId: s.post.id, userId: s.user.id, body: 'hello'}});
    await sendNotification(job({type: 'post_note_added', userId: s.user.id, subjectId: note.id, data: {kind: 'post_note_added'}}));
    await sendNotification(job({type: 'post_note_added', userId: s.user.id, subjectId: note.id, data: {kind: 'post_note_mentioned'}}));
    const [added, mentioned] = await inbox(s.user.id);
    expect(added!.data).toMatchObject({title: `${s.user.email} added a note to a post`});
    expect(mentioned!.data).toMatchObject({title: `${s.user.email} mentioned you in a note`});
    expect((added!.data as {url: string}).url).toContain(`note=${note.id}`);
  });

  it('counts the posts at risk, singular and plural', async () => {
    const s = await scene();
    await sendNotification(job({type: 'post_at_risk', userId: s.user.id, subjectId: s.workspace.id, data: {count: 1}}));
    await sendNotification(job({type: 'post_at_risk', userId: s.user.id, subjectId: s.workspace.id, data: {count: 3}}));
    const [one, many] = await inbox(s.user.id);
    expect((one!.data as {title: string}).title).toBe(`1 post is at risk in ${s.workspace.name}`);
    expect((many!.data as {title: string}).title).toBe(`3 posts are at risk in ${s.workspace.name}`);
  });

  it('e-mails the disconnected channel to the member and shows it in the inbox', async () => {
    const s = await scene();
    expect(await sendNotification(job({type: 'account_disconnected', userId: s.user.id, subjectId: s.account.id}))).toBe('delivered');
    expect(mails).toEqual([{to: s.user.email, subject: `Your Instagram account in ${s.workspace.name} needs to be reconnected`}]);
    expect((await inbox(s.user.id))[0]!.data).toMatchObject({body: 'Loja', socialAccountId: s.account.id});
  });

  it('answers through the queue handlers and sweeps entries older than 90 days', async () => {
    registerNotificationHandlers();
    const s = await scene();
    await processStage6Job('notifications', {data: job({type: 'post_published', userId: s.user.id, subjectId: s.post.id})} as never);
    expect(await inbox(s.user.id)).toHaveLength(1);
    await prisma.inAppNotification.create({data: {userId: s.user.id, type: 'post_failed', data: {title: 'old'}, createdAt: new Date(Date.now() - 91 * 86_400_000)}});
    await processStage6Job('notifications', {data: {kind: 'retention-sweep'}} as never);
    expect(await inbox(s.user.id)).toHaveLength(1);
    expect(await pruneInAppNotifications()).toBe(0);
  });
});

describe('where notifications start', () => {
  it('a settled post queues one notice per member who wants it, before the e-mail', async () => {
    const s = await scene();
    const other = await factories.createUser();
    await prisma.membership.create({data: {userId: other.id, workspaceId: s.workspace.id, role: 'MEMBER'}});
    await prisma.notificationPreference.create({data: {userId: other.id, postPublished: false}});
    await notifyPostSettled({id: s.post.id, workspaceId: s.workspace.id, successful: true} as never);
    expect(queued).toEqual([{type: 'post_published', userId: s.user.id, subjectId: s.post.id}]);
  });

  it('a channel that stops working notifies the owner once, not the other members', async () => {
    const s = await scene();
    const admin = await factories.createUser();
    await prisma.membership.create({data: {userId: admin.id, workspaceId: s.workspace.id, role: 'ADMIN'}});
    expect(await markAccountTokenExpired(s.account.id, 'Token expired')).toBe(true);
    expect(await markAccountTokenExpired(s.account.id, 'Token expired')).toBe(false);
    expect(queued).toEqual([{type: 'account_disconnected', userId: s.user.id, subjectId: s.account.id}]);
    queued.length = 0;
    await notifyAccountDisconnected('00000000-0000-0000-0000-000000000000');
    expect(queued).toEqual([]);
  });

  it('a failure to queue never reaches the caller', async () => {
    setNotificationEnqueuer(async () => {
      throw new Error('redis is down');
    });
    await expect(notify({type: 'post_published', userId: 'u', subjectId: 's'})).resolves.toBeUndefined();
  });
});

describe('the inbox API', () => {
  it('lists newest first by cursor, counts unread, marks one or all as read, and keeps members apart', async () => {
    const s = await scene();
    const other = await scene();
    for (let i = 0; i < 3; i++) await prisma.inAppNotification.create({data: {userId: s.user.id, workspaceId: s.workspace.id, type: 'post_published', data: {title: `n${i}`}, createdAt: new Date(Date.now() - (3 - i) * 1000)}});
    await prisma.inAppNotification.create({data: {userId: other.user.id, type: 'post_published', data: {title: 'theirs'}}});
    const page = await request(app).get('/users/@me/notifications?limit=2').set(as(s.user.id));
    expect(page.body.data.map((n: {title: string}) => n.title)).toEqual(['n2', 'n1']);
    const next = await request(app).get(`/users/@me/notifications?limit=2&cursor=${page.body.nextCursor}`).set(as(s.user.id));
    expect(next.body.data.map((n: {title: string}) => n.title)).toEqual(['n0']);
    expect(next.body.nextCursor).toBeNull();
    expect((await request(app).get('/users/@me/notifications/unread-count').set(as(s.user.id))).body.data.count).toBe(3);
    expect((await request(app).post(`/users/@me/notifications/${page.body.data[0].id}/read`).set(as(s.user.id))).status).toBe(200);
    expect((await request(app).post(`/users/@me/notifications/${page.body.data[0].id}/read`).set(as(s.user.id))).status).toBe(200);
    expect((await request(app).get('/users/@me/notifications?unread=1').set(as(s.user.id))).body.data).toHaveLength(2);
    expect((await request(app).post(`/users/@me/notifications/${page.body.data[1].id}/read`).set(as(other.user.id))).status).toBe(404);
    expect((await request(app).post('/users/@me/notifications/read-all').set(as(s.user.id))).body.data.updated).toBe(2);
    expect((await request(app).get('/users/@me/notifications/unread-count').set(as(s.user.id))).body.data.count).toBe(0);
    expect((await request(app).get('/users/@me/notifications/unread-count')).status).toBe(401);
  });
});
