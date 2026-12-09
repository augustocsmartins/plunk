export type FeedFormat = 'rss' | 'atom' | 'json_feed';

export interface ParsedFeedItem {
  guid: string | null;
  title: string;
  url: string | null;
  excerpt: string | null;
  imageUrl: string | null;
  author: string | null;
  publishedAt: Date | null;
}

export interface ParsedFeed {
  format: FeedFormat;
  title: string;
  siteUrl: string | null;
  items: ParsedFeedItem[];
}

export interface FetchedFeed {
  url: string;
  feed: ParsedFeed;
}
