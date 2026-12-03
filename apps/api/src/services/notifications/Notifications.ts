/**
 * Notifications to members (TryPost `SendNotification`, decision D6 of the plan: e-mail plus an in-app inbox). The places that
 * already e-mail a member (a settled post, an approval, a note, posts at risk, a disconnected channel) also queue one job here;
 * the job (3 tries, 10 seconds apart) writes the member's inbox entry and, for a disconnected channel, sends the e-mail that did
 * not exist yet. The member's switches decide both: a notification turned off is neither e-mailed nor shown. A job whose user or
 * subject is gone is dropped; an approval request is not delivered once its post was decided.
 */
import {AccountDisconnectedEmail, postMailText} from '@plunk/email';
import type {SendNotificationJobData as NotificationJobData} from '@plunk/types';
import React from 'react';
import signale from 'signale';

import {DASHBOARD_URI} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {type NotificationType, wantsEmailFor} from '../NotificationPreferences.js';
import {accountDisplayName, networkLabelOf} from '../posts/PostPublication.js';
import {mailPlatformUser, postUrl} from '../publishing/PostNotifications.js';
import {notificationsQueue} from '../Stage6Queues.js';

export const IN_APP_RETENTION_DAYS = 90;

export type NotificationRequest = Omit<NotificationJobData, 'kind'>;
type Enqueuer = (request: NotificationRequest) => Promise<void>;

const defaultEnqueuer: Enqueuer = async request => {
  await notificationsQueue.add('send', {kind: 'send', ...request}, {});
};
let enqueuer: Enqueuer = defaultEnqueuer;

/** Replaces the way a notification is queued (tests). */
export const setNotificationEnqueuer = (next: Enqueuer | null): void => {
  enqueuer = next ?? defaultEnqueuer;
};

/** Queues a notification. A failure to queue is logged and never reaches the code that caused the event. */
export async function notify(request: NotificationRequest): Promise<void> {
  try {
    await enqueuer(request);
  } catch (error) {
    signale.error('[NOTIFICATIONS] Could not queue a notification', error instanceof Error ? error.name : error);
  }
}

export interface InAppContent {
  title: string;
  body: string | null;
  url: string | null;
  workspaceId: string;
  postId?: string;
  socialAccountId?: string;
}

export type SendOutcome = 'delivered' | 'dropped' | 'switched_off';

const text = (key: string, replacements: Record<string, string | number> = {}, count?: number) => postMailText('en', key, replacements, count);
const postLink = (post: {id: string; socialAccountId: string | null}, tab: string, extra: Record<string, string> = {}): string => {
  const search = new URLSearchParams();
  if (post.socialAccountId) search.set('channel', post.socialAccountId);
  search.set('post', post.id);
  for (const [key, value] of Object.entries(extra)) search.set(key, value);
  return `${DASHBOARD_URI}/publish/${tab}?${search.toString()}`;
};

async function contentFor(job: NotificationJobData): Promise<InAppContent | null> {
  const {type, subjectId, data} = job;
  if (type === 'post_published' || type === 'post_failed') {
    const post = await prisma.post.findUnique({where: {id: subjectId}, include: {workspace: {select: {name: true}}}});
    if (!post) return null;
    return type === 'post_published'
      ? {title: text('post_published.title'), body: text('post_published.body', {workspace: post.workspace.name}), url: post.platformUrl ?? postUrl(post), workspaceId: post.workspaceId, postId: post.id, socialAccountId: post.socialAccountId ?? undefined}
      : {title: text('post_publish_failed.title'), body: post.errorMessage ?? text('post_publish_failed.body', {workspace: post.workspace.name}), url: postUrl(post), workspaceId: post.workspaceId, postId: post.id, socialAccountId: post.socialAccountId ?? undefined};
  }
  if (type === 'account_disconnected') {
    const account = await prisma.socialAccount.findUnique({where: {id: subjectId}, include: {workspace: {select: {name: true}}}});
    if (!account) return null;
    return {title: text('account_disconnected.subject', {platform: networkLabelOf(account.platform), workspace: account.workspace.name}), body: accountDisplayName(account, account.platform), url: `${DASHBOARD_URI}/settings?tab=social`, workspaceId: account.workspaceId, socialAccountId: account.id};
  }
  if (type === 'post_at_risk') {
    const workspace = await prisma.workspace.findUnique({where: {id: subjectId}, select: {id: true, name: true}});
    if (!workspace) return null;
    const count = Number(data?.count ?? 1);
    return {title: text('post_at_risk.subject', {count, workspace: workspace.name}, count), body: text('post_at_risk.reconnect_cta'), url: `${DASHBOARD_URI}/settings?tab=social`, workspaceId: workspace.id};
  }
  if (type === 'post_note_added') {
    const note = await prisma.postNote.findUnique({where: {id: subjectId}, include: {post: true, user: {select: {email: true}}}});
    if (!note) return null;
    const mentioned = data?.kind === 'post_note_mentioned';
    const author = note.user?.email ?? '';
    return {title: text(mentioned ? 'post_note_mentioned.subject' : 'post_note_added.subject', {author}), body: null, url: postLink(note.post, note.post.status === 'pending_approval' ? 'approvals' : 'sent', {note: note.id}), workspaceId: note.post.workspaceId, postId: note.postId, socialAccountId: note.post.socialAccountId ?? undefined};
  }
  if (type === 'collaboration') {
    const post = await prisma.post.findUnique({where: {id: subjectId}});
    if (!post) return null;
    const kind = String(data?.kind ?? 'post_approval_requested');
    // A request is not announced once the post was approved, rejected or deleted.
    if (kind === 'post_approval_requested' && post.status !== 'pending_approval') return null;
    const actor = data?.actorId ? await prisma.user.findUnique({where: {id: String(data.actorId)}, select: {email: true}}) : null;
    const name = actor?.email ?? '';
    return {title: text(`${kind}.subject`, {name}), body: null, url: postLink(post, kind === 'post_approval_requested' ? 'approvals' : kind === 'post_approved' ? 'queue' : 'drafts'), workspaceId: post.workspaceId, postId: post.id, socialAccountId: post.socialAccountId ?? undefined};
  }
  return null;
}

/** The job: the member's switch decides, the subject must still exist. */
export async function sendNotification(job: NotificationJobData): Promise<SendOutcome> {
  const user = await prisma.user.findUnique({where: {id: job.userId}, select: {id: true, email: true, notificationPreference: true}});
  if (!user) return 'dropped';
  if (!wantsEmailFor(user.notificationPreference, job.type as NotificationType)) return 'switched_off';
  const content = await contentFor(job);
  if (!content) return 'dropped';
  await prisma.inAppNotification.create({data: {userId: user.id, workspaceId: content.workspaceId, type: job.type, data: content as unknown as object}});
  if (job.type === 'account_disconnected') await emailDisconnected(user.email, job.subjectId);
  return 'delivered';
}

async function emailDisconnected(to: string, accountId: string): Promise<void> {
  const account = await prisma.socialAccount.findUnique({where: {id: accountId}, include: {workspace: {select: {name: true}}}});
  if (!account) return;
  const platform = networkLabelOf(account.platform);
  await mailPlatformUser(
    to,
    text('account_disconnected.subject', {platform, workspace: account.workspace.name}),
    React.createElement(AccountDisconnectedEmail, {workspaceName: account.workspace.name, workspaceId: account.workspaceId, channelName: accountDisplayName(account, account.platform), networkLabel: platform, url: `${DASHBOARD_URI}/settings?tab=social`}),
  );
}

/** Notifies the owners of a workspace that a channel needs to be reconnected (TryPost `markAsTokenExpired`: the owner only). */
export async function notifyAccountDisconnected(accountId: string): Promise<void> {
  const account = await prisma.socialAccount.findUnique({where: {id: accountId}, select: {workspaceId: true}});
  if (!account) return;
  const owners = await prisma.membership.findMany({where: {workspaceId: account.workspaceId, role: 'OWNER'}, select: {userId: true}});
  for (const owner of owners) await notify({type: 'account_disconnected', userId: owner.userId, subjectId: accountId});
}

/** Removes entries older than the retention (the `[userId, createdAt]` index serves the list; this is one range delete). */
export async function pruneInAppNotifications(now = new Date()): Promise<number> {
  return (await prisma.inAppNotification.deleteMany({where: {createdAt: {lt: new Date(now.getTime() - IN_APP_RETENTION_DAYS * 86_400_000)}}})).count;
}
