import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {postValidation} from './PostErrors.js';
import {ensureScheduledPostCanChange} from './PostPermissions.js';
import {MAX_QUEUE_DAYS, queueCutoff, scheduledOnWhere} from './PostScopes.js';
import {type PostTx, postTransaction} from './PostTransaction.js';
import {isFreeSlot, loadQueueChannel} from './ReflowQueue.js';
import {type UpdateResult, updatePostIn} from './UpdatePost.js';

/** Whether a posting slot is close enough to take a queued post (`MAX_QUEUE_DAYS`). */
export const withinQueueWindow = (slotAt: Date, now: Date = new Date()): boolean => slotAt.getTime() <= now.getTime() + MAX_QUEUE_DAYS * 86_400_000;

/**
 * Moves a scheduled post of the channel onto one of its free posting slots, as a queue post (TryPost
 * `MoveChannelPostToQueueSlot`). A taken slot, an instant that is not a slot, or a post that is not scheduled on this
 * channel fails with `slot_at` and moves nothing.
 */
export async function moveToSlot(workspaceId: string, channelId: string, postId: string, slotAt: Date, actorId: string, options: {now?: Date; lockWaitMs?: number} = {}): Promise<UpdateResult> {
  const exists = await loadQueueChannel(prisma, channelId, workspaceId);
  if (!exists) throw new NotFound('Social channel');
  return postTransaction([channelId], ctx => moveToSlotIn(ctx, workspaceId, channelId, postId, slotAt, actorId, options), options.lockWaitMs);
}

/** {@link moveToSlot} inside a transaction that already holds the channel lock. */
export async function moveToSlotIn(ctx: PostTx, workspaceId: string, channelId: string, postId: string, slotAt: Date, actorId: string, options: {now?: Date} = {}): Promise<UpdateResult> {
  const {tx} = ctx;
  const now = options.now ?? new Date();
  const channel = await loadQueueChannel(tx, channelId, workspaceId);
  if (!channel) throw new NotFound('Social channel');
  const post = await tx.post.findFirst({where: {id: postId, workspaceId, ...scheduledOnWhere(channelId, queueCutoff(now))}, select: {id: true, meta: true}});
  if (!post || !withinQueueWindow(slotAt, now) || !(await isFreeSlot(tx, channel, slotAt, post.id, now))) throw postValidation('slot_at', 'posts.errors.queue_order_stale');
  const account = await tx.socialAccount.findUniqueOrThrow({where: {id: channelId}, select: {platform: true, metaLogin: true, scopes: true}});
  ensureScheduledPostCanChange(account, post, 'slot_at');
  return updatePostIn(ctx, workspaceId, postId, {status: 'scheduled', queue_slot: slotAt.toISOString()}, actorId, {now});
}
