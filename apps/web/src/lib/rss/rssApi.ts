import type {IdeaDto, RssDirectoryDto, RssFeedDto, RssFeedCollectionDto, RssFeedItemDto, RssFeedsPageDto} from '@plunk/types';
import type {ZodType} from 'zod';

import {network} from '../network';

/** The calls of the Feeds tab (`controllers/SocialRss.ts`). The workspace travels in the `X-Workspace-Id` header the network client adds. */
export interface FeedScope {
  feed?: string;
  collection?: string;
}

export const rssKey = (scope: FeedScope): string => {
  const query = new URLSearchParams();
  if (scope.feed) query.set('feed', scope.feed);
  if (scope.collection) query.set('collection', scope.collection);
  const text = query.toString();
  return `/social/rss${text ? `?${text}` : ''}`;
};

export const rssDirectoryKey = '/social/rss/directory';

export async function fetchItems(scope: FeedScope, cursor: string): Promise<{items: RssFeedItemDto[]; nextCursor: string | null}> {
  const query = new URLSearchParams({cursor});
  if (scope.feed) query.set('feed', scope.feed);
  if (scope.collection) query.set('collection', scope.collection);
  const page = (await network.fetch<{success: true; data: RssFeedsPageDto}>('GET', `/social/rss?${query.toString()}`)).data;
  return {items: page.items, nextCursor: page.nextCursor};
}

const send = async <T,>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> => (await network.fetch<{data: T}, ZodType<unknown>>(method, path, body as never))?.data;

export const addFeed = (url: string, collectionId?: string | null) => send<RssFeedDto>('POST', '/social/rss/feeds', {url, rss_feed_collection_id: collectionId ?? null});
export const updateFeed = (id: string, body: {custom_title?: string | null; rss_feed_collection_id?: string | null}) => send<RssFeedDto>('PUT', `/social/rss/feeds/${encodeURIComponent(id)}`, body);
export const deleteFeed = (id: string) => send<void>('DELETE', `/social/rss/feeds/${encodeURIComponent(id)}`);
export const refreshFeeds = (scope: {feed_id?: string; collection_id?: string}) => send<{queued: number}>('POST', '/social/rss/refresh', scope);
export const createCollection = (name: string) => send<RssFeedCollectionDto>('POST', '/social/rss/collections', {name});
export const renameCollection = (id: string, name: string) => send<RssFeedCollectionDto>('PUT', `/social/rss/collections/${encodeURIComponent(id)}`, {name});
export const deleteCollection = (id: string) => send<void>('DELETE', `/social/rss/collections/${encodeURIComponent(id)}`);
export const saveItemAsIdea = (itemId: string) => send<IdeaDto>('POST', `/social/rss/items/${encodeURIComponent(itemId)}/idea`);

export type {RssDirectoryDto};
