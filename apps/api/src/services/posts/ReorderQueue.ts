import {NotFound} from '../../exceptions/index.js';
import {postValidation} from './PostErrors.js';
import {ensureScheduledPostCanChange} from './PostPermissions.js';
import {queuedOnWhere, queueCutoff} from './PostScopes.js';
import {withChannelLocks} from './QueueLock.js';
import {updateIfScheduled} from './ReflowQueue.js';

/**
 * Reassigns the slots the given posts already occupy to the given order (TryPost `ReorderChannelQueue`). The ids must be
 * exactly the first `n` reorderable queued posts of the channel; the posts after that prefix are left untouched. A post
 * due within a minute is not reorderable. Only posts that change slots need the channel's publish scopes.
 */
export async function reorderQueue(workspaceId: string, channelId: string, postIds: string[], options: {now?: Date; lockWaitMs?: number} = {}): Promise<void> {
  await withChannelLocks(
    [channelId],
    async tx => {
      const channel = await tx.socialAccount.findFirst({where: {id: channelId, workspaceId}, select: {id: true, platform: true, metaLogin: true, scopes: true}});
      if (!channel) throw new NotFound('Social channel');
      const queued = await tx.post.findMany({
        where: queuedOnWhere(channelId, queueCutoff(options.now)),
        select: {id: true, scheduledAt: true, meta: true},
        orderBy: [{scheduledAt: 'asc'}, {id: 'asc'}],
        take: postIds.length,
      });
      const byId = new Map(queued.map(post => [post.id, post]));
      if (queued.length !== postIds.length || new Set(postIds).size !== postIds.length || postIds.some(id => !byId.has(id))) {
        throw postValidation('post_ids', 'posts.errors.queue_order_stale');
      }
      const slots = queued.map(post => post.scheduledAt!.getTime()).sort((a, b) => a - b);
      const assignments = postIds.map((id, index) => [id, slots[index]!] as const).sort(([a], [b]) => (a < b ? -1 : 1));
      for (const [id, slot] of assignments) {
        const post = byId.get(id)!;
        if (post.scheduledAt!.getTime() === slot) continue;
        ensureScheduledPostCanChange(channel, post, 'post_ids');
        await updateIfScheduled(tx, id, {scheduledAt: new Date(slot)});
      }
    },
    options.lockWaitMs,
  );
}
