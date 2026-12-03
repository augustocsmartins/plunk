import {randomUUID} from 'node:crypto';

import type {Post} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {assertPostMediaPublic} from './MediaPublicCheck.js';
import {metaForChannel, POST_WITH_LABELS, type PostWithLabels} from './PostDto.js';
import {postValidation} from './PostErrors.js';
import {type PostTx, postTransaction} from './PostTransaction.js';
import {resolveComposition, type ResolvedComposition, type ResolvedPostDestination} from './PostComposition.js';
import {syncOwnedMedia} from './PostMedia.js';
import {syncReplyMedia} from './ThreadReplyMedia.js';
import {PostEvents} from './PostEvents.js';
import {dispatchPublish} from './PublishDispatch.js';
import {enqueue, isFreeSlot, loadQueueChannel, type QueuePositionValue} from './ReflowQueue.js';
import {requiresApprovalIn} from './PostApproval.js';
import {notifyApprovalRequested} from './ApprovalNotifications.js';

type Json = Record<string, unknown>;

export interface DestinationWrite {
  destination: ResolvedPostDestination;
  postGroupId: string;
  status: 'draft' | 'pending_approval' | 'scheduled' | 'publishing';
  scheduledAt: Date | null;
  queue: QueuePositionValue | null;
  queueSlot: boolean;
  labelIds: string[];
  createdVia: ResolvedComposition['createdVia'];
  legacyMedia?: Json[];
  now?: Date;
}

/**
 * Creates the post of one channel from a resolved destination (TryPost `CreateChannelPost`). A destination with a `queue`
 * position is enqueued on its channel, so the caller holds that channel's lock ({@link postTransaction}). The
 * destination's media ends owned by the new post.
 */
export async function createChannelPost(ctx: PostTx, userId: string | null, workspaceId: string, write: DestinationWrite): Promise<Post> {
  const {tx} = ctx;
  const account = await tx.socialAccount.findFirst({where: {id: write.destination.socialAccountId, workspaceId}});
  if (!account) throw new NotFound('Social channel');
  const queued = write.queue !== null || write.queueSlot;
  const pending = write.status === 'pending_approval';
  const post = await tx.post.create({
    data: {
      workspaceId,
      postGroupId: write.postGroupId,
      userId,
      content: write.destination.content,
      media: [],
      status: write.status,
      scheduleMode: queued ? 'queue' : write.status === 'scheduled' || (pending && write.scheduledAt !== null) ? 'custom' : null,
      createdVia: write.createdVia,
      scheduledAt: write.queue === null ? write.scheduledAt : null,
      socialAccountId: account.id,
      platform: account.platform,
      platformName: account.displayName,
      platformUsername: account.username,
      platformAvatar: account.avatarUrl,
      contentType: write.destination.contentType,
      publishStatus: 'pending',
      meta: metaForChannel(write.destination.meta) as object,
      ...(pending ? {approvalRequestedAt: new Date(), approvalRequestedBy: userId, approvalQueuePosition: write.queue} : {}),
    },
  });
  await syncOwnedMedia(ctx, post, write.destination.media, {errorKey: write.destination.mediaErrorKey, legacyItems: write.legacyMedia});
  await syncReplyMedia(ctx, post, metaForChannel(write.destination.meta), write.destination.mediaErrorKey.replace(/media$/, 'meta'));
  await assertPostMediaPublic(tx, post.id, write.status);
  if (write.labelIds.length > 0) await tx.postLabel.createMany({data: write.labelIds.map(labelId => ({postId: post.id, labelId})), skipDuplicates: true});
  if (write.queue !== null && !pending) await enqueue(tx, account.id, post.id, write.queue, write.now);
  return tx.post.findUniqueOrThrow({where: {id: post.id}});
}

/**
 * Creates one independent post per destination, in one transaction (TryPost `CreatePosts`). Heavy work stays out of the
 * request: publishing is only handed to the publisher after the commit (`PublishDispatch`).
 */
export async function createPosts(
  workspaceId: string,
  userId: string,
  input: Json,
  options: {canManageAccounts?: boolean; legacyMedia?: Json[]; now?: Date; lockWaitMs?: number} = {},
): Promise<PostWithLabels[]> {
  const resolved = await resolveComposition(workspaceId, input, {canManageAccounts: options.canManageAccounts, now: options.now, existingMedia: options.legacyMedia});
  const groupId = randomUUID();
  const channelIds = resolved.destinations.map(destination => destination.socialAccountId);
  const needsLock = resolved.queue !== null || resolved.queueSlot !== null;
  const pending = await requiresApprovalIn(prisma, workspaceId, userId, resolved.status);
  const storedStatus = pending ? 'pending_approval' : resolved.status;

  const created = await postTransaction(
    needsLock ? channelIds : [],
    async ctx => {
      if (resolved.queueSlot !== null) {
        const channel = channelIds.length === 1 ? await loadQueueChannel(ctx.tx, channelIds[0]!, workspaceId) : null;
        if (!channel || !(await isFreeSlot(ctx.tx, channel, resolved.queueSlot, null, options.now))) throw postValidation('queue_slot', 'posts.errors.queue_order_stale');
      }
      const posts: Post[] = [];
      for (const destination of resolved.destinations) {
        const post = await createChannelPost(ctx, userId, workspaceId, {
          destination,
          postGroupId: groupId,
          status: storedStatus,
          // A request to publish now carries no time; a queue request carries none either (the slot is chosen on approval).
          scheduledAt: pending && resolved.status === 'publishing' ? null : (resolved.queueSlot ?? resolved.scheduledAt),
          queue: resolved.queue,
          queueSlot: resolved.queueSlot !== null,
          labelIds: resolved.labelIds,
          createdVia: resolved.createdVia,
          legacyMedia: options.legacyMedia,
          now: options.now,
        });
        posts.push(post);
        if (post.status === 'publishing') ctx.afterCommit(() => dispatchPublish(post));
        ctx.afterCommit(async () => {
          await PostEvents.emit('post.created', post);
          if (post.status === 'scheduled') await PostEvents.emit('post.scheduled', post);
        });
      }
      if (pending) ctx.afterCommit(() => notifyApprovalRequested(posts.map(post => post.id), userId));
      return posts;
    },
    options.lockWaitMs,
  );
  return prisma.post.findMany({where: {id: {in: created.map(post => post.id)}}, include: POST_WITH_LABELS}).then(rows => created.map(post => rows.find(row => row.id === post.id)!));
}
