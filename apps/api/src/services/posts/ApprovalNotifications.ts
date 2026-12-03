import {PostCollaborationEmail, postMailText} from '@plunk/email';
import {zoneOffsetMinutes} from '@plunk/shared';
import React from 'react';

import {DASHBOARD_URI} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {wantsEmailFor} from '../NotificationPreferences.js';
import {notify} from '../notifications/Notifications.js';
import {mailPlatformUser, postPreview} from '../publishing/PostNotifications.js';
import {approversOf} from './PostApproval.js';
import {networkLabelOf, postDisplayName} from './PostPublication.js';

const INCLUDE = {socialAccount: {select: {displayName: true, username: true, timezone: true}}, workspace: {select: {name: true}}} as const;

/** `2030-03-10 09:00` on the clock of a zone. */
function inZone(at: Date, timeZone: string): string {
  const local = new Date(at.getTime() + zoneOffsetMinutes(at.getTime(), timeZone) * 60_000);
  return `${local.toISOString().slice(0, 16).replace('T', ' ')} (${timeZone})`;
}

const urlFor = (tab: 'approvals' | 'drafts' | 'queue', post: {id: string; socialAccountId: string | null}): string => {
  const search = new URLSearchParams();
  if (post.socialAccountId) search.set('channel', post.socialAccountId);
  search.set('post', post.id);
  return `${DASHBOARD_URI}/publish/${tab}?${search.toString()}`;
};

/**
 * One e-mail per post for every approver, never to the requester (TryPost `NotifyApprovalRequested`): posts created
 * together for several channels are separate posts, each approved on its own. A post that is no longer pending when the
 * e-mail goes out sends nothing; the collaboration switch silences it.
 */
export async function notifyApprovalRequested(postIds: string[], requesterId: string): Promise<void> {
  const requester = await prisma.user.findUnique({where: {id: requesterId}, select: {email: true}});
  if (!requester) return;
  for (const postId of postIds) {
    const post = await prisma.post.findUnique({where: {id: postId}, include: INCLUDE});
    if (!post || post.status !== 'pending_approval') continue;
    const timezone = post.socialAccount?.timezone ?? 'UTC';
    const details = [
      {
        label: postMailText('en', 'post_approval_requested.requested_time'),
        value: post.scheduledAt
          ? inZone(post.scheduledAt, timezone)
          : post.scheduleMode === 'queue'
            ? postMailText('en', post.approvalQueuePosition === 'top' ? 'post_approval_requested.top_queue_slot' : 'post_approval_requested.next_queue_slot')
            : postMailText('en', 'post_approved.now'),
      },
    ];
    const element = React.createElement(PostCollaborationEmail, {
      kind: 'post_approval_requested',
      replacements: {name: requester.email, email: requester.email, workspace: post.workspace.name},
      channelName: postDisplayName(post) ?? '',
      networkLabel: networkLabelOf(post.platform),
      preview: postPreview(post),
      details,
      url: urlFor('approvals', post),
    });
    for (const approver of await approversOf(prisma, post.workspaceId)) {
      if (approver.id === requesterId || !wantsEmailFor(approver.notificationPreference, 'collaboration')) continue;
      await notify({type: 'collaboration', userId: approver.id, subjectId: postId, data: {kind: 'post_approval_requested', actorId: requesterId}});
      await mailPlatformUser(approver.email, postMailText('en', 'post_approval_requested.subject', {name: requester.email}), element);
    }
  }
}

/**
 * Tells the member who asked for approval (not necessarily the author) how it went, once the decision commits
 * (TryPost `NotifyApprovalDecision`). Deciding your own request, or a post that is gone, sends nothing.
 */
export async function notifyApprovalDecision(postId: string, decision: 'approved' | 'rejected', approverId: string, requesterId: string | null): Promise<void> {
  if (requesterId === null || requesterId === approverId) return;
  const [post, approver, requester] = await Promise.all([
    prisma.post.findUnique({where: {id: postId}, include: INCLUDE}),
    prisma.user.findUnique({where: {id: approverId}, select: {email: true}}),
    prisma.user.findUnique({where: {id: requesterId}, select: {email: true, notificationPreference: true}}),
  ]);
  if (!post || !approver || !requester || !wantsEmailFor(requester.notificationPreference, 'collaboration')) return;
  const kind = decision === 'approved' ? 'post_approved' : 'post_rejected';
  await notify({type: 'collaboration', userId: requesterId, subjectId: postId, data: {kind, actorId: approverId}});
  const timezone = post.socialAccount?.timezone ?? 'UTC';
  const goesOut = post.scheduledAt ? inZone(post.scheduledAt, timezone) : post.status === 'publishing' ? postMailText('en', 'post_approved.now') : null;
  const element = React.createElement(PostCollaborationEmail, {
    kind,
    replacements: {name: approver.email, workspace: post.workspace.name},
    channelName: postDisplayName(post) ?? '',
    networkLabel: networkLabelOf(post.platform),
    preview: postPreview(post),
    details: decision === 'approved' && goesOut ? [{label: postMailText('en', 'post_approved.goes_out'), value: goesOut}] : [],
    url: urlFor(decision === 'approved' ? 'queue' : 'drafts', post),
  });
  await mailPlatformUser(requester.email, postMailText('en', `${kind}.subject`, {name: approver.email}), element);
}
