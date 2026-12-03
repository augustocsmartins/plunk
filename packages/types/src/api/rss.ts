/** RSS feeds read into ideas (stage 6, block G; TryPost `RssFeed*` resources). */

export type RssFeedFormat = 'rss' | 'atom' | 'json_feed';

export interface RssFeedDto {
  id: string;
  rss_feed_collection_id: string | null;
  url: string;
  format: RssFeedFormat;
  /** The title shown: the one the user gave, else the feed's own. */
  title: string;
  custom_title: string | null;
  site_url: string | null;
  icon_url: string | null;
  last_fetched_at: string | null;
  last_succeeded_at: string | null;
  /** `not_a_feed`, `unreachable` or `blocked_url` while the last fetch failed. */
  last_error: string | null;
  consecutive_failures: number;
  created_at: string;
}

export interface RssFeedCollectionDto {
  id: string;
  name: string;
  feeds_count: number;
}

export interface RssFeedItemDto {
  id: string;
  rss_feed_id: string;
  title: string;
  url: string | null;
  excerpt: string | null;
  image_url: string | null;
  author: string | null;
  published_at: string;
  feed: {id: string; title: string; icon_url: string | null};
}

export interface RssFeedScopeDto {
  kind: 'all' | 'feed' | 'collection';
  feed?: RssFeedDto;
  collection?: RssFeedCollectionDto;
}

export interface RssFeedsPageDto {
  scope: RssFeedScopeDto;
  feeds: RssFeedDto[];
  collections: RssFeedCollectionDto[];
  items: RssFeedItemDto[];
  nextCursor: string | null;
  last_refreshed_at: string | null;
  refreshing: boolean;
  limits: {max_feeds: number; feeds_count: number};
}

export interface RssDirectoryEntryDto {
  name: string;
  url: string;
  icon_url: string | null;
  subscribed: boolean;
  feed_id: string | null;
}

export interface RssDirectoryDto {
  key: string;
  entries: RssDirectoryEntryDto[];
}
