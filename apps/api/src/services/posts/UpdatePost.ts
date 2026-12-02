import {blocksEditing, derivesFromMedia, filled, type MediaItemInput, scheduleViolations, type SocialNetwork} from '@plunk/shared';
import type {PostQueuePosition, PostWriteAction} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound, ValidationError} from '../../exceptions/index.js';
import {assertPostMediaPublic} from './MediaPublicCheck.js';
import {mergeMeta, metaForChannel, POST_WITH_LABELS, type PostWithLabels} from './PostDto.js';
import {messageFor, postValidation, violationErrors} from './PostErrors.js';
import {resolveComposition} from './PostComposition.js';
import {syncOwnedMedia} from './PostMedia.js';
import {type PostTx, postTransaction} from './PostTransaction.js';
import {syncReplyMedia} from './ThreadReplyMedia.js';
import {PostEvents} from './PostEvents.js';
import {dispatchPublish} from './PublishDispatch.js';
import {enqueue, hasPostingSchedule, loadQueueChannel} from './ReflowQueue.js';

type Json = Record<string, unknown>;
export interface UpdateResult {
  post: PostWithLabels;
  action: PostWriteAction;
}

const has = (data: Json, key: string): boolean => Object.prototype.hasOwnProperty.call(data, key);

/**
 * Changes a post (TryPost `UpdatePost`; the approval flow is stage 6). Takes the channel queue lock, then the post row,
 * so a save and a queue reflow never interleave; the plan is made from the row as it is under the lock.
 * `queue_slot` (an instant, set only by MoveToSlot under the channel lock) stores a single-channel post in queue mode at
 * that slot without reflowing the queue.
 */
export async function updatePost(workspaceId: string, postId: string, data: Json, actorId: string, options: {canManageAccounts?: boolean; now?: Date; lockWaitMs?: number} = {}): Promise<UpdateResult> {
  const head = await prisma.post.findFirst({where: {id: postId, workspaceId}, select: {socialAccountId: true}});
  if (!head) throw new NotFound('Post');
  return postTransaction(head.socialAccountId ? [head.socialAccountId] : [], ctx => updatePostIn(ctx, workspaceId, postId, data, actorId, options), options.lockWaitMs);
}

/** {@link updatePost} inside a transaction whose channel lock the caller already holds. */
export async function updatePostIn(ctx: PostTx, workspaceId: string, postId: string, data: Json, actorId: string, options: {canManageAccounts?: boolean; now?: Date} = {}): Promise<UpdateResult> {
  const {tx} = ctx;
  await tx.$queryRaw`SELECT "id" FROM "posts" WHERE "id" = ${postId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
  const post = await tx.post.findFirst({where: {id: postId, workspaceId}, include: POST_WITH_LABELS});
  if (!post) throw new NotFound('Post');
  if (blocksEditing(post)) return {post, action: 'finalized'};
  if (has(data, 'social_account_id')) throw postValidation('social_account_id', 'validation.in');
  if (has(data, 'platforms')) throw postValidation('platforms', 'validation.prohibited');
  return post.socialAccountId ? updateChannelPost(ctx, post, data, actorId, options) : updateDraftWithoutChannel(ctx, post, data);
}

/** A post whose channel is gone (the channel row was removed) stays editable as a draft; it goes out only on a channel. */
async function updateDraftWithoutChannel(ctx: PostTx, post: PostWithLabels, data: Json): Promise<UpdateResult> {
  const status = String(data.status ?? post.status);
  if (status !== 'draft' || filled(data.queue) || filled(data.queue_slot)) throw postValidation('status', 'posts.errors.choose_channel');
  if (has(data, 'content_type') || has(data, 'meta')) throw postValidation('content_type', 'posts.errors.choose_channel');
  const {tx} = ctx;
  await tx.post.update({
    where: {id: post.id},
    data: {content: has(data, 'content') ? (data.content as string | null) : post.content, scheduledAt: filled(data.scheduled_at) ? new Date(String(data.scheduled_at)) : post.scheduledAt},
  });
  if (has(data, 'media')) await syncOwnedMedia(ctx, post, (data.media as MediaItemInput[] | null) ?? []);
  if (has(data, 'label_ids')) await syncLabels(ctx, post.id, (data.label_ids as string[]) ?? []);
  return {post: await tx.post.findUniqueOrThrow({where: {id: post.id}, include: POST_WITH_LABELS}), action: null};
}

async function syncLabels(ctx: PostTx, postId: string, labelIds: string[]): Promise<void> {
  await ctx.tx.postLabel.deleteMany({where: {postId, ...(labelIds.length ? {labelId: {notIn: labelIds}} : {})}});
  if (labelIds.length > 0) await ctx.tx.postLabel.createMany({data: labelIds.map(labelId => ({postId, labelId})), skipDuplicates: true});
}

/** A partial edit of a queued post that names neither a queue position nor a time keeps it in the queue. */
function keepsQueuedTime(post: PostWithLabels, data: Json, status: string, now: Date): boolean {
  return (
    status === 'scheduled' &&
    post.scheduleMode === 'queue' &&
    post.status === 'scheduled' &&
    post.scheduledAt !== null &&
    post.scheduledAt.getTime() > now.getTime() &&
    !has(data, 'queue') &&
    !filled(data.scheduled_at) &&
    !filled(data.queue_slot)
  );
}

async function updateChannelPost(ctx: PostTx, post: PostWithLabels, data: Json, actorId: string, options: {canManageAccounts?: boolean; now?: Date}): Promise<UpdateResult> {
  const {tx} = ctx;
  const now = options.now ?? new Date();
  const channel = await loadQueueChannel(tx, post.socialAccountId!, post.workspaceId);
  if (!channel) throw postValidation('social_account_id', 'validation.exists');
  const queueErrors = scheduleViolations({status: data.status ?? post.status, queue: data.queue, queue_slot: data.queue_slot, scheduled_at: data.scheduled_at}, null, now).filter(violation => violation.field === 'queue' || violation.field === 'queue_slot');
  if (queueErrors.length > 0) throw new ValidationError(violationErrors(queueErrors), messageFor(queueErrors[0]!.code));
  let position: PostQueuePosition | null = filled(data.queue) ? (data.queue as PostQueuePosition) : null;
  if (position !== null && !hasPostingSchedule(channel)) throw postValidation('queue', 'posts.errors.queue_requires_schedule');

  const previousStatus = post.status;
  const status = String(data.status ?? previousStatus);
  if (position === null && hasPostingSchedule(channel) && keepsQueuedTime(post, data, status, now)) position = 'next';
  const keepsQueueSlot = position === 'next' && post.scheduleMode === 'queue' && post.scheduledAt !== null && post.scheduledAt.getTime() > now.getTime() && previousStatus === 'scheduled';
  if (keepsQueueSlot) position = null;
  const queueSlot = position === null && filled(data.queue_slot) ? String(data.queue_slot) : null;

  let scheduledAt: string | null;
  if (position !== null) scheduledAt = null;
  else if (keepsQueueSlot) scheduledAt = post.scheduledAt!.toISOString();
  else if (queueSlot) scheduledAt = queueSlot;
  else if (has(data, 'scheduled_at')) scheduledAt = (data.scheduled_at as string | null) ?? null;
  else scheduledAt = post.scheduledAt?.toISOString() ?? null;

  let mode: 'queue' | 'custom' | null;
  if (position !== null) mode = 'queue';
  else if (status !== 'scheduled') mode = null;
  else if (keepsQueueSlot || queueSlot) mode = 'queue';
  else if (filled(data.scheduled_at)) mode = 'custom';
  else mode = post.scheduleMode ?? 'custom';

  const meta = mergeMeta(post.meta, data.meta);
  const contentTypeInput =
    (data.content_type as string | undefined) ?? (has(data, 'media') && derivesFromMedia(post.platform as SocialNetwork) ? null : post.contentType);
  const storedMedia = Array.isArray(post.media) ? (post.media as Json[]) : [];
  const resolved = await resolveComposition(
    post.workspaceId,
    {
      status,
      queue: position,
      content: has(data, 'content') ? data.content : post.content,
      media: (data.media as unknown[] | null | undefined) ?? storedMedia,
      scheduled_at: scheduledAt,
      label_ids: (data.label_ids as string[] | undefined) ?? post.labels.map(label => label.labelId),
      destinations: [{social_account_id: post.socialAccountId, content_type: contentTypeInput, meta}],
    },
    {existingMedia: storedMedia, singlePost: true, canManageAccounts: options.canManageAccounts, now},
  );
  const destination = resolved.destinations[0]!;

  await tx.post.update({
    where: {id: post.id},
    data: {
      content: destination.content,
      status: status as 'draft' | 'scheduled' | 'publishing',
      scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
      scheduleMode: mode,
      contentType: destination.contentType,
      meta: metaForChannel(destination.meta) as object,
    },
  });
  await syncOwnedMedia(ctx, post, destination.media);
  await syncReplyMedia(ctx, post, metaForChannel(destination.meta), 'meta');
  await assertPostMediaPublic(tx, post.id, status);
  if (has(data, 'label_ids')) await syncLabels(ctx, post.id, (data.label_ids as string[]) ?? []);
  if (position !== null) await enqueue(tx, post.socialAccountId!, post.id, position, now);

  if (status === 'scheduled' && previousStatus !== 'scheduled') ctx.afterCommit(() => PostEvents.emit('post.scheduled', post));
  if (status === 'draft' && previousStatus === 'scheduled') ctx.afterCommit(() => PostEvents.emit('post.unscheduled', post));

  if (status === 'publishing') {
    await tx.post.update({where: {id: post.id}, data: {scheduledAt: now}});
    const fresh = await tx.post.findUniqueOrThrow({where: {id: post.id}, include: POST_WITH_LABELS});
    ctx.afterCommit(() => dispatchPublish(fresh));
    return {post: fresh, action: 'publishing'};
  }
  const fresh = await tx.post.findUniqueOrThrow({where: {id: post.id}, include: POST_WITH_LABELS});
  return {post: fresh, action: status === 'scheduled' ? 'scheduled' : null};
}
