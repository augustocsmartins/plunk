import {type JobsOptions, Queue} from 'bullmq';
import type {RedisOptions} from 'ioredis';
import signale from 'signale';

import {REDIS_URL} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {parseRedisUrl} from '../../utils/redis.js';
import {setPublishDispatcher} from '../posts/PublishDispatch.js';
import {registerPostNotifications} from './PostNotifications.js';
import {finalizePublication} from './PublicationState.js';

/** One queue per network in TryPost (`social-<platform>`); Instagram is the only network that publishes in this stage. */
export const POST_PUBLISH_QUEUE = 'social-instagram';
export const POST_PUBLISH_JOB = 'publish';
/** Every minute: due scheduled posts are claimed and handed to the queue, due limit retries are released (`posts:process-scheduled`). */
export const POST_SWEEP_JOB = 'sweep-scheduled';
export const POST_SWEEP_SCHEDULER_ID = 'post-publish-sweep';
export const POST_SWEEP_EVERY_MS = 60_000;
/** Every 30 minutes: a post stuck in publishing for more than an hour is failed (`social:recover-stuck-posts`). */
export const POST_RECOVER_JOB = 'recover-stuck';
export const POST_RECOVER_SCHEDULER_ID = 'post-publish-recover';
export const POST_RECOVER_EVERY_MS = 30 * 60_000;

/** TryPost: a job is unique for 960 s per `<post>:<attempt>`, and may run for 900 s. */
export const UNIQUE_FOR_MS = 960_000;
export const JOB_TIMEOUT_MS = 900_000;
/** The platform-unavailable policy: six retries ten minutes apart. */
export const MAX_PLATFORM_UNAVAILABLE_RETRIES = 6;
export const DEFAULT_RETRY_DELAY_SECONDS = 600;

export interface PostPublishJobData {
  postId: string;
  uniqueAttempt: number;
}

/** BullMQ forbids `:` in a custom id, so the unique id `<post>:<attempt>` of TryPost is `<post>.<attempt>`. */
export const publishJobId = (postId: string, uniqueAttempt: number): string => `${postId}.${uniqueAttempt}`;

const connection = (): RedisOptions => ({maxRetriesPerRequest: null, enableReadyCheck: false, ...parseRedisUrl(REDIS_URL)});

export function createPostPublishQueue(): Queue {
  return new Queue(POST_PUBLISH_QUEUE, {connection: connection()});
}

let shared: Queue | undefined;
/** The process-wide producer of the publish queue (the sweep hands per-workspace jobs to it). */
export function sharedPostPublishQueue(): Queue {
  shared ??= createPostPublishQueue();
  return shared;
}

export const publishJobOptions = (uniqueAttempt: number, postId: string, delayMs = 0): JobsOptions => ({
  jobId: publishJobId(postId, uniqueAttempt),
  delay: delayMs,
  attempts: 1,
  removeOnComplete: {age: UNIQUE_FOR_MS / 1000},
  removeOnFail: {age: UNIQUE_FOR_MS / 1000},
});

/**
 * Hands a post to the publish worker. The job id is `<post>.<attempt>`, so a second dispatch of the same attempt is
 * dropped while the first is queued or recent (TryPost `ShouldBeUnique`).
 */
export async function enqueuePostPublish(postId: string, uniqueAttempt = 0, delayMs = 0, queue?: Queue): Promise<void> {
  shared ??= createPostPublishQueue();
  await (queue ?? shared).add(POST_PUBLISH_JOB, {postId, uniqueAttempt} satisfies PostPublishJobData, publishJobOptions(uniqueAttempt, postId, delayMs));
}

/** Connects scheduling to publishing: a post written as `publishing` is queued after its transaction commits. */
export function registerPostPublishing(): void {
  setPublishDispatcher(post => startPublish(post.id));
  registerPostNotifications();
}

/** `PublishPost`: a post with a channel goes to the queue, one without is settled at once. */
export async function startPublish(postId: string, enqueue: (postId: string) => Promise<void> = id => enqueuePostPublish(id)): Promise<void> {
  const post = await prisma.post.findUnique({where: {id: postId}, select: {socialAccountId: true, status: true}});
  if (!post) return;
  if (post.status === 'scheduled') await prisma.post.updateMany({where: {id: postId, status: 'scheduled'}, data: {status: 'publishing'}});
  if (post.socialAccountId === null) {
    await finalizePublication(postId);
    return;
  }
  try {
    await enqueue(postId);
  } catch {
    // `PublishPost::failed()`: the post stays open while its publication is unfinished; a finished one settles.
    await finalizePublication(postId);
    signale.error('[POST-PUBLISH] Could not queue post', postId);
  }
}

/** A manual retry of a failed post: a fresh attempt number, so a finished job of the same post kept for the unique window never swallows it. */
export const startManualRetry = (post: {id: string}): Promise<void> => startPublish(post.id, id => enqueuePostPublish(id, Date.now()));
