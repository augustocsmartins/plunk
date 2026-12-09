/**
 * Handlers of the `analytics` queue (stage 6, tasks D2 to D5): the daily follower read, the day close, discovery and backfill pages,
 * the daily metrics sweep and the per-publication reads. Each handler is a thin wrapper over the services; retries are explicit
 * delayed jobs on the TryPost ladders, not the queue's own attempts (the queue runs a job once).
 */
import type {AnalyticsJobData} from '@plunk/types';
import type {Job} from 'bullmq';

import {prisma} from '../database/prisma.js';
import {redis} from '../database/redis.js';
import {runExport} from '../services/analytics/InsightsExport.js';
import {collectAccountDaily, finalizeAccountDay, forEachEligibleAccount} from '../services/analytics/FollowerSync.js';
import {collectPublicationMetrics, dispatchMetrics, storyReadDelays, syncPublishedPost} from '../services/analytics/MetricsSync.js';
import {advanceSyncState, dueSyncRuns, type SyncCollector} from '../services/analytics/PublicationSync.js';
import {PostEvents} from '../services/posts/PostEvents.js';
import {analyticsQueue} from '../services/Stage6Queues.js';
import {registerStage6Handler} from './stage6-processors.js';

const DAY = 86_400_000;
const utcDay = (date: Date) => date.toISOString().slice(0, 10);
const KEEP = {removeOnComplete: {age: 3600}, removeOnFail: {age: 86_400}, attempts: 1} as const;

/** A job unique by its id while it waits or has just run. Ids never contain a colon (BullMQ refuses it). */
async function enqueue(data: AnalyticsJobData, id: string, delayMs = 0): Promise<void> {
  await analyticsQueue.add(data.kind, data, {...KEEP, jobId: id, delay: delayMs});
}

/** One run per account and collector at a time (TryPost `WithoutOverlapping`); a held lock skips the run. */
async function exclusive<T>(key: string, ttlSeconds: number, run: () => Promise<T>): Promise<T | null> {
  if ((await redis.set(`analytics:lock:${key}`, '1', 'EX', ttlSeconds, 'NX')) !== 'OK') return null;
  try {
    return await run();
  } finally {
    await redis.del(`analytics:lock:${key}`).catch(() => undefined);
  }
}

const delayFrom = (at: Date, now = new Date()) => Math.max(0, at.getTime() - now.getTime());

export async function runFollowers(job: {socialAccountId: string; attempt?: number}): Promise<unknown> {
  const outcome = await collectAccountDaily(job.socialAccountId, job.attempt ?? 0);
  if (outcome.status === 'retry') {
    const attempt = (job.attempt ?? 0) + 1;
    await enqueue({kind: 'followers', socialAccountId: job.socialAccountId, attempt}, `analytics-followers-${job.socialAccountId}-${utcDay(new Date())}-a${attempt}`, delayFrom(outcome.retryAt));
  }
  return outcome;
}

export async function runSyncPage(kind: 'backfill' | 'discovery', socialAccountId: string): Promise<unknown> {
  const collector: SyncCollector = kind === 'backfill' ? 'publication_backfill' : 'publication_discovery';
  const outcome = await exclusive(`${collector}-${socialAccountId}`, 200, () => advanceSyncState(socialAccountId, collector));
  if (!outcome) return {status: 'locked'};
  const stamp = Date.now();
  for (const publicationId of outcome.newPublicationIds ?? []) await scheduleFirstRead(publicationId);
  if (outcome.next) await enqueue({kind, socialAccountId}, `analytics-${kind}-${socialAccountId}-${stamp}`);
  if (outcome.status === 'retry') await enqueue({kind, socialAccountId}, `analytics-${kind}-${socialAccountId}-${stamp}`, (outcome.retryInSeconds ?? 300) * 1000);
  // The backfill hands over to discovery once it is over.
  if (kind === 'backfill' && outcome.status === 'finished') await enqueue({kind: 'discovery', socialAccountId}, `analytics-discovery-${socialAccountId}-${stamp}`);
  return outcome;
}

/** The first read of a publication that has no snapshot waits an hour after it went out. */
async function scheduleFirstRead(publicationId: string): Promise<void> {
  const row = await prisma.analyticsPublication.findUnique({where: {id: publicationId}, select: {providerPublishedAt: true, network: true, contentType: true}});
  if (!row) return;
  const now = new Date();
  const at = new Date(Math.max(row.providerPublishedAt.getTime() + 3_600_000, now.getTime()));
  const baseline = row.providerPublishedAt.getTime() < now.getTime() - 30 * DAY;
  if (row.network === 'instagram' && row.contentType === 'story') {
    for (const [index, delay] of storyReadDelays(row.providerPublishedAt, now).entries()) {
      await enqueue({kind: 'publication-metrics', publicationId, date: utcDay(new Date(now.getTime() + delay)), baseline: false}, `analytics-story-${publicationId}-${index}`, delay);
    }
    return;
  }
  await enqueue({kind: 'publication-metrics', publicationId, date: utcDay(at), baseline}, `analytics-metrics-${publicationId}-${utcDay(at)}`, delayFrom(at, now));
}

export async function runPublicationMetrics(job: {publicationId: string; date: string; attempt?: number; baseline?: boolean}): Promise<unknown> {
  const outcome = await collectPublicationMetrics(job);
  const base = `analytics-metrics-${job.publicationId}`;
  if (outcome.status === 'redispatch') await enqueue({kind: 'publication-metrics', publicationId: job.publicationId, date: outcome.date, baseline: job.baseline ?? false}, `${base}-${outcome.date}`);
  if (outcome.status === 'rate-limited') await enqueue({kind: 'publication-metrics', publicationId: job.publicationId, date: job.date, baseline: job.baseline ?? false, attempt: job.attempt ?? 0}, `${base}-${job.date}-w${Date.now()}`, outcome.delayMs);
  if (outcome.status === 'retry') {
    const attempt = (job.attempt ?? 0) + 1;
    await enqueue({kind: 'publication-metrics', publicationId: job.publicationId, date: job.date, baseline: job.baseline ?? false, attempt}, `${base}-${job.date}-a${attempt}`, delayFrom(outcome.retryAt));
  }
  return outcome;
}

let registered = false;
let unsubscribe: (() => void) | null = null;

/** Forgets the registration (a test installs its own handlers); the process never needs it. */
export function resetAnalyticsHandlers(): void {
  unsubscribe?.();
  unsubscribe = null;
  registered = false;
}

/** Registers the handlers and the listener that puts a post published through Plunk into the results. Idempotent. */
export function registerAnalyticsHandlers(): void {
  if (registered) return;
  registered = true;
  const queue = 'analytics';
  registerStage6Handler(queue, 'followers-sweep', async () => {
    const date = utcDay(new Date());
    return forEachEligibleAccount(account => enqueue({kind: 'followers', socialAccountId: account.id}, `analytics-followers-${account.id}-${date}`));
  });
  registerStage6Handler(queue, 'followers', async job => runFollowers(job.data as {socialAccountId: string; attempt?: number}));
  registerStage6Handler(queue, 'discovery-sweep', async () => {
    const now = new Date();
    return forEachEligibleAccount(async account => {
      // A channel connected since the last sweep also gets its first follower read here.
      await enqueue({kind: 'followers', socialAccountId: account.id}, `analytics-followers-${account.id}-${utcDay(now)}`);
      for (const collector of await dueSyncRuns(account.id, now)) {
        const kind = collector === 'publication_backfill' ? 'backfill' : 'discovery';
        await enqueue({kind, socialAccountId: account.id}, `analytics-${kind}-${account.id}-${now.getTime()}`);
      }
    });
  });
  registerStage6Handler(queue, 'backfill', async job => runSyncPage('backfill', (job.data as {socialAccountId: string}).socialAccountId));
  registerStage6Handler(queue, 'discovery', async job => runSyncPage('discovery', (job.data as {socialAccountId: string}).socialAccountId));
  registerStage6Handler(queue, 'metrics-sweep', async () => dispatchMetrics(job => enqueue({kind: 'publication-metrics', publicationId: job.publicationId, date: job.date, baseline: job.baseline}, `analytics-metrics-${job.publicationId}-${job.date}`)));
  registerStage6Handler(queue, 'publication-metrics', async job => runPublicationMetrics(job.data as {publicationId: string; date: string; attempt?: number; baseline?: boolean}));
  const close = (daysAgo: number) => async () => {
    const date = utcDay(new Date(Date.now() - daysAgo * DAY));
    return forEachEligibleAccount(account => enqueue({kind: 'finalize', socialAccountId: account.id, date}, `analytics-finalize-${account.id}-${date}`));
  };
  registerStage6Handler(queue, 'day-close', close(0));
  registerStage6Handler(queue, 'recovery-sweep', close(1));
  registerStage6Handler(queue, 'insights-export', async job => runExport((job.data as {exportId: string}).exportId));
  registerStage6Handler(queue, 'finalize', async (job: Job) => finalizeAccountDay((job.data as {socialAccountId: string}).socialAccountId, (job.data as {date: string}).date));

  unsubscribe = PostEvents.subscribe(async event => {
    if (event.type !== 'post.published') return;
    const synced = await syncPublishedPost(event.postId);
    if (synced) await scheduleFirstRead(synced.publicationId);
  });
}
