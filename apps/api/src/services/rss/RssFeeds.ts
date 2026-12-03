/**
 * Feeds and collections of a workspace (TryPost `AddRssFeed`, `UpdateRssFeed`, `DeleteRssFeed`, `RequestRssFeedRefresh`, `RecordRssFeedFetch`,
 * collection actions). A feed is never published by itself: its items become ideas (see `RssItems.ts`).
 */
import {Prisma, type RssFeed, type RssFeedCollection} from '@plunk/db';
import {isUuid} from '@plunk/shared';
import type {RssFeedCollectionDto, RssFeedDto, RssFeedFormat} from '@plunk/types';

import {
  RSS_FEEDS_MAX_BACKOFF_MINUTES,
  RSS_FEEDS_MAX_PER_WORKSPACE,
  RSS_FEEDS_POLL_INTERVAL_MINUTES,
  RSS_FEEDS_REFRESH_COOLDOWN_MINUTES,
} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {withMediaDeletion} from '../media/DeleteMedia.js';
import {rssQueue} from '../Stage6Queues.js';
import {fetchFeed, RssFeedFetchError, type RssFetchErrorKey} from './RssFeedFetcher.js';
import {rssFeedUrlHash} from './RssFeedUrl.js';
import {normalizeUrl} from './SafeFetch.js';
import {rssValidation} from './RssMessages.js';
import {syncFeedItems} from './SyncFeedItems.js';

const POLL_LEASE_MINUTES = 30;
const POLL_CHUNK = 200;
const MAX_FAILURES = 32767;
const MINUTE = 60_000;

export const feedTitle = (feed: Pick<RssFeed, 'title' | 'customTitle'>): string => feed.customTitle ?? feed.title;

export const toFeedDto = (feed: RssFeed): RssFeedDto => ({
  id: feed.id,
  rss_feed_collection_id: feed.collectionId,
  url: feed.url,
  format: feed.format as RssFeedFormat,
  title: feedTitle(feed),
  custom_title: feed.customTitle,
  site_url: feed.siteUrl,
  icon_url: feed.iconUrl,
  last_fetched_at: feed.lastFetchedAt?.toISOString() ?? null,
  last_succeeded_at: feed.lastSucceededAt?.toISOString() ?? null,
  last_error: feed.lastError,
  consecutive_failures: feed.consecutiveFailures,
  created_at: feed.createdAt.toISOString(),
});

export const toCollectionDto = (collection: RssFeedCollection, feedsCount: number): RssFeedCollectionDto => ({id: collection.id, name: collection.name, feeds_count: feedsCount});

export async function findFeed(workspaceId: string, feedId: string): Promise<RssFeed> {
  const feed = isUuid(feedId) ? await prisma.rssFeed.findFirst({where: {id: feedId, workspaceId}}) : null;
  if (!feed) throw new NotFound('RSS feed');
  return feed;
}

export async function findCollection(workspaceId: string, collectionId: string): Promise<RssFeedCollection> {
  const collection = isUuid(collectionId) ? await prisma.rssFeedCollection.findFirst({where: {id: collectionId, workspaceId}}) : null;
  if (!collection) throw new NotFound('RSS feed collection');
  return collection;
}

async function assertCollection(workspaceId: string, collectionId: string | null | undefined): Promise<string | null> {
  if (collectionId === null || collectionId === undefined) return null;
  if (!isUuid(collectionId) || !(await prisma.rssFeedCollection.findFirst({where: {id: collectionId, workspaceId}, select: {id: true}}))) throw rssValidation('rss_feed_collection_id', 'collection_invalid');
  return collectionId;
}

/** `RecordRssFeedFetch::success`: the next fetch is one interval away. */
export async function recordFetchSuccess(feedId: string): Promise<void> {
  const now = new Date();
  await prisma.rssFeed.updateMany({where: {id: feedId}, data: {lastFetchedAt: now, lastSucceededAt: now, consecutiveFailures: 0, lastError: null, nextFetchAt: new Date(now.getTime() + RSS_FEEDS_POLL_INTERVAL_MINUTES * MINUTE)}});
}

/** `RecordRssFeedFetch::failure`: the wait doubles with each failure in a row (8, 16, 32 h...) up to the longest backoff. */
export async function recordFetchFailure(feedId: string, errorKey: string): Promise<void> {
  const feed = await prisma.rssFeed.findUnique({where: {id: feedId}, select: {consecutiveFailures: true}});
  if (!feed) return;
  const now = new Date();
  const failures = feed.consecutiveFailures + 1;
  const delay = Math.min(RSS_FEEDS_POLL_INTERVAL_MINUTES * 2 ** Math.min(failures - 1, 16), RSS_FEEDS_MAX_BACKOFF_MINUTES);
  await prisma.rssFeed.update({where: {id: feedId}, data: {lastFetchedAt: now, consecutiveFailures: Math.min(failures, MAX_FAILURES), lastError: errorKey, nextFetchAt: new Date(now.getTime() + delay * MINUTE)}});
}

const limitReached = () => rssValidation('url', 'limit_reached', {max: RSS_FEEDS_MAX_PER_WORKSPACE});

/** `AddRssFeed`: refuses a known spelling before any request, fetches (discovering the feed of a site), refuses what the fetch resolved to, then stores under the limit. */
export async function addFeed(workspaceId: string, input: {url?: unknown; rss_feed_collection_id?: unknown}): Promise<RssFeed> {
  if (typeof input.url !== 'string' || input.url.trim() === '') throw rssValidation('url', 'url_required');
  if ([...input.url].length > 2048) throw rssValidation('url', 'url_too_long');
  const collectionId = await assertCollection(workspaceId, typeof input.rss_feed_collection_id === 'string' ? input.rss_feed_collection_id : null);
  if ((await prisma.rssFeed.count({where: {workspaceId}})) >= RSS_FEEDS_MAX_PER_WORKSPACE) throw limitReached();

  const normalized = normalizeUrl(input.url);
  const assertNotAdded = async (url: string) => {
    if (await prisma.rssFeed.findFirst({where: {workspaceId, urlHash: rssFeedUrlHash(url)}, select: {id: true}})) throw rssValidation('url', 'already_added');
  };
  await assertNotAdded(normalized);
  let fetched;
  try {
    fetched = await fetchFeed(normalized, true);
  } catch (error) {
    if (error instanceof RssFeedFetchError) throw rssValidation('url', error.errorKey);
    throw error;
  }
  await assertNotAdded(fetched.url);

  try {
    return await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "workspaces" WHERE "id" = ${workspaceId} FOR UPDATE`;
      if ((await tx.rssFeed.count({where: {workspaceId}})) >= RSS_FEEDS_MAX_PER_WORKSPACE) throw limitReached();
      return tx.rssFeed.create({
        data: {workspaceId, collectionId, url: fetched.url, urlHash: rssFeedUrlHash(fetched.url), format: fetched.feed.format, title: fetched.feed.title, siteUrl: fetched.feed.siteUrl},
      });
    }).then(async feed => {
      await syncFeedItems(feed, fetched.feed);
      await recordFetchSuccess(feed.id);
      return (await prisma.rssFeed.findUnique({where: {id: feed.id}}))!;
    });
  } catch (error) {
    // A concurrent add of the same feed past the checks reads as the same message, never as a constraint.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw rssValidation('url', 'already_added');
    throw error;
  }
}

export async function updateFeed(workspaceId: string, feedId: string, input: {custom_title?: unknown; rss_feed_collection_id?: unknown}): Promise<RssFeed> {
  const feed = await findFeed(workspaceId, feedId);
  const data: Prisma.RssFeedUncheckedUpdateInput = {};
  if (input.custom_title !== undefined) {
    const title = typeof input.custom_title === 'string' ? input.custom_title.trim() : '';
    if ([...title].length > 255) throw rssValidation('custom_title', 'name_too_long');
    data.customTitle = title === '' ? null : title;
  }
  if (input.rss_feed_collection_id !== undefined) data.collectionId = await assertCollection(workspaceId, input.rss_feed_collection_id as string | null);
  return prisma.rssFeed.update({where: {id: feed.id}, data});
}

/** `DeleteRssFeed`: the feed, its items and the images those items own (a copy an idea holds stays). */
export async function deleteFeed(workspaceId: string, feedId: string): Promise<void> {
  const feed = await findFeed(workspaceId, feedId);
  await withMediaDeletion(async deleter => {
    const items = await deleter.tx.rssFeedItem.findMany({where: {feedId: feed.id}, select: {id: true}});
    const media = await deleter.tx.media.findMany({where: {rssFeedItemId: {in: items.map(item => item.id)}}, select: {id: true}});
    await deleter.forRows(media.map(row => row.id));
    await deleter.tx.rssFeed.delete({where: {id: feed.id}});
  });
}

function collectionName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name === '') throw rssValidation('name', 'name_required');
  if ([...name].length > 60) throw rssValidation('name', 'name_too_long');
  return name;
}

export async function createCollection(workspaceId: string, input: {name?: unknown}): Promise<RssFeedCollection> {
  const name = collectionName(input.name);
  const last = await prisma.rssFeedCollection.aggregate({where: {workspaceId}, _max: {position: true}});
  return prisma.rssFeedCollection.create({data: {workspaceId, name, position: (last._max.position ?? -1) + 1}});
}

export async function renameCollection(workspaceId: string, collectionId: string, input: {name?: unknown}): Promise<RssFeedCollection> {
  const collection = await findCollection(workspaceId, collectionId);
  return prisma.rssFeedCollection.update({where: {id: collection.id}, data: {name: collectionName(input.name)}});
}

/** Deleting a collection uncollects its feeds (`SetNull`): no feed and no item is lost. */
export async function deleteCollection(workspaceId: string, collectionId: string): Promise<void> {
  const collection = await findCollection(workspaceId, collectionId);
  await prisma.rssFeedCollection.delete({where: {id: collection.id}});
}

/**
 * `RequestRssFeedRefresh`: feeds outside the cooldown are stamped and queued; returns how many. One job per feed (the job id keeps a second
 * request from queueing a feed already waiting).
 */
export async function requestRefresh(workspaceId: string, scope: {feedId?: string; collectionId?: string} = {}): Promise<number> {
  const cooldownEnds = new Date(Date.now() - RSS_FEEDS_REFRESH_COOLDOWN_MINUTES * MINUTE);
  const feeds = await prisma.rssFeed.findMany({
    where: {workspaceId, ...(scope.feedId ? {id: scope.feedId} : {}), ...(scope.collectionId ? {collectionId: scope.collectionId} : {}), OR: [{lastFetchedAt: null}, {lastFetchedAt: {lte: cooldownEnds}}]},
    select: {id: true},
  });
  if (feeds.length === 0) return 0;
  await prisma.rssFeed.updateMany({where: {id: {in: feeds.map(feed => feed.id)}}, data: {refreshRequestedAt: new Date()}});
  for (const feed of feeds) await enqueueFetch(feed.id);
  return feeds.length;
}

export const enqueueFetch = (feedId: string) => rssQueue.add('fetch-feed', {kind: 'fetch-feed', feedId}, {jobId: `rss-fetch-${feedId}`, attempts: 1, removeOnComplete: true, removeOnFail: true});

/** `FetchRssFeed`: a feed deleted meanwhile is dropped; a failure is recorded and backs the next fetch off. */
export async function runFeedFetch(feedId: string): Promise<void> {
  const feed = await prisma.rssFeed.findUnique({where: {id: feedId}});
  if (!feed) return;
  try {
    const fetched = await fetchFeed(feed.url);
    await syncFeedItems(feed, fetched.feed);
    await recordFetchSuccess(feed.id);
  } catch (error) {
    await recordFetchFailure(feed.id, error instanceof RssFeedFetchError ? error.errorKey : ('unreachable' satisfies RssFetchErrorKey));
  }
}

/** `rss-feeds:poll`: every feed due (never fetched, or past its next fetch) gets a 30-minute lease and a job, in id order by chunks. */
export async function pollFeeds(now = new Date()): Promise<number> {
  let queued = 0;
  let after: string | undefined;
  for (;;) {
    const feeds = await prisma.rssFeed.findMany({
      where: {OR: [{nextFetchAt: null}, {nextFetchAt: {lte: now}}], ...(after ? {id: {gt: after}} : {})},
      orderBy: {id: 'asc'},
      take: POLL_CHUNK,
      select: {id: true},
    });
    if (feeds.length === 0) return queued;
    await prisma.rssFeed.updateMany({where: {id: {in: feeds.map(feed => feed.id)}}, data: {nextFetchAt: new Date(now.getTime() + POLL_LEASE_MINUTES * MINUTE)}});
    for (const feed of feeds) await enqueueFetch(feed.id);
    queued += feeds.length;
    after = feeds[feeds.length - 1]!.id;
  }
}
