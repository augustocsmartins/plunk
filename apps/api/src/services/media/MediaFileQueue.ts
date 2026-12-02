import {type JobsOptions, Queue} from 'bullmq';
import type {RedisOptions} from 'ioredis';

import {REDIS_URL} from '../../app/constants.js';
import {parseRedisUrl} from '../../utils/redis.js';

export const MEDIA_QUEUE = 'media';
/** Deletes storage objects whose rows are gone (TryPost `DeleteMediaFiles`). */
export const MEDIA_DELETE_FILES_JOB = 'delete-files';
/** Hourly prune of abandoned temporary uploads (TryPost `media:prune-uploads`). */
export const MEDIA_PRUNE_JOB = 'prune-uploads';
export const MEDIA_PRUNE_SCHEDULER_ID = 'media-prune-uploads';
export const MEDIA_PRUNE_EVERY_MS = 60 * 60_000;

/** TryPost retries the file job five times with this backoff, in seconds. */
export const MEDIA_FILE_JOB_ATTEMPTS = 5;
export const MEDIA_FILE_BACKOFF_SECONDS = [10, 60, 300, 900] as const;
export const MEDIA_FILE_BACKOFF_TYPE = 'media-files';

export const mediaFileBackoffMs = (attemptsMade: number): number =>
  (MEDIA_FILE_BACKOFF_SECONDS[Math.min(attemptsMade, MEDIA_FILE_BACKOFF_SECONDS.length) - 1] ?? MEDIA_FILE_BACKOFF_SECONDS[0]) * 1000;

export const MEDIA_FILE_JOB_OPTIONS: JobsOptions = {
  attempts: MEDIA_FILE_JOB_ATTEMPTS,
  backoff: {type: MEDIA_FILE_BACKOFF_TYPE},
  removeOnComplete: 50,
  removeOnFail: 200,
};

const connection = (): RedisOptions => ({maxRetriesPerRequest: null, enableReadyCheck: false, ...parseRedisUrl(REDIS_URL)});

export function createMediaQueue(): Queue {
  return new Queue(MEDIA_QUEUE, {connection: connection()});
}

let shared: Queue | undefined;

/** Queues the deletion of storage objects; callers run it only after their transaction has committed. */
export async function enqueueMediaFileDeletion(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  shared ??= createMediaQueue();
  await shared.add(MEDIA_DELETE_FILES_JOB, {paths}, MEDIA_FILE_JOB_OPTIONS);
}
