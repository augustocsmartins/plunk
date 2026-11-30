import {type Job, Queue, Worker} from 'bullmq';
import type {RedisOptions} from 'ioredis';
import signale from 'signale';

import {REDIS_URL} from '../../app/constants.js';
import {
  INSTAGRAM_RECONCILIATION_EVERY_MS,
  INSTAGRAM_RECONCILIATION_SCHEDULER_ID,
  INSTAGRAM_RECONCILIATION_SWEEP_JOB,
} from '../../jobs/instagram-reconciliation.js';
import {
  INSTAGRAM_SEND_SWEEP_EVERY_MS,
  INSTAGRAM_SEND_SWEEP_JOB,
  INSTAGRAM_SEND_SWEEP_SCHEDULER_ID,
} from '../../jobs/instagram-send-processor.js';
import {
  runSocialAccountMaintenance,
  SOCIAL_ACCOUNT_MAINTENANCE_INTERVAL_MS,
} from '../../jobs/social-account-maintenance.js';
import {
  INSTAGRAM_WORKFLOW_SWEEP_EVERY_MS,
  INSTAGRAM_WORKFLOW_SWEEP_JOB,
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

/** Fixed ids let worker processes register the same schedules concurrently. */
export async function syncSocialSchedulers(
  enabled: boolean,
  webhookQueue: Queue,
  maintenanceQueue: Queue,
  sendQueue?: Queue,
  reconciliationQueue?: Queue,
): Promise<void> {
  const schedules = [
    {queue: webhookQueue, id: SOCIAL_WEBHOOK_DRAIN_SCHEDULER_ID, name: SOCIAL_WEBHOOK_DRAIN_JOB, every: SOCIAL_WEBHOOK_DRAIN_EVERY_MS},
    {queue: webhookQueue, id: SOCIAL_WEBHOOK_CLEANUP_SCHEDULER_ID, name: SOCIAL_WEBHOOK_CLEANUP_JOB, every: SOCIAL_WEBHOOK_CLEANUP_EVERY_MS},
    {queue: maintenanceQueue, id: SOCIAL_MAINTENANCE_SCHEDULER_ID, name: SOCIAL_MAINTENANCE_JOB, every: SOCIAL_ACCOUNT_MAINTENANCE_INTERVAL_MS},
  ];
  if (sendQueue && reconciliationQueue) {
    schedules.push(
      {queue: sendQueue, id: INSTAGRAM_SEND_SWEEP_SCHEDULER_ID, name: INSTAGRAM_SEND_SWEEP_JOB, every: INSTAGRAM_SEND_SWEEP_EVERY_MS},
      {queue: reconciliationQueue, id: INSTAGRAM_RECONCILIATION_SCHEDULER_ID, name: INSTAGRAM_RECONCILIATION_SWEEP_JOB, every: INSTAGRAM_RECONCILIATION_EVERY_MS},
      {queue: webhookQueue, id: INSTAGRAM_WORKFLOW_SWEEP_JOB, name: INSTAGRAM_WORKFLOW_SWEEP_JOB, every: INSTAGRAM_WORKFLOW_SWEEP_EVERY_MS},
    );
  }
  await Promise.all(schedules.map(({queue, id, name, every}) => enabled
    ? queue.upsertJobScheduler(id, {every}, {name, opts: jobOptions})
    : queue.removeJobScheduler(id)));
}
