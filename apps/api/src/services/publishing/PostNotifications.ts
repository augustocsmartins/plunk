/**
 * The e-mails a settled post and an at-risk schedule send (TryPost `FinalizePostPublication::notify`, `PostPublished`,
 * `PostPublishFailed`, `PostAtRisk`, `SendNotification`). Every member of the workspace, the owner included, is e-mailed
 * about the outcome of a post; each one's notification switches decide whether it goes out. Platform e-mail is on when
 * `PLUNK_API_KEY` and `PLUNK_FROM_ADDRESS` are set, otherwise nothing is sent.
 */
import {PostAtRiskEmail, type PostMailPreview, PostPublishedEmail, PostPublishFailedEmail, postMailText, sendPlatformEmail} from '@plunk/email';
import {plainText} from '@plunk/shared';
import signale from 'signale';
import React from 'react';

import {DASHBOARD_URI} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {type NotificationType, wantsEmailFor} from '../NotificationPreferences.js';
import {notify} from '../notifications/Notifications.js';
import {networkLabelOf, postDisplayName} from '../posts/PostPublication.js';
import {type SettledPost, setSettledNotifier} from './PublicationState.js';

export type PlatformMailer = (to: string, subject: string, template: React.ReactElement) => Promise<void>;

let mailer: PlatformMailer = sendPlatformEmail;
/** Replaces the sender (tests). */
export const setPlatformMailer = (next: PlatformMailer): void => {
  mailer = next;
};

const EXCERPT_LIMIT = 500;

/** `Str::limit`: the first `limit` characters, then "..." when the text was longer. */
const limit = (text: string): string => (text.length > EXCERPT_LIMIT ? `${text.slice(0, EXCERPT_LIMIT).trimEnd()}...` : text);

interface MediaLike {
  type?: unknown;
  url?: unknown;
  mime_type?: unknown;
  original_filename?: unknown;
  meta?: unknown;
}

const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** `PostPreview::from`: the text excerpt, the first media as a picture scaled to fit 440 x 280, or its file name. */
export function postPreview(post: {content: string | null; media: unknown}): PostMailPreview {
  const media = Array.isArray(post.media) ? (post.media[0] as MediaLike | undefined) : undefined;
  const isImage = media !== undefined && (media.type === 'image' || (typeof media.mime_type === 'string' && media.mime_type.startsWith('image/')));
  let image: PostMailPreview['image'] = null;
  if (media && isImage && typeof media.url === 'string' && media.url !== '') {
    const meta = record(media.meta);
    const width = Number(meta.width) || 0;
    const height = Number(meta.height) || 0;
    const scale = width > 0 && height > 0 ? Math.min(1, 440 / width, 280 / height) : null;
    image = {url: media.url, alt: typeof meta.alt_text === 'string' ? meta.alt_text : '', width: scale !== null ? Math.max(1, Math.round(width * scale)) : 240};
  }
  return {text: limit(plainText(post.content ?? '')), image, attachment: typeof media?.original_filename === 'string' && media.original_filename !== '' ? media.original_filename : null};
}

/** Sends one platform e-mail through the current mailer (a failure is logged, never thrown). */
export async function mailPlatformUser(to: string, subject: string, template: React.ReactElement): Promise<void> {
  try {
    await mailer(to, subject, template);
  } catch (error) {
    signale.error('[POST-NOTIFY] Could not send an e-mail', error instanceof Error ? error.name : error);
  }
}

export const PUBLISHED_TYPE: NotificationType = 'post_published';
export const FAILED_TYPE: NotificationType = 'post_failed';

/** The members of a workspace with their switches (owner and admins and members alike). */
export async function recipientsOf(workspaceId: string) {
  const memberships = await prisma.membership.findMany({
    where: {workspaceId},
    orderBy: [{createdAt: 'asc'}, {userId: 'asc'}],
    select: {user: {select: {id: true, email: true, notificationPreference: true}}},
  });
  return memberships.map(membership => membership.user);
}

/** The details view of a post on the Publish pages (what the failed e-mail's button opens). */
export const postUrl = (post: {id: string; socialAccountId: string | null}): string => {
  const search = new URLSearchParams();
  if (post.socialAccountId) search.set('channel', post.socialAccountId);
  search.set('post', post.id);
  return `${DASHBOARD_URI}/publish/sent?${search.toString()}`;
};

/** E-mails every member about a settled post, honoring their switches. A failure for one member never stops the others. */
export async function notifyPostSettled(settled: SettledPost): Promise<void> {
  const post = await prisma.post.findUnique({
    where: {id: settled.id},
    include: {socialAccount: {select: {displayName: true, username: true}}, workspace: {select: {name: true}}},
  });
  if (!post) return;
  const type = settled.successful ? PUBLISHED_TYPE : FAILED_TYPE;
  const channelName = postDisplayName(post) ?? '';
  const common = {workspaceName: post.workspace.name, channelName, networkLabel: networkLabelOf(post.platform), preview: postPreview(post)};
  const element = settled.successful
    ? React.createElement(PostPublishedEmail, {...common, publishedUrl: post.platformUrl})
    : React.createElement(PostPublishFailedEmail, {...common, error: post.errorMessage, url: postUrl(post)});
  const subject = postMailText('en', settled.successful ? 'post_published.subject' : 'post_publish_failed.subject', {workspace: post.workspace.name});

  for (const user of await recipientsOf(settled.workspaceId)) {
    if (!wantsEmailFor(user.notificationPreference, type)) continue;
    await notify({type, userId: user.id, subjectId: post.id});
    await mailPlatformUser(user.email, subject, element);
  }
}

/** Wires the settled-post hook to the e-mails (the API process and the worker both settle posts). */
export function registerPostNotifications(): void {
  setSettledNotifier(notifyPostSettled);
}
