import {blocksEditing} from '@plunk/shared';

import {prisma} from '../../database/prisma.js';
import {NotFound, ValidationError} from '../../exceptions/index.js';
import {moveToSlotIn, withinQueueWindow} from './MoveToSlot.js';
import {postValidation} from './PostErrors.js';
import {POST_WITH_LABELS} from './PostDto.js';
import {postTransaction} from './PostTransaction.js';
import {type UpdateResult, updatePostIn} from './UpdatePost.js';

/**
 * Moves a post to the instant it receives (TryPost `ReschedulePost`). A draft stays a draft and only changes its date.
 * A null instant (a drop on "No date") takes the post off the schedule: a draft without a date, which frees a queued
 * post's slot. A scheduled post sent with `queueSlot` goes into its channel's queue at that free slot (a taken slot or
 * an instant that is not one is refused on `scheduled_at`); a slot past the queue window counts as a custom time.
 * The post is re-read under its row lock: a scheduled post due within a minute keeps its time; a post that can no
 * longer be edited is answered with `finalized`. The channel queue lock is taken before the post lock.
 */
export async function reschedulePost(
  workspaceId: string,
  postId: string,
  scheduledAt: Date | null,
  actorId: string,
  options: {queueSlot?: boolean; now?: Date; lockWaitMs?: number} = {},
): Promise<UpdateResult> {
  const head = await prisma.post.findFirst({where: {id: postId, workspaceId}, select: {socialAccountId: true}});
  if (!head) throw new NotFound('Post');
  if (!head.socialAccountId) throw postValidation('scheduled_at', 'posts.errors.choose_channel');
  const channelId = head.socialAccountId;
  const now = options.now ?? new Date();

  return postTransaction(
    [channelId],
    async ctx => {
      const {tx} = ctx;
      await tx.$queryRaw`SELECT "id" FROM "posts" WHERE "id" = ${postId} FOR UPDATE`;
      const post = await tx.post.findFirst({where: {id: postId, workspaceId}, include: POST_WITH_LABELS});
      if (!post) throw new NotFound('Post');
      if (post.status === 'pending_approval') throw postValidation('scheduled_at', 'calendar.reschedule.errors.pending');
      if (post.status === 'scheduled' && post.scheduledAt && post.scheduledAt.getTime() <= now.getTime() + 60_000) {
        throw postValidation('scheduled_at', 'calendar.reschedule.errors.publishing_soon');
      }
      if (options.queueSlot && scheduledAt && post.status === 'scheduled' && withinQueueWindow(scheduledAt, now)) {
        try {
          return await moveToSlotIn(ctx, workspaceId, channelId, postId, scheduledAt, actorId, {now});
        } catch (error) {
          if (!(error instanceof ValidationError) || !error.errors.some(item => item.field === 'slot_at')) throw error;
          const current = await tx.post.findUnique({where: {id: postId}, include: POST_WITH_LABELS});
          if (current && blocksEditing(current)) return {post: current, action: 'finalized' as const};
          throw postValidation('scheduled_at', 'calendar.reschedule.errors.slot_taken');
        }
      }
      return updatePostIn(
        ctx,
        workspaceId,
        postId,
        {status: scheduledAt === null || post.status === 'draft' ? 'draft' : 'scheduled', scheduled_at: scheduledAt ? scheduledAt.toISOString() : null},
        actorId,
        {now},
      );
    },
    options.lockWaitMs,
  );
}
