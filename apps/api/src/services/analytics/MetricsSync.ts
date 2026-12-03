/**
 * Metrics of a publication (TryPost `DispatchPublicationMetrics`, `CollectPublicationMetrics`, `ScheduleInstagramStoryMetrics`;
 * `INV-M 1.5`). A post is read once a day for 30 days; the first read comes an hour after publishing; a read that hits a limit moves
 * to the next of five daily windows; a post the network says is gone is marked deleted; a baseline read that keeps failing makes the
 * publication `unavailable`.
 */
import type {AnalyticsPublication, SocialAccount} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import {PostEvents} from '../posts/PostEvents.js';
import {AnalyticsCollectionError, asCollectionError} from './AnalyticsErrors.js';
import {type ContextResolver, resolveCollectorContext} from './AnalyticsCredentials.js';
import {analyticsDelayMs} from './AnalyticsRateLimits.js';
import {networkOf, resolveAccountKey, toDate, upsertPublication, writePublicationSnapshot} from './AnalyticsStorage.js';
import {collectorFor, isIncludedInAnalytics} from './CollectorRegistry.js';
import {day} from './collectors/common.js';
import {registerCollectors} from './collectors/register.js';
import type {MetricsCollector} from './collectors/types.js';
import {collectorAccountOf, ELIGIBLE_BATCH, forEachEligibleAccount, identityOf} from './FollowerSync.js';
import {FIRST_READ_DELAY_MINUTES, firstReadAt, MAX_METRIC_FAILURES, metricsWindowStart, nextReadWindow, STORY_LIFETIME_HOURS} from './SyncCadence.js';

export const MAX_METRIC_RESCHEDULES = 5;
const MINUTE = 60_000;
const HOUR = 3_600_000;

export interface MetricsDeps {
  now: () => Date;
  context: ContextResolver;
  /** Milliseconds a read waits for the account/app limit; 0 lets it go. */
  delay: (account: {id: string; platform: string}, now: Date) => Promise<number>;
}

export const defaultMetricsDeps = (): MetricsDeps => ({now: () => new Date(), context: account => resolveCollectorContext(account), delay: (account, now) => analyticsDelayMs(account, now)});

export type MetricsOutcome =
  | {status: 'written'; date: string}
  | {status: 'discarded'; reason: string}
  | {status: 'redispatch'; date: string}
  | {status: 'rate-limited'; delayMs: number}
  | {status: 'retry'; retryAt: Date; category: string}
  | {status: 'deleted'; deletedOnNetwork: boolean}
  | {status: 'unavailable'}
  | {status: 'failed'; category: string};

const isStory = (publication: Pick<AnalyticsPublication, 'contentType' | 'network'>): boolean => publication.network === 'instagram' && publication.contentType === 'story';

/** The publication still belongs to the channel that reads it (workspace, network and the network user id). */
function sameIdentity(publication: AnalyticsPublication, account: SocialAccount): boolean {
  return publication.workspaceId === account.workspaceId && publication.network === networkOf(account.platform) && publication.platformUserId === account.platformUserId;
}

/** Marks the publication gone, and the Plunk post too when the network confirmed the deletion (`post.deleted_on_network`). */
export async function markPublicationDeleted(publication: AnalyticsPublication, deletedOnNetwork: boolean): Promise<void> {
  await prisma.analyticsPublication.update({where: {id: publication.id}, data: {availability: 'deleted'}});
  if (!deletedOnNetwork || !publication.postId) return;
  const post = await prisma.post.findUnique({where: {id: publication.postId}, select: {id: true, workspaceId: true, socialAccountId: true, publishStatus: true}});
  if (!post || post.publishStatus !== 'published') return;
  await prisma.post.update({where: {id: post.id}, data: {publishStatus: 'deleted'}});
  await PostEvents.emit('post.deleted_on_network', post);
}

/** A publication found on the network again after being marked gone: available again, and its post is published again. */
export async function restorePublication(publication: AnalyticsPublication): Promise<void> {
  await prisma.analyticsPublication.update({where: {id: publication.id}, data: {availability: 'available', metricFailures: 0}});
  if (!publication.postId) return;
  const post = await prisma.post.findUnique({where: {id: publication.postId}, select: {id: true, workspaceId: true, socialAccountId: true, publishStatus: true}});
  if (!post || post.publishStatus !== 'deleted') return;
  await prisma.post.update({where: {id: post.id}, data: {publishStatus: 'published'}});
  await PostEvents.emit('post.restored', post);
}

/** One read of one publication for one observation day (`CollectPublicationMetrics::handle`). */
export async function collectPublicationMetrics(input: {publicationId: string; date: string; baseline?: boolean; attempt?: number}, deps: MetricsDeps = defaultMetricsDeps()): Promise<MetricsOutcome> {
  registerCollectors();
  const publication = await prisma.analyticsPublication.findUnique({where: {id: input.publicationId}});
  if (!publication || publication.availability !== 'available') return {status: 'discarded', reason: 'not-available'};
  const account = publication.socialAccountId ? await prisma.socialAccount.findUnique({where: {id: publication.socialAccountId}}) : null;
  if (!account || account.status !== 'CONNECTED' || !isIncludedInAnalytics(account.platform) || !sameIdentity(publication, account)) return {status: 'discarded', reason: 'account'};

  const now = deps.now();
  const today = day(now);
  // The observation day passed while the read waited: it is read for today instead.
  if (input.date < today) return {status: 'redispatch', date: today};
  const story = isStory(publication);
  if (story && now.getTime() - publication.providerPublishedAt.getTime() > STORY_LIFETIME_HOURS * HOUR) return {status: 'discarded', reason: 'story-expired'};
  if (!input.baseline && publication.providerPublishedAt < metricsWindowStart(now)) return {status: 'discarded', reason: 'outside-window'};
  const already = await prisma.analyticsPublicationDailySnapshot.findUnique({where: {publicationId_date: {publicationId: publication.id, date: toDate(input.date)}}, select: {id: true}});
  if (already && !story) return {status: 'discarded', reason: 'already-read'};

  const wait = await deps.delay(account, now);
  if (wait > 0) return {status: 'rate-limited', delayMs: wait};
  const collector = collectorFor<MetricsCollector>('metrics', collectorAccountOf(account));
  if (!collector) return {status: 'discarded', reason: 'no-collector'};

  try {
    const context = await deps.context(account);
    const siblingRemoteIds = account.platform === 'YOUTUBE' ? await youtubeSiblings(publication, input.date, now) : undefined;
    const reading = await collector.collect(context, {id: publication.id, remoteId: publication.remoteId, contentType: publication.contentType, providerContentType: publication.providerContentType, providerPublishedAt: publication.providerPublishedAt, providerMetadata: publication.providerMetadata, ...(siblingRemoteIds ? {siblingRemoteIds} : {})}, input.date);
    let target = publication;
    if (reading.resolvedRemoteId && reading.resolvedRemoteId !== publication.remoteId) {
      const merged = await adoptPublicId(publication, reading.resolvedRemoteId);
      if (merged === 'held') return {status: 'failed', category: 'public_id_held'};
      target = merged;
    }
    await writePublicationSnapshot(target.id, input.date, reading, now);
    if (publication.metricFailures > 0) await prisma.analyticsPublication.update({where: {id: publication.id}, data: {metricFailures: 0}});
    return {status: 'written', date: input.date};
  } catch (caught) {
    const error = asCollectionError(caught);
    if (!error) throw caught;
    return handleFailure(publication, error, input, now);
  }
}

/**
 * TikTok reports a post by its publish id until moderation ends. The public video id becomes the publication's id; if discovery already
 * listed that video, the two rows are one: the discovered row takes the Plunk post and its history, and the provisional one goes. A video
 * another Plunk post already holds is refused (`AssignTikTokVideoId`).
 */
async function adoptPublicId(publication: AnalyticsPublication, videoId: string): Promise<AnalyticsPublication | 'held'> {
  const existing = await prisma.analyticsPublication.findUnique({where: {socialAccountKey_remoteId: {socialAccountKey: publication.socialAccountKey, remoteId: videoId}}});
  if (!existing) return prisma.analyticsPublication.update({where: {id: publication.id}, data: {remoteId: videoId}});
  if (existing.id === publication.id) return existing;
  if (existing.postId && existing.postId !== publication.postId) return 'held';
  return prisma.$transaction(async tx => {
    await tx.analyticsPublication.update({where: {id: publication.id}, data: {postId: null}});
    const merged = await tx.analyticsPublication.update({where: {id: existing.id}, data: {postId: publication.postId, origin: 'plunk', contentType: publication.contentType}});
    await tx.analyticsPublicationDailySnapshot.updateMany({where: {publicationId: publication.id, date: {notIn: (await tx.analyticsPublicationDailySnapshot.findMany({where: {publicationId: existing.id}, select: {date: true}})).map(row => row.date)}}, data: {publicationId: existing.id}});
    await tx.analyticsPublication.delete({where: {id: publication.id}});
    return merged;
  });
}

async function handleFailure(publication: AnalyticsPublication, error: AnalyticsCollectionError, input: {date: string; baseline?: boolean; attempt?: number}, now: Date): Promise<MetricsOutcome> {
  // The network confirmed the post is gone: marked deleted under the row, and the Plunk post is marked when it said so.
  if (error.gone || error.deletedOnNetwork) {
    await markPublicationDeleted(publication, error.deletedOnNetwork);
    return {status: 'deleted', deletedOnNetwork: error.deletedOnNetwork};
  }
  const later = error.isTransient || error.category === 'delayed';
  if (later) {
    const attempt = (input.attempt ?? 0) + 1;
    const retryAt = attempt <= MAX_METRIC_RESCHEDULES ? nextReadWindow(now, new Date(`${input.date}T00:00:00Z`), {retryAt: error.retryAt, story: isStory(publication) ? {publishedAt: publication.providerPublishedAt} : undefined}) : null;
    if (retryAt) return {status: 'retry', retryAt, category: error.category};
    return {status: 'failed', category: error.category};
  }
  // A baseline read that cannot be understood three times over makes the publication unavailable; a good read resets the count.
  if (input.baseline && (error.category === 'malformed' || error.category === 'unsupported')) {
    const failures = publication.metricFailures + 1;
    const gone = failures >= MAX_METRIC_FAILURES;
    await prisma.analyticsPublication.update({where: {id: publication.id}, data: {metricFailures: failures, ...(gone ? {availability: 'unavailable'} : {})}});
    if (gone) return {status: 'unavailable'};
  }
  return {status: 'failed', category: error.category};
}

/** Other videos of the channel that still need today's read, so one call reads up to 50 (1 quota unit). */
async function youtubeSiblings(publication: AnalyticsPublication, date: string, now: Date): Promise<string[]> {
  const rows = await prisma.analyticsPublication.findMany({
    where: {socialAccountKey: publication.socialAccountKey, availability: 'available', id: {not: publication.id}, providerPublishedAt: {gte: metricsWindowStart(now), lte: new Date(now.getTime() - FIRST_READ_DELAY_MINUTES * MINUTE)}, snapshots: {none: {date: toDate(date)}}},
    select: {remoteId: true},
    orderBy: {providerPublishedAt: 'desc'},
    take: 49,
  });
  return rows.map(row => row.remoteId);
}

export interface MetricsJob {
  publicationId: string;
  date: string;
  baseline: boolean;
  delayMs: number;
}

/**
 * `DispatchPublicationMetrics` for one account: publications published at least an hour ago that are inside the 30-day window or
 * have no snapshot yet (baseline); stories only within 24 h. Returns the jobs to queue, in id-cursor pages so it never loads a channel.
 */
export async function metricsJobsForAccount(accountId: string, now = new Date(), page = ELIGIBLE_BATCH): Promise<MetricsJob[]> {
  const account = await prisma.socialAccount.findUnique({where: {id: accountId}, select: {id: true, status: true, platform: true}});
  if (!account || account.status !== 'CONNECTED' || !isIncludedInAnalytics(account.platform)) return [];
  const windowStart = metricsWindowStart(now);
  const readyBefore = new Date(now.getTime() - FIRST_READ_DELAY_MINUTES * MINUTE);
  const storyStart = new Date(now.getTime() - STORY_LIFETIME_HOURS * HOUR);
  const jobs: MetricsJob[] = [];
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.analyticsPublication.findMany({
      where: {
        socialAccountId: accountId,
        availability: 'available',
        providerPublishedAt: {lte: readyBefore},
        OR: [{providerPublishedAt: {gte: windowStart}}, {snapshots: {none: {}}}],
      },
      select: {id: true, network: true, contentType: true, providerPublishedAt: true},
      orderBy: {id: 'asc'},
      take: page,
      ...(cursor ? {cursor: {id: cursor}, skip: 1} : {}),
    });
    for (const row of rows) {
      if (isStory(row) && row.providerPublishedAt < storyStart) continue;
      jobs.push({publicationId: row.id, date: day(now), baseline: row.providerPublishedAt < windowStart, delayMs: 0});
    }
    if (rows.length < page) return jobs;
    cursor = rows.at(-1)!.id;
  }
}

/** Visits every eligible account with its metrics jobs. */
export async function dispatchMetrics(enqueue: (job: MetricsJob) => Promise<void>, now = new Date()): Promise<number> {
  let count = 0;
  await forEachEligibleAccount(async account => {
    for (const job of await metricsJobsForAccount(account.id, now)) {
      await enqueue(job);
      count += 1;
    }
  });
  return count;
}

/**
 * Instagram returns a story for 24 hours only, so three reads are scheduled once per story: now, six hours after publishing and thirty
 * minutes before it expires (`ScheduleInstagramStoryMetrics`). Returns the delays in ms from `now`.
 */
export function storyReadDelays(publishedAt: Date, now: Date): number[] {
  const expires = publishedAt.getTime() + STORY_LIFETIME_HOURS * HOUR;
  if (now.getTime() >= expires) return [];
  const later = [publishedAt.getTime() + 6 * HOUR, expires - 30 * MINUTE].filter(at => at > now.getTime()).map(at => at - now.getTime());
  return [0, ...later];
}

/** Posts published through Plunk enter the results as publications of origin `plunk` (TryPost `SyncTryPostPublication`). */
const CONTENT_TYPES: Record<string, string> = {
  instagram_feed: 'image', instagram_reel: 'reel', instagram_story: 'story', facebook_post: 'text', facebook_reel: 'reel', facebook_story: 'story',
  tiktok_video: 'video', tiktok_photo: 'image', youtube_short: 'short', youtube_video: 'video', threads_post: 'text', threads_poll: 'poll', threads_ghost_post: 'text',
  pinterest_pin: 'image', pinterest_video_pin: 'video', pinterest_carousel: 'carousel',
};

export async function syncPublishedPost(postId: string, now = new Date()): Promise<{publicationId: string; firstReadAt: Date} | null> {
  const post = await prisma.post.findUnique({where: {id: postId}, include: {socialAccount: true}});
  if (!post || !post.socialAccount || !post.platformPostId || !post.publishedAt || post.publishStatus !== 'published' || !isIncludedInAnalytics(post.socialAccount.platform)) return null;
  const account = post.socialAccount;
  const accountKey = await resolveAccountKey(account);
  const row = await upsertPublication({
    account: identityOf(account),
    accountKey,
    discovered: {remoteId: post.platformPostId, publishedAt: post.publishedAt, contentType: (CONTENT_TYPES[post.contentType ?? ''] ?? 'unknown') as 'image', permalink: post.platformUrl, excerpt: post.content?.slice(0, 500) ?? null},
    origin: 'plunk',
    postId: post.id,
    now,
  });
  return {publicationId: row.id, firstReadAt: firstReadAt(post.publishedAt, now)};
}
