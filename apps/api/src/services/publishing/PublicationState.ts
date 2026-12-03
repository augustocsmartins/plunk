/**
 * The publication fields of a post and the transitions between them (TryPost `Post::markPublication*`,
 * `writePublication`, `FinalizePostPublication`). `publicationUpdatedAt` is the publication's own clock: the stuck-post
 * recovery reads it so a label edit never hides a stuck publish.
 */
import {type Post, Prisma} from '@plunk/db';
import signale from 'signale';

import {prisma} from '../../database/prisma.js';
import {PostEvents} from '../posts/PostEvents.js';
import type {PostContext} from './PublishCheckpoint.js';

export const CLOSED_PUBLISH_STATUSES = ['published', 'failed', 'rejected', 'deleted', 'pending_review'] as const;
export const FINISHED_PUBLISH_STATUSES = ['published', 'failed', 'rejected', 'deleted'] as const;
const WENT_OUT = ['published', 'deleted'] as const;

type PublishStatus = Post['publishStatus'];
export const isClosed = (status: PublishStatus): boolean => (CLOSED_PUBLISH_STATUSES as readonly string[]).includes(status);
export const isFinished = (status: PublishStatus): boolean => (FINISHED_PUBLISH_STATUSES as readonly string[]).includes(status);
export const wentOut = (status: PublishStatus): boolean => (WENT_OUT as readonly string[]).includes(status);

/** A limit refusal waits in `retrying` until `retryAt`; the sweep dispatches it then. */
export const isWaitingForLimitRetry = (post: Pick<Post, 'publishStatus' | 'retryAt'>, now = new Date()): boolean =>
  post.publishStatus === 'retrying' && post.retryAt !== null && post.retryAt > now;

/** Writes publication attributes with the publication clock (`errorContext: null` clears the column). */
export async function writePublication(
  postId: string,
  attributes: Omit<Prisma.PostUncheckedUpdateInput, 'errorContext' | 'threadReplyIds'> & {errorContext?: PostContext | null; threadReplyIds?: string[] | null},
  db: Pick<Prisma.TransactionClient, 'post'> = prisma,
): Promise<void> {
  const {errorContext, threadReplyIds, ...rest} = attributes;
  const data: Prisma.PostUncheckedUpdateInput = {...rest, publicationUpdatedAt: new Date()};
  if (errorContext !== undefined) data.errorContext = errorContext === null ? Prisma.DbNull : (errorContext as Prisma.InputJsonValue);
  if (threadReplyIds !== undefined) data.threadReplyIds = threadReplyIds === null ? Prisma.DbNull : threadReplyIds;
  await db.post.update({where: {id: postId}, data});
}

export const markPublicationPublishing = (postId: string): Promise<void> => writePublication(postId, {publishStatus: 'publishing', retryAt: null});

export async function markPublicationPublished(post: {id: string; socialAccountId: string | null}, platformPostId: string, platformUrl: string | null, threadReplyIds?: string[]): Promise<void> {
  const now = new Date();
  await writePublication(post.id, {
    publishStatus: 'published',
    platformPostId,
    platformUrl,
    publishedAt: now,
    retryAt: null,
    errorMessage: null,
    errorContext: null,
    ...(threadReplyIds && threadReplyIds.length > 0 ? {threadReplyIds} : {}),
  });
  if (post.socialAccountId) await prisma.socialAccount.updateMany({where: {id: post.socialAccountId}, data: {lastUsedAt: now}});
}

export const markPublicationFailed = (postId: string, errorMessage: string, errorContext: PostContext | null = null): Promise<void> =>
  writePublication(postId, {publishStatus: 'failed', retryAt: null, errorMessage, errorContext, platformPostId: null, platformUrl: null});

export const markPublicationWaitingForLimitRetry = (postId: string, retryAt: Date, errorMessage: string, errorContext: PostContext): Promise<void> =>
  writePublication(postId, {publishStatus: 'retrying', retryAt, errorMessage, errorContext});

export interface SettledPost {
  id: string;
  workspaceId: string;
  socialAccountId: string | null;
  status: string;
  successful: boolean;
}

/** Where the e-mail and webhook notifications of a settled post plug in (TryPost `notify`); nothing is sent until set. */
let settledNotifier: (post: SettledPost) => Promise<void> | void = () => undefined;
export const setSettledNotifier = (next: typeof settledNotifier): void => {
  settledNotifier = next;
};

export const FAILED_NO_CHANNEL_MESSAGE = 'Choose a channel before scheduling or publishing this post.';

/**
 * Settles the post once its publication finished (TryPost `FinalizePostPublication`): published when the network took it,
 * failed when it did not. A post with no channel that is still being sent fails here. Idempotent under the row lock.
 */
export async function finalizePublication(postId: string): Promise<SettledPost | null> {
  const outcome = await prisma.$transaction(async (tx): Promise<SettledPost | null> => {
    await tx.$queryRaw`SELECT "id" FROM "posts" WHERE "id" = ${postId} FOR UPDATE`;
    const post = await tx.post.findUnique({where: {id: postId}});
    if (!post || post.status === 'published' || post.status === 'failed') return null;

    const base = {id: post.id, workspaceId: post.workspaceId, socialAccountId: post.socialAccountId};
    if (post.socialAccountId === null && !isClosed(post.publishStatus)) {
      if (post.status !== 'publishing') return null;
      await writePublication(post.id, {publishStatus: 'failed', retryAt: null, errorMessage: FAILED_NO_CHANNEL_MESSAGE, errorContext: null, platformPostId: null, platformUrl: null}, tx);
      await tx.post.update({where: {id: post.id}, data: {status: 'failed'}});
      return {...base, status: 'failed', successful: false};
    }
    if (!isFinished(post.publishStatus)) return null;

    const successful = wentOut(post.publishStatus);
    await tx.post.update({where: {id: post.id}, data: successful ? {status: 'published', publishedAt: post.publishedAt ?? new Date()} : {status: 'failed'}});
    return {...base, status: successful ? 'published' : 'failed', successful};
  });
  if (outcome !== null) {
    // The post is settled for good once the transaction commits: a notifier that fails (e-mail down) never undoes it.
    await PostEvents.emit(outcome.successful ? 'post.published' : 'post.failed', outcome);
    // A recurring post, published or failed, hands its rule to the next occurrence (idempotent under the post's lock).
    const {scheduleNextOccurrence} = await import('../posts/PostRecurrence.js');
    await scheduleNextOccurrence(outcome.id);
    try {
      await settledNotifier(outcome);
    } catch (error) {
      signale.error('[POST-PUBLISH] Settled-post notification failed', outcome.id, error instanceof Error ? error.name : error);
    }
  }
  return outcome;
}
