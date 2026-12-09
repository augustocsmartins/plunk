/**
 * Items of the feeds: the page the screen reads, the cover lookup, the image an item owns and the idea an item becomes
 * (TryPost `BuildRssFeedsPageProps`, `FetchRssFeedItemImage`, `ImportRssFeedItemImage`, `SaveRssFeedItemAsIdea`).
 * Nothing here processes media: the image goes from its host to the bucket as bytes (the block F importer) and is copied inside the bucket.
 */
import {randomUUID} from 'node:crypto';

import {Prisma, type Media, type RssFeed, type RssFeedItem} from '@plunk/db';
import {isUuid, RSS_DIRECTORY} from '@plunk/shared';
import type {IdeaDto, RssDirectoryDto, RssFeedItemDto, RssFeedsPageDto, RssFeedScopeDto} from '@plunk/types';

import {RSS_FEEDS_MAX_PER_WORKSPACE, RSS_FEEDS_OG_IMAGE_MAX_PAGE_BYTES, RSS_FEEDS_FETCH_BUDGET_SECONDS} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {createIdea} from '../ideas/Ideas.js';
import {loadIdea} from '../ideas/IdeaRecords.js';
import {withMediaDeletion} from '../media/DeleteMedia.js';
import {importRemoteFile} from '../media/RemoteMediaImporter.js';
import {itemOf} from '../posts/PostMedia.js';
import * as S3Service from '../S3Service.js';
import {extractOgImage} from './OgImageExtractor.js';
import {feedTitle, findCollection, findFeed, toCollectionDto, toFeedDto} from './RssFeeds.js';
import {rssFeedUrlHash} from './RssFeedUrl.js';
import {tryFetch} from './SafeFetch.js';

export const ITEMS_PAGE_SIZE = 20;

type ItemWithFeed = RssFeedItem & {feed: Pick<RssFeed, 'id' | 'title' | 'customTitle' | 'iconUrl'>};

export const toItemDto = (item: ItemWithFeed): RssFeedItemDto => ({
  id: item.id,
  rss_feed_id: item.feedId,
  title: item.title,
  url: item.url,
  excerpt: item.excerpt,
  image_url: item.imageUrl,
  author: item.author,
  published_at: item.publishedAt.toISOString(),
  feed: {id: item.feed.id, title: feedTitle(item.feed), icon_url: item.feed.iconUrl},
});

const encodeCursor = (item: Pick<RssFeedItem, 'publishedAt' | 'id'>): string => Buffer.from(`${item.publishedAt.toISOString()}|${item.id}`).toString('base64url');
function decodeCursor(cursor: string | undefined): {at: Date; id: string} | null {
  if (!cursor) return null;
  const [iso, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const at = new Date(iso ?? '');
  return Number.isNaN(at.getTime()) || !id || !isUuid(id) ? null : {at, id};
}

/** The items of the scope, newest first, one page by keyset: the same queries however many items there are. */
export async function listItems(workspaceId: string, scope: {feedId?: string; collectionId?: string}, options: {cursor?: string; limit?: number} = {}): Promise<{items: RssFeedItemDto[]; nextCursor: string | null}> {
  const limit = Math.min(Math.max(1, options.limit ?? ITEMS_PAGE_SIZE), 100);
  const cursor = decodeCursor(options.cursor);
  const where: Prisma.RssFeedItemWhereInput = {
    feed: {workspaceId, ...(scope.feedId ? {id: scope.feedId} : {}), ...(scope.collectionId ? {collectionId: scope.collectionId} : {})},
    ...(cursor ? {OR: [{publishedAt: {lt: cursor.at}}, {publishedAt: cursor.at, id: {lt: cursor.id}}]} : {}),
  };
  const rows = await prisma.rssFeedItem.findMany({where, include: {feed: {select: {id: true, title: true, customTitle: true, iconUrl: true}}}, orderBy: [{publishedAt: 'desc'}, {id: 'desc'}], take: limit + 1});
  const page = rows.slice(0, limit);
  return {items: page.map(toItemDto), nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]!) : null};
}

/** `BuildRssFeedsPageProps`: feeds, collections, a page of items, when the scope was last refreshed, whether a refresh is under way and the limit. */
export async function buildPage(workspaceId: string, scope: {feedId?: string; collectionId?: string} = {}, options: {cursor?: string; limit?: number} = {}): Promise<RssFeedsPageDto> {
  const [allFeeds, collections, counts] = await Promise.all([
    prisma.rssFeed.findMany({where: {workspaceId}, orderBy: [{createdAt: 'asc'}, {id: 'asc'}]}),
    prisma.rssFeedCollection.findMany({where: {workspaceId}, orderBy: {id: 'asc'}}),
    prisma.rssFeed.groupBy({by: ['collectionId'], where: {workspaceId}, _count: {_all: true}}),
  ]);
  const countOf = (id: string) => counts.find(entry => entry.collectionId === id)?._count._all ?? 0;
  const feed = scope.feedId ? allFeeds.find(entry => entry.id === scope.feedId) : undefined;
  const collection = scope.collectionId ? collections.find(entry => entry.id === scope.collectionId) : undefined;
  if (scope.feedId && !feed) throw new NotFound('RSS feed');
  if (scope.collectionId && !collection) throw new NotFound('RSS feed collection');

  const scoped = allFeeds.filter(entry => (feed ? entry.id === feed.id : collection ? entry.collectionId === collection.id : true));
  const page = await listItems(workspaceId, scope, options);
  const last = scoped.map(entry => entry.lastSucceededAt?.getTime() ?? 0).reduce((a, b) => Math.max(a, b), 0);
  const scopeDto: RssFeedScopeDto = feed ? {kind: 'feed', feed: toFeedDto(feed)} : collection ? {kind: 'collection', collection: toCollectionDto(collection, countOf(collection.id))} : {kind: 'all'};
  return {
    scope: scopeDto,
    feeds: allFeeds.map(toFeedDto),
    collections: collections.map(entry => toCollectionDto(entry, countOf(entry.id))),
    items: page.items,
    nextCursor: page.nextCursor,
    last_refreshed_at: last === 0 ? null : new Date(last).toISOString(),
    refreshing: scoped.some(entry => entry.refreshRequestedAt !== null && (entry.lastFetchedAt === null || entry.refreshRequestedAt > entry.lastFetchedAt)),
    limits: {max_feeds: RSS_FEEDS_MAX_PER_WORKSPACE, feeds_count: allFeeds.length},
  };
}

/** The built-in directory, each entry marked when the workspace already follows it: one query however many feeds are subscribed. */
export async function directoryFor(workspaceId: string): Promise<RssDirectoryDto[]> {
  const subscribed = new Map((await prisma.rssFeed.findMany({where: {workspaceId}, select: {id: true, urlHash: true}})).map(feed => [feed.urlHash, feed.id]));
  return Object.entries(RSS_DIRECTORY).map(([key, entries]) => ({
    key,
    entries: entries.map(entry => {
      const feedId = subscribed.get(rssFeedUrlHash(entry.url)) ?? null;
      const host = new URL(entry.url).hostname;
      return {name: entry.name, url: entry.url, icon_url: `https://${host}/favicon.ico`, subscribed: feedId !== null, feed_id: feedId};
    }),
  }));
}

/** `FetchRssFeedItemImage`: the cover of the article page, once per item (the item is marked checked even when the page has none). */
export async function fetchItemImage(itemId: string): Promise<void> {
  const item = await prisma.rssFeedItem.findUnique({where: {id: itemId}});
  if (!item || item.imageUrl !== null || item.imageCheckedAt !== null) return;
  let imageUrl: string | null = null;
  if (item.url !== null) {
    const page = await tryFetch(item.url, RSS_FEEDS_OG_IMAGE_MAX_PAGE_BYTES, {deadline: Date.now() + RSS_FEEDS_FETCH_BUDGET_SECONDS * 1000, prefix: true});
    imageUrl = page === null ? null : extractOgImage(page.body, page.finalUrl);
  }
  // An image stored while the page was being read is not overwritten.
  await prisma.rssFeedItem.updateMany({where: {id: item.id, imageUrl: null}, data: {imageUrl, imageCheckedAt: new Date()}});
}

export async function findItem(workspaceId: string, itemId: string): Promise<RssFeedItem & {feed: RssFeed}> {
  const item = isUuid(itemId) ? await prisma.rssFeedItem.findFirst({where: {id: itemId, feed: {workspaceId}}, include: {feed: true}}) : null;
  if (!item) throw new NotFound('RSS feed item');
  return item;
}

const filenameOf = (url: string): string => {
  try {
    return new URL(url).pathname.split('/').pop() || 'image';
  } catch {
    return 'image';
  }
};

/** `ImportRssFeedItemImage`: the image an item owns, imported on first use; null when it has none or cannot be had (never an error). */
export async function importItemImage(workspaceId: string, itemId: string): Promise<Media | null> {
  const item = await findItem(workspaceId, itemId);
  const existing = await prisma.media.findFirst({where: {rssFeedItemId: item.id}});
  if (existing) return existing;
  if (item.imageUrl === null) return null;
  const result = await importRemoteFile(workspaceId, {url: item.imageUrl, filename: filenameOf(item.imageUrl)}, ['image'], {followRedirects: true});
  if (result.media === undefined) return null;
  const upload = result.media;
  return withMediaDeletion(async deleter => {
    await deleter.tx.$queryRaw`SELECT "id" FROM "rss_feed_items" WHERE "id" = ${item.id} FOR UPDATE`;
    const raced = await deleter.tx.media.findFirst({where: {rssFeedItemId: item.id}});
    if (raced) {
      await deleter.forRows([upload.id]);
      return raced;
    }
    return deleter.tx.media.update({where: {id: upload.id}, data: {rssFeedItemId: item.id, uploadToken: null}});
  });
}

/** A copy of a stored image owned by the idea (inside the bucket; the idea keeps it when the feed goes away). */
async function giveIdeaCopy(workspaceId: string, ideaId: string, source: Media): Promise<void> {
  const extension = source.path.includes('.') ? source.path.split('.').pop() : '';
  const path = S3Service.objectKey(workspaceId, `medias/${randomUUID()}${extension ? `.${extension}` : ''}`);
  if (!(await S3Service.copyObject(source.path, path))) return;
  try {
    await prisma.$transaction(async tx => {
      const row = await tx.media.create({data: {workspaceId, ideaId, groupId: randomUUID(), type: source.type, path, originalFilename: source.originalFilename, mimeType: source.mimeType, size: source.size, order: 0, meta: {...((source.meta as object | null) ?? {}), copied_from: source.id} as Prisma.InputJsonValue}});
      await tx.idea.update({where: {id: ideaId}, data: {media: [itemOf(row)] as unknown as Prisma.InputJsonValue}});
    });
  } catch (error) {
    await S3Service.deleteObject(path).catch(() => undefined);
    throw error;
  }
}

/** `SaveRssFeedItemAsIdea`: title, then the excerpt and the link, unassigned, with its own copy of the image when there is one. */
export async function saveItemAsIdea(workspaceId: string, userId: string, itemId: string): Promise<IdeaDto> {
  const item = await findItem(workspaceId, itemId);
  const image = await importItemImage(workspaceId, item.id).catch(() => null);
  const body = [item.excerpt, item.url].filter((part): part is string => !!part && part.trim() !== '').join('\n\n');
  const idea = await createIdea(workspaceId, userId, {title: [...item.title].slice(0, 255).join(''), body, idea_stage_id: null, media_ids: []});
  if (image) await giveIdeaCopy(workspaceId, idea.id, image).catch(() => undefined);
  return (await loadIdea(workspaceId, idea.id)) ?? idea;
}

export {findCollection, findFeed};
