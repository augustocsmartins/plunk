/**
 * The minute sweep and the stuck-post recovery of publishing (TryPost `posts:process-scheduled` and
 * `social:recover-stuck-posts`). A scheduled post that is due is claimed with a conditional update (one winner even with
 * several workers), then handed to the publish queue.
 */
import type {Job, Queue} from 'bullmq';
import signale from 'signale';

import {prisma} from '../database/prisma.js';
import {
  POST_RECOVER_EVERY_MS,
  POST_RECOVER_JOB,
  POST_RECOVER_SCHEDULER_ID,
  POST_SWEEP_EVERY_MS,
  POST_SWEEP_JOB,
  POST_SWEEP_SCHEDULER_ID,
  startPublish,
} from '../services/publishing/PostPublishQueue.js';
import {enqueuePostPublishFor, sharedPostControlQueue} from '../services/publishing/PostPublishQueue.js';
import {finalizePublication, isFinished, writePublication} from '../services/publishing/PublicationState.js';
import {COMMENT_UNCONFIRMED_MESSAGE} from '../services/publishing/InstagramErrors.js';
import {contextOf, instagramCommentIsUnconfirmed, limitRetriesSoFar, UNIQUE_ATTEMPT_OFFSET} from '../services/publishing/PublishCheckpoint.js';

import {sweepTikTokVideoIds, TIKTOK_VIDEO_ID_SWEEP_EVERY_MS, TIKTOK_VIDEO_ID_SWEEP_JOB, TIKTOK_VIDEO_ID_SWEEP_SCHEDULER_ID} from './tiktok-video-id.js';
import {
  checkUpcomingPostConnections,
  enqueueUpcomingVerification,
  UPCOMING_SWEEP_EVERY_MS,
  UPCOMING_SWEEP_JOB,
  UPCOMING_SWEEP_SCHEDULER_ID,
  UPCOMING_VERIFY_JOB,
  verifyUpcomingPostConnections,
} from './upcoming-post-connections.js';

const BATCH = 200;
const MAX_BATCHES = 25;
export const STUCK_AFTER_MS = 60 * 60_000;
export const PUBLISHING_TIMED_OUT_MESSAGE = 'Publishing timed out. Please try again.';

export interface SweepDeps {
  now: () => Date;
  /** Hands a claimed post to the publisher (`PublishPost`). */
  start: (postId: string) => Promise<void>;
  /** Queues a released limit retry under the scheduler's own attempt number, on the queue of the post's network. */
  enqueueRetry: (postId: string, uniqueAttempt: number) => Promise<void>;
}

export const defaultSweepDeps = (): SweepDeps => ({
  now: () => new Date(),
  start: postId => startPublish(postId),
  enqueueRetry: (postId, uniqueAttempt) => enqueuePostPublishFor(postId, uniqueAttempt),
});

/** Claims every scheduled post that is due and starts it. Returns how many this run claimed. */
export async function claimDueScheduledPosts(deps: SweepDeps = defaultSweepDeps()): Promise<number> {
  let claimed = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const due = await prisma.post.findMany({
      where: {status: 'scheduled', scheduledAt: {lte: deps.now()}},
      orderBy: [{scheduledAt: 'asc'}, {id: 'asc'}],
      take: BATCH,
      select: {id: true},
    });
    if (due.length === 0) break;
    for (const {id} of due) {
      try {
        const {count} = await prisma.post.updateMany({where: {id, status: 'scheduled'}, data: {status: 'publishing'}});
        if (count === 1) {
          claimed++;
          await deps.start(id);
        }
      } catch (error) {
        signale.error('[POST-PUBLISH] Could not start scheduled post', id, error instanceof Error ? error.name : error);
      }
    }
    if (due.length < BATCH) break;
  }
  return claimed;
}

/** A post that waited for a network limit and is due: the wait is released once, and the post is queued again. */
export async function releaseDueLimitRetries(deps: SweepDeps = defaultSweepDeps()): Promise<number> {
  let released = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const due = await prisma.post.findMany({
      where: {publishStatus: 'retrying', retryAt: {not: null, lte: deps.now()}},
      orderBy: [{retryAt: 'asc'}, {id: 'asc'}],
      take: BATCH,
      select: {id: true, errorContext: true},
    });
    if (due.length === 0) break;
    for (const post of due) {
      try {
        const {count} = await prisma.post.updateMany({
          where: {id: post.id, publishStatus: 'retrying', retryAt: {not: null, lte: deps.now()}},
          data: {retryAt: null, publicationUpdatedAt: deps.now()},
        });
        if (count === 1) {
          released++;
          await deps.enqueueRetry(post.id, UNIQUE_ATTEMPT_OFFSET + limitRetriesSoFar(contextOf(post.errorContext)));
        }
      } catch (error) {
        signale.error('[POST-PUBLISH] Could not release limit retry', post.id, error instanceof Error ? error.name : error);
      }
    }
    if (due.length < BATCH) break;
  }
  return released;
}

/**
 * Posts stuck in `publishing` for over an hour: a target nobody is working on any more (no wait for a limit, no live
 * delayed retry: those keep the publication clock fresh) fails as timed out, then the post settles.
 */
export async function recoverStuckPosts(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - STUCK_AFTER_MS);
  let recovered = 0;
  let cursor: string | undefined;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const posts = await prisma.post.findMany({
      where: {status: 'publishing', updatedAt: {lte: cutoff}},
      orderBy: {id: 'asc'},
      take: BATCH,
      ...(cursor ? {cursor: {id: cursor}, skip: 1} : {}),
    });
    if (posts.length === 0) break;
    cursor = posts[posts.length - 1]!.id;
    for (const post of posts) {
      const clock = post.publicationUpdatedAt ?? post.updatedAt;
      const inFlight = !isFinished(post.publishStatus) && post.publishStatus !== 'pending_review';
      const stale = inFlight && post.retryAt === null && clock <= cutoff;
      if (stale) {
        const context = contextOf(post.errorContext);
        await writePublication(post.id, {
          publishStatus: 'failed',
          errorMessage: instagramCommentIsUnconfirmed(context) ? COMMENT_UNCONFIRMED_MESSAGE : PUBLISHING_TIMED_OUT_MESSAGE,
          errorContext: {...context, category: 'timeout', failed_at: now.toISOString()},
        });
        recovered++;
      }
      // A delayed retry keeps the post `retrying` with a fresh clock: do not settle it while that work is live.
      if (stale || isFinished(post.publishStatus)) await finalizePublication(post.id);
    }
    if (posts.length < BATCH) break;
  }
  return recovered;
}

export async function processPostPublishSchedule(job: Pick<Job, 'name'> & {data?: unknown}): Promise<unknown> {
  if (job.name === POST_SWEEP_JOB) {
    const claimed = await claimDueScheduledPosts();
    const released = await releaseDueLimitRetries();
    return {claimed, released};
  }
  if (job.name === POST_RECOVER_JOB) return {recovered: await recoverStuckPosts()};
  if (job.name === TIKTOK_VIDEO_ID_SWEEP_JOB) return {queued: await sweepTikTokVideoIds()};
  if (job.name === UPCOMING_SWEEP_JOB) return {workspaces: await checkUpcomingPostConnections(enqueueUpcomingVerification(sharedPostControlQueue()))};
  if (job.name === UPCOMING_VERIFY_JOB) {
    const workspaceId = (job.data as {workspaceId?: unknown} | undefined)?.workspaceId;
    if (typeof workspaceId !== 'string') throw new Error('The verification job has no workspace');
    await verifyUpcomingPostConnections(workspaceId);
    return {workspaceId};
  }
  throw new Error(`Unknown post publish job: ${job.name}`);
}

/** Fixed scheduler ids let several worker processes register the same schedules without duplicating them. */
export async function syncPostPublishSchedulers(queue: Queue, enabled: boolean): Promise<void> {
  const options = {removeOnComplete: 20, removeOnFail: 50, attempts: 1};
  const schedules = [
    {id: POST_SWEEP_SCHEDULER_ID, name: POST_SWEEP_JOB, every: POST_SWEEP_EVERY_MS},
    {id: POST_RECOVER_SCHEDULER_ID, name: POST_RECOVER_JOB, every: POST_RECOVER_EVERY_MS},
    {id: UPCOMING_SWEEP_SCHEDULER_ID, name: UPCOMING_SWEEP_JOB, every: UPCOMING_SWEEP_EVERY_MS},
    {id: TIKTOK_VIDEO_ID_SWEEP_SCHEDULER_ID, name: TIKTOK_VIDEO_ID_SWEEP_JOB, every: TIKTOK_VIDEO_ID_SWEEP_EVERY_MS},
  ];
  await Promise.all(schedules.map(({id, name, every}) => (enabled ? queue.upsertJobScheduler(id, {every}, {name, opts: options}) : queue.removeJobScheduler(id))));
}
