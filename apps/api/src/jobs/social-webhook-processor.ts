import type {Job} from 'bullmq';
import {Worker} from 'bullmq';
import type {RedisOptions} from 'ioredis';
import signale from 'signale';

import {REDIS_URL} from '../app/constants.js';
import {InstagramDeliveryService} from '../services/social/InstagramDeliveryService.js';
import {InstagramWebhookService} from '../services/social/InstagramWebhookService.js';
import {sweepInstagramWorkflows} from '../services/social/InstagramWorkflowSignals.js';
import {parseRedisUrl} from '../utils/redis.js';

/**
 * Social webhook worker. Postgres is the source of truth for pending reception rows, so a
 * lost or restarted queue only delays the fan-out: the next drain picks everything up.
 */
export const SOCIAL_WEBHOOK_QUEUE = 'social-webhook';
export const SOCIAL_WEBHOOK_DRAIN_JOB = 'drain';
export const SOCIAL_WEBHOOK_CLEANUP_JOB = 'cleanup';
/** Fixed scheduler ids so two workers never duplicate the repeatable jobs. */
export const SOCIAL_WEBHOOK_DRAIN_SCHEDULER_ID = 'social-webhook-drain';
export const SOCIAL_WEBHOOK_CLEANUP_SCHEDULER_ID = 'social-webhook-cleanup';
export const INSTAGRAM_WORKFLOW_SWEEP_JOB = 'instagram-workflow-sweep';
export const INSTAGRAM_WORKFLOW_SWEEP_EVERY_MS = 10_000;
export const SOCIAL_WEBHOOK_DRAIN_EVERY_MS = 30_000;
export const SOCIAL_WEBHOOK_CLEANUP_EVERY_MS = 6 * 60 * 60 * 1000;

export async function processSocialWebhookJob(job: Pick<Job, 'name'>): Promise<{handled: number}> {
  if (job.name === SOCIAL_WEBHOOK_DRAIN_JOB) {
    const ingress = await InstagramWebhookService.drain();
    const deliveries = await InstagramDeliveryService.drain();
    return {handled: ingress + deliveries};
  }
  if (job.name === INSTAGRAM_WORKFLOW_SWEEP_JOB) {
    const {started, signals} = await sweepInstagramWorkflows();
    return {handled: started + signals};
  }
  if (job.name === SOCIAL_WEBHOOK_CLEANUP_JOB) {
    return {handled: await InstagramWebhookService.cleanup()};
  }
  throw new Error(`Unknown social webhook job: ${job.name}`);
}

export function createSocialWebhookWorker(): Worker {
  const connection: RedisOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    ...parseRedisUrl(REDIS_URL),
  };

  const worker = new Worker(SOCIAL_WEBHOOK_QUEUE, processSocialWebhookJob, {connection, concurrency: 1});

  worker.on('failed', (job, err) => {
    signale.error(`[SOCIAL-WEBHOOK] Job ${job?.id} (${job?.name}) failed:`, err.name);
  });
  worker.on('error', err => {
    signale.error('[SOCIAL-WEBHOOK] Worker error:', err.name);
  });

  return worker;
}
