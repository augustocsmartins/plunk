import {type JobsOptions, Queue} from 'bullmq';
import type {RedisOptions} from 'ioredis';

import {REDIS_URL} from '../../app/constants.js';
import {parseRedisUrl} from '../../utils/redis.js';
import {mediaSourceSettings} from './sources/MediaSources.js';

/** TryPost's `media-imports` queue: downloads from the media sources and the export of Canva designs. */
export const MEDIA_IMPORT_QUEUE = 'media-imports';
export const MEDIA_IMPORT_JOB = 'import-remote';
export const CANVA_EXPORT_JOB = 'export-canva';
/** Seconds a job may run before the worker gives up on it (`MEDIA_IMPORT_TIMEOUT_SECONDS`). */
export const importTimeoutSeconds = (env: NodeJS.ProcessEnv = process.env): number => mediaSourceSettings(env).importTimeoutSeconds;

const jobOptions = (importId: string): JobsOptions => ({jobId: importId, attempts: 1, removeOnComplete: 100, removeOnFail: 200});

const connection = (): RedisOptions => ({maxRetriesPerRequest: null, enableReadyCheck: false, ...parseRedisUrl(REDIS_URL)});

export function createMediaImportQueue(): Queue {
  return new Queue(MEDIA_IMPORT_QUEUE, {connection: connection()});
}

let shared: Queue | undefined;

/** Queues a sealed job (one try: a failed import is shown on its tile and retried by the user). */
export async function enqueueMediaImport(name: string, sealed: string, importId: string): Promise<void> {
  shared ??= createMediaImportQueue();
  await shared.add(name, {sealed}, jobOptions(importId));
}
