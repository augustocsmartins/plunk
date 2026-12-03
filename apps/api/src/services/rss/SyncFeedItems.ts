/**
 * Stores what a fetch found (TryPost `SyncRssFeedItems`): items are matched by the hash of their guid, so a second sync adds nothing and an
 * item keeps its id and date; only the newest `RSS_FEEDS_MAX_ITEMS_PER_FEED` survive; missing, future and pre-1970 dates become the fetch
 * time; the cover lookup is queued only for new, recent items with no image, a few per run. Reads and writes are bounded by the item cap.
 */
import {randomUUID} from 'node:crypto';

import type {RssFeed} from '@plunk/db';

import {RSS_FEEDS_MAX_ITEMS_PER_FEED, RSS_FEEDS_OG_IMAGE_MAX_AGE_DAYS, RSS_FEEDS_OG_IMAGE_MAX_ITEMS} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {withMediaDeletion} from '../media/DeleteMedia.js';
import {rssQueue} from '../Stage6Queues.js';
import {hashGuid} from './RssFeedUrl.js';
import type {ParsedFeed} from './types.js';

const MIN_DATE = Date.UTC(1970, 0, 2);
const CHUNK = 500;

interface Row {
  id: string;
  guidHash: string;
  title: string;
  url: string | null;
  excerpt: string | null;
  imageUrl: string | null;
  author: string | null;
  publishedAt: Date;
}

const clamp = (date: Date | null, now: Date): Date => (date === null || date.getTime() > now.getTime() || date.getTime() < MIN_DATE ? now : date);

const iconUrl = (url: string): string | null => {
  try {
    const host = new URL(url).hostname;
    return host === '' ? null : `https://${host}/favicon.ico`;
  } catch {
    return null;
  }
};

export const enqueueItemImage = (itemId: string) => rssQueue.add('fetch-item-image', {kind: 'fetch-item-image', itemId}, {jobId: `rss-item-image-${itemId}`, attempts: 1, removeOnComplete: true, removeOnFail: true});

/** Returns how many items are new. */
export async function syncFeedItems(feed: Pick<RssFeed, 'id' | 'url'>, parsed: ParsedFeed): Promise<number> {
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  const stored = new Map((await prisma.rssFeedItem.findMany({where: {feedId: feed.id}, select: {id: true, guidHash: true, publishedAt: true}})).map(item => [item.guidHash, item]));

  const rows = new Map<string, Row>();
  for (const item of parsed.items) {
    const guidHash = hashGuid(item.guid ?? `${item.title}|${item.publishedAt?.toISOString() ?? ''}`);
    if (rows.has(guidHash)) continue;
    rows.set(guidHash, {id: randomUUID(), guidHash, title: item.title, url: item.url, excerpt: item.excerpt, imageUrl: item.imageUrl, author: item.author, publishedAt: clamp(item.publishedAt, now)});
  }

  // Ranking: stored items keep their date, new ones come with theirs; the newest `max` stay, ties broken by id (stable on re-sync).
  const candidates = [
    ...[...stored.values()].map(item => ({guidHash: item.guidHash, time: item.publishedAt.getTime(), id: item.id})),
    ...[...rows.values()].filter(row => !stored.has(row.guidHash)).map(row => ({guidHash: row.guidHash, time: row.publishedAt.getTime(), id: row.id})),
  ];
  candidates.sort((a, b) => b.time - a.time || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const kept = new Set(candidates.slice(0, RSS_FEEDS_MAX_ITEMS_PER_FEED).map(candidate => candidate.guidHash));
  const keptRows = [...rows.values()].filter(row => kept.has(row.guidHash));

  const fresh = keptRows.filter(row => !stored.has(row.guidHash));
  for (let i = 0; i < fresh.length; i += CHUNK) {
    await prisma.rssFeedItem.createMany({
      data: fresh.slice(i, i + CHUNK).map(row => ({id: row.id, feedId: feed.id, guidHash: row.guidHash, title: row.title, url: row.url, excerpt: row.excerpt, imageUrl: row.imageUrl, author: row.author, publishedAt: row.publishedAt})),
      skipDuplicates: true,
    });
  }
  // An existing item keeps its id and date; its text follows the source and a feed image replaces the stored one (an image found on the page is kept).
  for (const row of keptRows.filter(entry => stored.has(entry.guidHash))) {
    await prisma.rssFeedItem.update({
      where: {feedId_guidHash: {feedId: feed.id, guidHash: row.guidHash}},
      data: {title: row.title, url: row.url, excerpt: row.excerpt, author: row.author, ...(row.imageUrl !== null ? {imageUrl: row.imageUrl} : {})},
    });
  }

  await prune(feed.id);
  await prisma.rssFeed.update({where: {id: feed.id}, data: {title: parsed.title, format: parsed.format, siteUrl: parsed.siteUrl, iconUrl: iconUrl(parsed.siteUrl ?? feed.url)}});

  const oldest = now.getTime() - RSS_FEEDS_OG_IMAGE_MAX_AGE_DAYS * 86_400_000;
  const lookups = fresh
    .filter(row => row.imageUrl === null && row.url !== null && row.publishedAt.getTime() >= oldest)
    .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
    .slice(0, RSS_FEEDS_OG_IMAGE_MAX_ITEMS);
  if (lookups.length > 0) {
    const pending = await prisma.rssFeedItem.findMany({where: {feedId: feed.id, guidHash: {in: lookups.map(row => row.guidHash)}, imageUrl: null, imageCheckedAt: null}, select: {id: true}});
    for (const item of pending) await enqueueItemImage(item.id);
  }
  return fresh.length;
}

/** Deletes what fell out of the newest `max` items, with the images those items own. */
async function prune(feedId: string): Promise<void> {
  const keep = await prisma.rssFeedItem.findMany({where: {feedId}, orderBy: [{publishedAt: 'desc'}, {id: 'desc'}], take: RSS_FEEDS_MAX_ITEMS_PER_FEED, select: {id: true}});
  if (keep.length < RSS_FEEDS_MAX_ITEMS_PER_FEED) return;
  const stale = await prisma.rssFeedItem.findMany({where: {feedId, id: {notIn: keep.map(item => item.id)}}, select: {id: true}, orderBy: {id: 'asc'}});
  for (let i = 0; i < stale.length; i += CHUNK) {
    const ids = stale.slice(i, i + CHUNK).map(item => item.id);
    await withMediaDeletion(async deleter => {
      const media = await deleter.tx.media.findMany({where: {rssFeedItemId: {in: ids}}, select: {id: true}});
      await deleter.forRows(media.map(row => row.id));
      await deleter.tx.rssFeedItem.deleteMany({where: {id: {in: ids}}});
    });
  }
}
