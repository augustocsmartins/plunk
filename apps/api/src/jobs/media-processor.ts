import {type Job, type Queue, Worker} from 'bullmq';
import type {RedisOptions} from 'ioredis';
import signale from 'signale';

import {REDIS_URL} from '../app/constants.js';
import {deleteOrphanedMediaFiles} from '../services/media/DeleteMedia.js';
import {
  MEDIA_DELETE_FILES_JOB,
  MEDIA_FILE_BACKOFF_TYPE,
  MEDIA_FILE_JOB_OPTIONS,
  MEDIA_PRUNE_EVERY_MS,
  MEDIA_PRUNE_JOB,
  MEDIA_PRUNE_SCHEDULER_ID,
  MEDIA_QUEUE,
  mediaFileBackoffMs,
} from '../services/media/MediaFileQueue.js';
import {pruneTemporaryUploads} from '../services/media/PruneUploads.js';
import {isS3Enabled} from '../services/S3Service.js';
import {parseRedisUrl} from '../utils/redis.js';

/** Runs the media jobs: file deletion after a delete commits, and the hourly prune of abandoned uploads. */
export async function processMediaJob(job: Pick<Job, 'name' | 'data'>): Promise<unknown> {
  if (job.name === MEDIA_DELETE_FILES_JOB) {
    await deleteOrphanedMediaFiles((job.data as {paths?: string[]}).paths ?? []);
    return null;
  }
  if (job.name === MEDIA_PRUNE_JOB) {
    const result = await pruneTemporaryUploads(new Date());
    if (result.uploads > 0) signale.info(`[MEDIA] Pruned ${result.uploads} abandoned upload(s)`);
    return result;
  }
  throw new Error(`Unknown media job: ${job.name}`);
}

/** The prune runs hourly; a fixed scheduler id lets several worker processes register it without duplicating it. */
export async function syncMediaScheduler(queue: Queue, enabled = isS3Enabled()): Promise<void> {
  if (enabled) {
    await queue.upsertJobScheduler(MEDIA_PRUNE_SCHEDULER_ID, {every: MEDIA_PRUNE_EVERY_MS}, {name: MEDIA_PRUNE_JOB, opts: {removeOnComplete: 20, removeOnFail: 50, attempts: 1}});
  } else {
    await queue.removeJobScheduler(MEDIA_PRUNE_SCHEDULER_ID);
  }
}

export function createMediaWorker(): Worker {
  const connection: RedisOptions = {maxRetriesPerRequest: null, enableReadyCheck: false, ...parseRedisUrl(REDIS_URL)};
  const worker = new Worker(MEDIA_QUEUE, processMediaJob, {
    connection,
    concurrency: 2,
    settings: {
      backoffStrategy: (attemptsMade, type) => (type === MEDIA_FILE_BACKOFF_TYPE ? mediaFileBackoffMs(attemptsMade) : 0),
    },
  });
  worker.on('failed', (job, err) => signale.error(`[MEDIA] Job ${job?.id} (${job?.name}) failed:`, err.name));
  worker.on('error', err => signale.error('[MEDIA] Worker error:', err.name));
  return worker;
}

export {MEDIA_FILE_JOB_OPTIONS};
