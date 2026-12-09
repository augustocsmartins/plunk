/**
 * Queues and fixed-id schedules of stage 6 (plan 2026-12-02-etapa-6, task A2). Every schedule has a fixed job id so several
 * API processes can register the same schedule without duplicating it; each block fills the processor of its own queue
 * ({@link registerStage6Handler}).
 */
import type {AnalyticsJobData, NotificationJobData, RepurposeJobData, RssJobData, WebhookJobData} from '@plunk/types';
import {Queue} from 'bullmq';
import type {RedisOptions} from 'ioredis';

import {
  PUBLICATION_DISCOVERY_INTERVAL_HOURS,
  REDIS_URL,
  RSS_FEEDS_POLL_INTERVAL_MINUTES,
} from '../app/constants.js';
import {parseRedisUrl} from '../utils/redis.js';

const connection: RedisOptions = {maxRetriesPerRequest: null, enableReadyCheck: false, ...parseRedisUrl(REDIS_URL)};

const backoff = (delay: number) => ({type: 'exponential' as const, delay});

/** Metrics and discovery: provider limits are handled inside the jobs, so a failed job retries slowly. */
export const analyticsQueue = new Queue<AnalyticsJobData>('analytics', {
  connection,
  defaultJobOptions: {attempts: 3, backoff: backoff(60_000), removeOnComplete: 100, removeOnFail: 1000},
});
export const rssQueue = new Queue<RssJobData>('rss', {
  connection,
  defaultJobOptions: {attempts: 2, backoff: backoff(30_000), removeOnComplete: 50, removeOnFail: 200},
});
export const repurposeQueue = new Queue<RepurposeJobData>('repurpose', {
  connection,
  defaultJobOptions: {attempts: 2, backoff: backoff(60_000), removeOnComplete: 50, removeOnFail: 200},
});
/** Webhook delivery: 3 tries, 60 s apart (`INV-A 2.1`). */
export const webhooksQueue = new Queue<WebhookJobData>('webhooks', {
  connection,
  defaultJobOptions: {attempts: 3, backoff: {type: 'fixed', delay: 60_000}, removeOnComplete: 500, removeOnFail: 1000},
});
/** Notifications: 3 tries, 10 s apart (`INV-A 2.2`). */
export const notificationsQueue = new Queue<NotificationJobData>('notifications', {
  connection,
  defaultJobOptions: {attempts: 3, backoff: {type: 'fixed', delay: 10_000}, removeOnComplete: 500, removeOnFail: 1000},
});

export const STAGE6_QUEUES = [analyticsQueue, rssQueue, repurposeQueue, webhooksQueue, notificationsQueue] as const;

export interface Stage6Schedule {
  queue: Queue;
  jobName: string;
  jobId: string;
  pattern: string;
  data: object;
}

/** Cron in UTC (`INV-M 1.2`): followers 02:00, metrics 03:00, day close 23:30, recovery 00:30; discovery every N hours. */
export function stage6Schedules(discoveryHours = PUBLICATION_DISCOVERY_INTERVAL_HOURS, rssMinutes = RSS_FEEDS_POLL_INTERVAL_MINUTES): Stage6Schedule[] {
  const sweep = (jobName: string, jobId: string, pattern: string, data: object, queue: Queue): Stage6Schedule => ({queue, jobName, jobId, pattern, data});
  return [
    sweep('followers-sweep', 'analytics-followers-repeatable', '0 2 * * *', {kind: 'followers-sweep'}, analyticsQueue),
    sweep('discovery-sweep', 'analytics-discovery-repeatable', `0 */${discoveryHours} * * *`, {kind: 'discovery-sweep'}, analyticsQueue),
    sweep('metrics-sweep', 'analytics-metrics-repeatable', '0 3 * * *', {kind: 'metrics-sweep'}, analyticsQueue),
    sweep('day-close', 'analytics-day-close-repeatable', '30 23 * * *', {kind: 'day-close'}, analyticsQueue),
    sweep('recovery-sweep', 'analytics-recovery-repeatable', '30 0 * * *', {kind: 'recovery-sweep'}, analyticsQueue),
    // The sweep runs every 5 minutes; each feed is only fetched when its own nextFetchAt (interval RSS_FEEDS_POLL_INTERVAL_MINUTES) is due.
    sweep('poll-sweep', 'rss-poll-repeatable', '*/5 * * * *', {kind: 'poll-sweep', intervalMinutes: rssMinutes}, rssQueue),
    sweep('poll-sweep', 'repurpose-poll-repeatable', '*/5 * * * *', {kind: 'poll-sweep'}, repurposeQueue),
    sweep('retention-sweep', 'webhook-retention-repeatable', '15 4 * * *', {kind: 'retention-sweep'}, webhooksQueue),
    sweep('retention-sweep', 'notification-retention-repeatable', '45 4 * * *', {kind: 'retention-sweep'}, notificationsQueue),
  ];
}

/** Registers every schedule (idempotent: the job id is fixed). */
export async function registerStage6Schedules(schedules = stage6Schedules()): Promise<void> {
  for (const s of schedules) {
    await s.queue.add(s.jobName, s.data, {repeat: {pattern: s.pattern}, jobId: s.jobId});
  }
}

export async function closeStage6Queues(): Promise<void> {
  await Promise.all(STAGE6_QUEUES.map(queue => queue.close()));
}
