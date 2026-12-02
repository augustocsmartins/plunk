import type {Post} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import {ConflictError, NotFound} from '../../exceptions/index.js';
import {dispatchPublish} from './PublishDispatch.js';
import {postValidation} from './PostErrors.js';
import {type ErrorCategory} from '../publishing/PublishErrors.js';
import {
  contextOf,
  INSTAGRAM_WORKFLOW,
  instagramCommentIsUnconfirmed,
  instagramWorkflow,
  type PostContext,
  publishedSegments,
  PUBLISH_STEPS,
  publishSteps,
  THREAD_PROGRESS,
} from '../publishing/PublishCheckpoint.js';
import {writePublication} from '../publishing/PublicationState.js';

/** `ErrorCategory::isResumable`: the failure left a remote publish that may still be finishing. */
const RESUMABLE: readonly string[] = ['platform_unavailable', 'timeout', 'token_expired', 'job_failed'] satisfies ErrorCategory[];

export const isRetryable = (post: Pick<Post, 'status' | 'publishStatus' | 'socialAccountId'>): boolean =>
  post.status === 'failed' && post.publishStatus === 'failed' && post.socialAccountId !== null;

/**
 * What a retry keeps of the failed attempt (TryPost `RetryFailedPost::contextForRetry`): the live segments of a thread, always
 * (they are never posted twice), the steps the network already accepted (D5: a retry never publishes twice), and the Instagram
 * container checkpoint only when the failure left it resumable. A confirmed
 * remote failure starts over, and so does a blank checkpoint.
 */
export function contextForRetry(context: PostContext | null): PostContext | null {
  const segments = context?.[THREAD_PROGRESS];
  const threadProgress = Array.isArray(segments) && segments.length > 0 ? segments : null;
  const category = typeof context?.category === 'string' ? context.category : null;
  const workflow = category !== null && RESUMABLE.includes(category) ? instagramWorkflow(context) : null;
  const steps = publishSteps(context);
  const kept: PostContext = {
    ...(threadProgress ? {[THREAD_PROGRESS]: threadProgress} : {}),
    ...(Object.keys(steps).length > 0 ? {[PUBLISH_STEPS]: steps} : {}),
    ...(workflow ? {[INSTAGRAM_WORKFLOW]: workflow} : {}),
  };
  return Object.keys(kept).length > 0 ? kept : null;
}

const sameContext = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export interface RetryOptions {
  /** The user checked Instagram and confirmed the first comment is missing (needed only when its write is unconfirmed). */
  commentChecked?: boolean;
  /** The sender of the next attempt; a fresh attempt number keeps a recent job id of the same post from swallowing it. */
  /** Runs once the post is loaded and before it is locked (a test seam for a change that lands in between). */
  afterLoad?: () => Promise<void>;
  dispatch?: (post: {id: string; workspaceId: string; socialAccountId: string | null}) => Promise<void> | void;
}

export interface RetryResult {
  post: Post & {labels: Array<{labelId: string}>};
  /** Whether the next attempt resumes a publish in flight instead of starting from scratch. */
  resuming: boolean;
}

/**
 * Manual retry of a failed post (TryPost `posts:retry`): only a failed post with a channel; an Instagram comment whose write
 * was never confirmed is refused outright when the post was never published, and otherwise needs the user's confirmation
 * that the comment is really missing. The post goes back to publishing with the checkpoints worth keeping, and one attempt
 * is queued. A post that changed while this ran is left alone.
 */
export async function retryFailedPost(workspaceId: string, postId: string, options: RetryOptions = {}): Promise<RetryResult> {
  const loaded = await prisma.post.findFirst({where: {id: postId, workspaceId}});
  if (!loaded) throw new NotFound('Post');
  if (!isRetryable(loaded)) throw postValidation('post', 'posts.errors.retry_not_failed');

  const previous = loaded.errorContext === null ? null : contextOf(loaded.errorContext);
  const unconfirmed = instagramCommentIsUnconfirmed(previous);
  if (unconfirmed && publishedSegments(previous).length === 0) throw postValidation('post', 'posts.errors.instagram.comment_unconfirmed');
  if (unconfirmed && options.commentChecked !== true) throw postValidation('confirm_comment_checked', 'posts.errors.retry_confirm_comment');

  const retryContext = contextForRetry(previous);
  await options.afterLoad?.();
  const updated = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "posts" WHERE "id" = ${postId} FOR UPDATE`;
    const locked = await tx.post.findUnique({where: {id: postId}});
    if (!locked || !isRetryable(locked) || !sameContext(locked.errorContext, loaded.errorContext)) return null;
    await writePublication(postId, {publishStatus: 'pending', platformPostId: null, platformUrl: null, errorMessage: null, errorContext: retryContext, publishedAt: null, retryAt: null}, tx);
    return tx.post.update({where: {id: postId}, data: {status: 'publishing'}, include: {labels: {select: {labelId: true}}}});
  });
  if (updated === null) throw new ConflictError('The post changed while it was being retried; nothing was retried.', {code: 'posts.errors.retry_changed'});

  await (options.dispatch ?? dispatchPublish)({id: updated.id, workspaceId: updated.workspaceId, socialAccountId: updated.socialAccountId});
  return {post: updated, resuming: retryContext !== null};
}
