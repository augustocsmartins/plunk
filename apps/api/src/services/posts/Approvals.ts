import {SCHEDULE_CEILING} from '@plunk/shared';

import {prisma} from '../../database/prisma.js';
import {NotAllowed, NotFound, ValidationError} from '../../exceptions/index.js';
import {notifyApprovalDecision} from './ApprovalNotifications.js';
import {approvalRequesterId, approvalTransition, lockApproval, publishesDirectly} from './PostApproval.js';
import {fieldError, messageFor, postValidation} from './PostErrors.js';
import {POST_WITH_LABELS} from './PostDto.js';
import {ensureScheduledPostCanChange} from './PostPermissions.js';
import {postTransaction} from './PostTransaction.js';
import {type UpdateResult, updatePostIn} from './UpdatePost.js';

export interface ApprovalChoice {
  publish_now?: unknown;
  scheduled_at?: unknown;
}

/** The approver's choice (`PostApproval::rules`): `publish_now` and a time exclude each other, and a time is in the future before 2038. */
export function approvalChoiceErrors(choice: ApprovalChoice, now = new Date()) {
  const errors = [];
  if (choice.publish_now !== undefined && typeof choice.publish_now !== 'boolean') errors.push(fieldError('publish_now', 'validation.boolean'));
  const timed = choice.scheduled_at !== undefined && choice.scheduled_at !== null && choice.scheduled_at !== '';
  if (timed) {
    const at = typeof choice.scheduled_at === 'string' ? new Date(choice.scheduled_at).getTime() : Number.NaN;
    if (Number.isNaN(at)) errors.push(fieldError('scheduled_at', 'validation.date'));
    else if (at <= now.getTime()) errors.push(fieldError('scheduled_at', 'validation.after'));
    else if (at >= SCHEDULE_CEILING) errors.push(fieldError('scheduled_at', 'validation.before'));
    if (choice.publish_now === true) errors.push(fieldError('scheduled_at', 'validation.prohibits'));
  }
  return errors;
}

async function approverMembership(workspaceId: string, userId: string) {
  const membership = await prisma.membership.findUnique({where: {userId_workspaceId: {userId, workspaceId}}, select: {role: true, requiresApproval: true}});
  if (!membership) throw new NotAllowed('You do not have access to this workspace.');
  if (!publishesDirectly(membership)) throw new NotAllowed(messageFor('posts.approvals.errors.forbidden'));
  return membership;
}

/**
 * Schedules a pending post exactly as its author asked (queue position or time), or at the approver's `scheduled_at` /
 * `publish_now` choice (TryPost `ApprovePost`). Runs under the post's approval lock: a post no longer pending is refused,
 * and a refusal anywhere (no posting times, a missing required setting, a channel that lost its publish scope) leaves
 * the request pending.
 */
export async function approvePost(workspaceId: string, postId: string, approverId: string, choice: ApprovalChoice = {}, options: {now?: Date; lockWaitMs?: number} = {}): Promise<UpdateResult> {
  const membership = await approverMembership(workspaceId, approverId);
  const now = options.now ?? new Date();
  const errors = approvalChoiceErrors(choice, now);
  if (errors.length > 0) throw new ValidationError(errors, errors[0]!.message);
  const head = await prisma.post.findFirst({where: {id: postId, workspaceId}, select: {socialAccountId: true}});
  if (!head) throw new NotFound('Post');

  return postTransaction(
    head.socialAccountId ? [head.socialAccountId] : [],
    async ctx => {
      const {tx} = ctx;
      await lockApproval(tx, postId, ctx.waitMs);
      const post = await tx.post.findFirst({where: {id: postId, workspaceId}, include: {...POST_WITH_LABELS, socialAccount: true}});
      if (!post) throw new NotFound('Post');
      if (post.status !== 'pending_approval') throw postValidation('post', 'posts.approvals.errors.not_pending');
      if (post.socialAccount) ensureScheduledPostCanChange(post.socialAccount, post, 'social_account_id', membership.role !== 'MEMBER');

      let data: Record<string, unknown>;
      if (choice.publish_now === true) data = {status: 'publishing'};
      else if (choice.scheduled_at) data = {status: 'scheduled', scheduled_at: choice.scheduled_at};
      else if (post.scheduleMode === 'queue') data = {status: 'scheduled', queue: post.approvalQueuePosition ?? 'next'};
      else if (post.scheduledAt && post.scheduledAt.getTime() > now.getTime()) data = {status: 'scheduled', scheduled_at: post.scheduledAt.toISOString()};
      else throw postValidation('scheduled_at', 'posts.approvals.errors.time_passed');
      return updatePostIn(ctx, workspaceId, postId, data, approverId, {canManageAccounts: membership.role !== 'MEMBER', now});
    },
    options.lockWaitMs,
  );
}

/** Sends a pending post back to drafts; its requested time stays on the draft (TryPost `RejectPost`). */
export async function rejectPost(workspaceId: string, postId: string, approverId: string, options: {lockWaitMs?: number} = {}) {
  await approverMembership(workspaceId, approverId);
  const head = await prisma.post.findFirst({where: {id: postId, workspaceId}, select: {id: true}});
  if (!head) throw new NotFound('Post');
  const requesterId = await postTransaction(
    [],
    async ctx => {
      const {tx} = ctx;
      await lockApproval(tx, postId, ctx.waitMs);
      await tx.$queryRaw`SELECT "id" FROM "posts" WHERE "id" = ${postId} FOR UPDATE`;
      const post = await tx.post.findFirst({where: {id: postId, workspaceId}});
      if (!post) throw new NotFound('Post');
      if (post.status !== 'pending_approval') throw postValidation('post', 'posts.approvals.errors.not_pending');
      await tx.post.update({where: {id: postId}, data: {status: 'draft', scheduleMode: null, ...approvalTransition('pending_approval', 'draft', approverId)}});
      return approvalRequesterId(post);
    },
    options.lockWaitMs,
  );
  await notifyApprovalDecision(postId, 'rejected', approverId, requesterId);
  return prisma.post.findUniqueOrThrow({where: {id: postId}, include: POST_WITH_LABELS});
}
