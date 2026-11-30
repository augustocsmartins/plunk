import type {Job} from 'bullmq';
import {Queue, Worker} from 'bullmq';
import type {RedisOptions} from 'ioredis';
import signale from 'signale';

import {REDIS_URL} from '../app/constants.js';
import {
  type InstagramSendDeps,
  type InstagramSendResult,
  processInstagramSend,
  recoverInstagramSends,
} from '../services/social/InstagramSendService.js';
import {parseRedisUrl} from '../utils/redis.js';

/**
 * Instagram send worker. Postgres is the source of truth: a job only wakes `processInstagramSend`, which
 * re-checks everything under lock. Jobs run with `attempts: 1` on purpose. A failed job is never retried by
 * BullMQ, because only the database state knows whether a message may leave again.
 */
export const INSTAGRAM_SEND_QUEUE = 'instagram-send';
export const INSTAGRAM_SEND_JOB = 'send';
export const INSTAGRAM_SEND_SWEEP_JOB = 'sweep';
/** Fixed scheduler id so two workers never duplicate the repeatable sweep. */
export const INSTAGRAM_SEND_SWEEP_SCHEDULER_ID = 'instagram-send-sweep';
export const INSTAGRAM_SEND_SWEEP_EVERY_MS = 30_000;
export const INSTAGRAM_SEND_JOB_OPTIONS = {attempts: 1, removeOnComplete: 100, removeOnFail: 200} as const;

export interface InstagramSendJobData {
  operationId: string;
}

/** One job per operation and schedule: a rescheduled operation is not deduplicated against its old job. */
export function instagramSendJobId(operation: {id: string; attempts: number; scheduledFor: Date}): string {
  return `send-${operation.id}-${operation.attempts}-${operation.scheduledFor.getTime()}`;
}

export type InstagramSendProducer = Pick<Queue, 'add'>;

/** Wake the worker for an operation (best effort: the sweep finds it anyway). */
export async function wakeInstagramSend(
  queue: InstagramSendProducer,
  operation: {id: string; attempts: number; scheduledFor: Date},
  now = Date.now(),
): Promise<void> {
  try {
    await queue.add(INSTAGRAM_SEND_JOB, {operationId: operation.id} satisfies InstagramSendJobData, {
      ...INSTAGRAM_SEND_JOB_OPTIONS,
      jobId: instagramSendJobId(operation),
      delay: Math.max(0, operation.scheduledFor.getTime() - now),
    });
  } catch (error) {
    signale.warn('[INSTAGRAM-SEND] Wake failed, the sweep will pick it up', error instanceof Error ? error.name : 'unknown');
  }
}

/** Reservations past their deadline become UNCERTAIN; due operations get a job. Returns how many were queued. */
export async function runInstagramSendSweep(queue: InstagramSendProducer, now = new Date()): Promise<number> {
  const {due} = await recoverInstagramSends(now);
  for (const operation of due) await wakeInstagramSend(queue, operation, now.getTime());
  return due.length;
}

export async function processInstagramSendJob(
  job: Pick<Job, 'name' | 'data'>,
  producer: InstagramSendProducer,
  deps: InstagramSendDeps = {},
): Promise<InstagramSendResult | {queued: number}> {
  if (job.name === INSTAGRAM_SEND_SWEEP_JOB) return {queued: await runInstagramSendSweep(producer)};
  if (job.name !== INSTAGRAM_SEND_JOB) throw new Error(`Unknown Instagram send job: ${job.name}`);

  const {operationId} = job.data as InstagramSendJobData;
  const result = await processInstagramSend(operationId, deps);
  if (result.status === 'rescheduled') {
    await wakeInstagramSend(producer, {...result.operation, scheduledFor: result.nextAttemptAt});
  }
  return result;
}

export function createInstagramSendQueue(): Queue {
  return new Queue(INSTAGRAM_SEND_QUEUE, {connection: connection(), defaultJobOptions: INSTAGRAM_SEND_JOB_OPTIONS});
}

export function createInstagramSendWorker(producer: InstagramSendProducer = createInstagramSendQueue()): Worker {
  const worker = new Worker(INSTAGRAM_SEND_QUEUE, job => processInstagramSendJob(job, producer), {
    connection: connection(),
    concurrency: 4,
  });
  worker.on('failed', (job, err) => signale.error(`[INSTAGRAM-SEND] Job ${job?.id} (${job?.name}) failed:`, err.name));
  worker.on('error', err => signale.error('[INSTAGRAM-SEND] Worker error:', err.name));
  return worker;
}

function connection(): RedisOptions {
  return {maxRetriesPerRequest: null, enableReadyCheck: false, ...parseRedisUrl(REDIS_URL)};
}
