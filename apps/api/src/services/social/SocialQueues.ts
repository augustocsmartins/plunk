import {type Job, Queue, Worker} from 'bullmq';
import type {RedisOptions} from 'ioredis';
import signale from 'signale';

import {REDIS_URL} from '../../app/constants.js';
import {
  runSocialAccountMaintenance,
  SOCIAL_ACCOUNT_MAINTENANCE_INTERVAL_MS,
} from '../../jobs/social-account-maintenance.js';
import {
  SOCIAL_WEBHOOK_CLEANUP_EVERY_MS,
  SOCIAL_WEBHOOK_CLEANUP_JOB,
  SOCIAL_WEBHOOK_CLEANUP_SCHEDULER_ID,
  SOCIAL_WEBHOOK_DRAIN_EVERY_MS,
  SOCIAL_WEBHOOK_DRAIN_JOB,
  SOCIAL_WEBHOOK_DRAIN_SCHEDULER_ID,
  SOCIAL_WEBHOOK_QUEUE,
} from '../../jobs/social-webhook-processor.js';
import {parseRedisUrl} from '../../utils/redis.js';

export const SOCIAL_MAINTENANCE_QUEUE = 'social-account-maintenance';
export const SOCIAL_MAINTENANCE_JOB = 'maintain';
export const SOCIAL_MAINTENANCE_SCHEDULER_ID = 'social-account-maintenance';

const connection = (): RedisOptions => ({
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
  ...parseRedisUrl(REDIS_URL),
});

const jobOptions = {removeOnComplete: 20, removeOnFail: 50, attempts: 1};

export function createSocialWebhookQueue(): Queue {
  return new Queue(SOCIAL_WEBHOOK_QUEUE, {connection: connection(), defaultJobOptions: jobOptions});
}

export function createSocialMaintenanceQueue(): Queue {
  return new Queue(SOCIAL_MAINTENANCE_QUEUE, {connection: connection(), defaultJobOptions: jobOptions});
}

export async function processSocialMaintenanceJob(job: Pick<Job, 'name'>): Promise<void> {
  if (job.name !== SOCIAL_MAINTENANCE_JOB) throw new Error(`Unknown social maintenance job: ${job.name}`);
  await runSocialAccountMaintenance();
}

/** Own worker so a slow Graph sweep never delays webhook fan-out. */
export function createSocialMaintenanceWorker(): Worker {
  const worker = new Worker(SOCIAL_MAINTENANCE_QUEUE, processSocialMaintenanceJob, {
    connection: connection(),
    concurrency: 1,
  });
  worker.on('failed', (job, err) => signale.error(`[SOCIAL-MAINTENANCE] Job ${job?.id} failed:`, err.name));
  worker.on('error', err => signale.error('[SOCIAL-MAINTENANCE] Worker error:', err.name));
  return worker;
}

/**
 * Idempotent: fixed scheduler ids make any number of workers converge on the same three
 * repeatable jobs. When Instagram is disabled the schedulers are removed; pending rows stay
 * in Postgres and are picked up again after re-enabling.
 */
export async function syncSocialSchedulers(
  enabled: boolean,
  webhookQueue: Queue,
  maintenanceQueue: Queue,
): Promise<void> {
  if (!enabled) {
    await webhookQueue.removeJobScheduler(SOCIAL_WEBHOOK_DRAIN_SCHEDULER_ID);
    await webhookQueue.removeJobScheduler(SOCIAL_WEBHOOK_CLEANUP_SCHEDULER_ID);
    await maintenanceQueue.removeJobScheduler(SOCIAL_MAINTENANCE_SCHEDULER_ID);
    return;
  }
  await webhookQueue.upsertJobScheduler(
    SOCIAL_WEBHOOK_DRAIN_SCHEDULER_ID,
    {every: SOCIAL_WEBHOOK_DRAIN_EVERY_MS},
    {name: SOCIAL_WEBHOOK_DRAIN_JOB},
  );
  await webhookQueue.upsertJobScheduler(
    SOCIAL_WEBHOOK_CLEANUP_SCHEDULER_ID,
    {every: SOCIAL_WEBHOOK_CLEANUP_EVERY_MS},
    {name: SOCIAL_WEBHOOK_CLEANUP_JOB},
  );
  await maintenanceQueue.upsertJobScheduler(
    SOCIAL_MAINTENANCE_SCHEDULER_ID,
    {every: SOCIAL_ACCOUNT_MAINTENANCE_INTERVAL_MS},
    {name: SOCIAL_MAINTENANCE_JOB},
  );
}
