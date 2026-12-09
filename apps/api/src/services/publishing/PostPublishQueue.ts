import {type JobsOptions, Queue} from 'bullmq';
import type {RedisOptions} from 'ioredis';
import signale from 'signale';

import type {SocialNetwork} from '@plunk/shared';

import {REDIS_URL} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {parseRedisUrl} from '../../utils/redis.js';
import {setPublishDispatcher} from '../posts/PublishDispatch.js';
import {registerWebhookEvents} from '../webhooks/WebhookEvents.js';
import {registerPostNotifications} from './PostNotifications.js';
import {finalizePublication} from './PublicationState.js';
import {networkOf} from './PublishNetworks.js';

/** One queue per network (`social-<network>`, TryPost's `social-<platform>`): a network's slow or failing API never holds another's posts. */
export const postPublishQueueName = (network: SocialNetwork = 'INSTAGRAM'): string => `social-${network.toLowerCase()}`;
export const POST_PUBLISH_QUEUE = postPublishQueueName('INSTAGRAM');
/** The minute sweep, the stuck-post recovery and the upcoming-connection checks run on one queue of their own, whichever networks are on. */
export const POST_CONTROL_QUEUE = 'social-publish-control';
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

export function createPostPublishQueue(network: SocialNetwork = 'INSTAGRAM'): Queue {
  return new Queue(postPublishQueueName(network), {connection: connection()});
}

export const createPostControlQueue = (): Queue => new Queue(POST_CONTROL_QUEUE, {connection: connection()});

const shared = new Map<string, Queue>();
/** The process-wide producer of a network's publish queue. */
export function sharedPostPublishQueue(network: SocialNetwork = 'INSTAGRAM'): Queue {
  let queue = shared.get(network);
  if (queue === undefined) shared.set(network, (queue = createPostPublishQueue(network)));
  return queue;
}

/** The process-wide producer of the control queue (the sweep hands per-workspace verification jobs to it). */
export function sharedPostControlQueue(): Queue {
  let queue = shared.get(POST_CONTROL_QUEUE);
  if (queue === undefined) shared.set(POST_CONTROL_QUEUE, (queue = createPostControlQueue()));
  return queue;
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
export async function enqueuePostPublish(postId: string, uniqueAttempt = 0, delayMs = 0, queue?: Queue, network: SocialNetwork = 'INSTAGRAM'): Promise<void> {
  await (queue ?? sharedPostPublishQueue(network)).add(POST_PUBLISH_JOB, {postId, uniqueAttempt} satisfies PostPublishJobData, publishJobOptions(uniqueAttempt, postId, delayMs));
}

/** Connects scheduling to publishing: a post written as `publishing` is queued after its transaction commits. */
export function registerPostPublishing(): void {
  setPublishDispatcher(post => startPublish(post.id));
  registerPostNotifications();
  registerWebhookEvents();
}

/** The network of a stored platform, defaulting to Instagram for a value no network claims (the job refuses such a post itself). */
const queueNetwork = (platform: string | null | undefined): SocialNetwork => networkOf(platform ?? '') ?? 'INSTAGRAM';

/** Queues an attempt of a post on its network's queue, read from the post's channel (a delayed retry and a released limit wait use this). */
export async function enqueuePostPublishFor(postId: string, uniqueAttempt = 0, delayMs = 0): Promise<void> {
  const post = await prisma.post.findUnique({where: {id: postId}, select: {socialAccount: {select: {platform: true}}}});
  await enqueuePostPublish(postId, uniqueAttempt, delayMs, undefined, queueNetwork(post?.socialAccount?.platform));
}

/** `PublishPost`: a post with a channel goes to its network's queue, one without is settled at once. */
export async function startPublish(postId: string, enqueue?: (postId: string) => Promise<void>, uniqueAttempt = 0): Promise<void> {
  const post = await prisma.post.findUnique({where: {id: postId}, select: {socialAccountId: true, status: true, socialAccount: {select: {platform: true}}}});
  if (!post) return;
  const send = enqueue ?? ((id: string) => enqueuePostPublish(id, uniqueAttempt, 0, undefined, queueNetwork(post.socialAccount?.platform)));
  if (post.status === 'scheduled') await prisma.post.updateMany({where: {id: postId, status: 'scheduled'}, data: {status: 'publishing'}});
  if (post.socialAccountId === null) {
    await finalizePublication(postId);
    return;
  }
  try {
    await send(postId);
  } catch {
    // `PublishPost::failed()`: the post stays open while its publication is unfinished; a finished one settles.
    await finalizePublication(postId);
    signale.error('[POST-PUBLISH] Could not queue post', postId);
  }
}

/** A manual retry of a failed post: a fresh attempt number, so a finished job of the same post kept for the unique window never swallows it. */
export const startManualRetry = (post: {id: string}): Promise<void> => startPublish(post.id, undefined, Date.now());
