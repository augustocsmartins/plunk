import {blocksDeletion} from '@plunk/shared';

import {prisma} from '../../database/prisma.js';
import {NotFound, ValidationError} from '../../exceptions/index.js';
import {withMediaDeletion} from '../media/DeleteMedia.js';
import {PostEvents} from './PostEvents.js';
import {fieldError, messageFor} from './PostErrors.js';
import {lockChannels, withChannelLocks} from './QueueLock.js';

/**
 * Deletes a post and its media (TryPost `DeletePost`). The post row is locked first, then its media rows are removed
 * through the media deleter (files are queued for deletion only once the transaction commits). With `respectStatus`
 * a post that is publishing, published or failed is refused (a published post the network deleted may go).
 * A queued post's slot is simply left free: nothing reflows.
 */
export async function deletePost(workspaceId: string, postId: string, options: {respectStatus?: boolean} = {}): Promise<boolean> {
  const gone: {post?: {id: string; workspaceId: string; socialAccountId: string | null}} = {};
  const deleted = await withMediaDeletion(async deleter => {
    const tx = deleter.tx;
    await tx.$queryRaw`SELECT "id" FROM "posts" WHERE "id" = ${postId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    const locked = await tx.post.findFirst({where: {id: postId, workspaceId}, select: {id: true, status: true, publishStatus: true, socialAccountId: true, origin: true}});
    if (!locked) return false;
    if (options.respectStatus && locked.origin !== 'network' && blocksDeletion(locked)) {
      throw new ValidationError([fieldError('post', 'posts.flash.cannot_delete_published')], messageFor('posts.flash.cannot_delete_published'));
    }
    await deleter.forPosts([postId]);
    // What the network still shows is never imported back after the user deleted its post here (TryPost `PostObserver::deleting`).
    await tx.analyticsPublication.updateMany({where: {postId}, data: {postDismissedAt: new Date()}});
    await tx.post.delete({where: {id: postId}});
    // A post imported from the network is not one of ours: deleting it announces nothing (TryPost `ImportedPostActionsTest`).
    if (locked.origin !== 'network') gone.post = {id: postId, workspaceId, socialAccountId: locked.socialAccountId};
    return true;
  });
  if (deleted && gone.post) await PostEvents.emit('post.deleted', gone.post);
  return deleted;
}

export async function deletePostOrFail(workspaceId: string, postId: string, options: {respectStatus?: boolean} = {}): Promise<void> {
  if (!(await deletePost(workspaceId, postId, options))) throw new NotFound('Post');
}

/** Every post of a channel that is going away, whatever its status or origin, in chunks (`DeleteChannelPosts`). */
export const CHANNEL_POSTS_CHUNK = 200;

/**
 * Deletes every post of a channel with its media, whatever status or origin (also one waiting for a network limit), so no
 * attempt runs after the disconnect: quiet (no webhook or notification), chunked so a channel with many posts never
 * loads them all, files queued only after each chunk commits.
 */
export async function deleteChannelPosts(accountId: string): Promise<number> {
  // Waits for a save that holds the channel (a busy queue fails the disconnect before anything changes).
  await withChannelLocks([accountId], async () => undefined);
  let deleted = 0;
  for (;;) {
    const batch = await prisma.post.findMany({where: {socialAccountId: accountId}, select: {id: true}, orderBy: {id: 'asc'}, take: CHANNEL_POSTS_CHUNK});
    if (batch.length === 0) return deleted;
    const ids = batch.map(post => post.id);
    const count = await withMediaDeletion(async deleter => {
      await lockChannels(deleter.tx, [accountId]);
      await deleter.tx.$queryRaw`SELECT "id" FROM "posts" WHERE "id" = ANY(${ids}) ORDER BY "id" FOR UPDATE`;
      await deleter.forPosts(ids);
      return (await deleter.tx.post.deleteMany({where: {id: {in: ids}, socialAccountId: accountId}})).count;
    });
    deleted += count;
    if (count === 0) return deleted;
  }
}
