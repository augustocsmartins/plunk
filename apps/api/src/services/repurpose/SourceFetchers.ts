/**
 * What a source account has published, as the repurpose polling needs it (TryPost `InstagramSourceFetcher`, `FacebookSourceFetcher`,
 * `MetaSourceFetcher`). Only the Graph answer is read here: the video itself is never fetched by this code (the item job streams it to the
 * bucket without decoding it). The token and the Graph host come from the same resolver the results use, so an Instagram account connected
 * through Facebook reads from the Facebook host.
 */
import type {SocialAccount} from '@plunk/db';

import {AnalyticsCollectionError, graphCode, metaFailure} from '../analytics/AnalyticsErrors.js';
import {resolveCollectorContext, type ContextResolver} from '../analytics/AnalyticsCredentials.js';
import type {CollectorContext} from '../analytics/collectors/types.js';
import {list, parseTime, record, text} from '../analytics/collectors/common.js';
import type {GraphResponse} from '../publishing/GraphResponse.js';

export type SourceFormat = 'reel' | 'video' | 'story';
export const SOURCE_FORMATS: readonly SourceFormat[] = ['reel', 'video', 'story'];
/** Networks a repurpose can watch (TryPost `SourceFetcherFactory::supportedPlatforms`). */
export const SOURCE_PLATFORMS = ['INSTAGRAM', 'FACEBOOK'] as const;

export interface SourceMedia {
  id: string;
  format: SourceFormat | null;
  downloadUrl: string | null;
  caption: string;
  permalink: string | null;
  createdAt: Date | null;
  /** Facebook stories: the file is a lookup of its own, made only for a story that is new. */
  resolveDownloadUrl?: () => Promise<string | null>;
}

/** A failed read of the source: transient (rate limited, outage) failures back the next poll off. */
export class SourceFetchError extends Error {
  constructor(message: string, readonly transient: boolean, readonly unknownField = false) {
    super(message);
    this.name = 'SourceFetchError';
  }
}

export interface SourceFetcher {
  fetch(account: SocialAccount, since: Date | null, formats: readonly SourceFormat[]): Promise<SourceMedia[]>;
}

const PAGE_SIZE = '25';
const INSTAGRAM_FIELDS = 'id,media_type,media_product_type,media_url,caption,permalink,timestamp';
const INSTAGRAM_PUBLIC_FIELDS = 'id,media_type,media_url,permalink,timestamp';
const FACEBOOK_VIDEO_FIELDS = 'id,source,description,permalink_url,created_time';
const FACEBOOK_PUBLIC_VIDEO_FIELDS = 'id,source,description,created_time';

const failure = (response: GraphResponse): SourceFetchError => {
  const error = metaFailure(response);
  const message = response.get('error.message');
  const unknownField = graphCode(response) === 100 && typeof message === 'string' && /nonexisting field|field/i.test(message);
  return new SourceFetchError(error.message, error.isTransient || graphCode(response) === 4 || graphCode(response) === 17, unknownField);
};

type Reader = (path: string, params: Record<string, string>) => Promise<unknown[]>;

function readerFor(context: CollectorContext): Reader {
  return async (path, params) => {
    const response = await context.client.get(`${context.baseUrl}/${path}`, params);
    if (response.failed) throw failure(response);
    return list(record(response.json()).data);
  };
}

/** One retry with the public fields when the token cannot read a field: it costs the caption, not the whole source. */
async function withFallback(read: Reader, path: string, params: Record<string, string>, fallbackFields: string): Promise<unknown[]> {
  try {
    return await read(path, params);
  } catch (error) {
    if (!(error instanceof SourceFetchError) || !error.unknownField) throw error;
  }
  return read(path, {...params, fields: fallbackFields});
}

const sinceParam = (since: Date | null): Record<string, string> => (since ? {since: String(Math.floor(since.getTime() / 1000))} : {});

export class InstagramSourceFetcher implements SourceFetcher {
  constructor(private readonly resolve: ContextResolver = resolveCollectorContext) {}

  async fetch(account: SocialAccount, since: Date | null, formats: readonly SourceFormat[]): Promise<SourceMedia[]> {
    const read = readerFor(await this.resolve(account));
    const out: SourceMedia[] = [];
    if (formats.includes('reel') || formats.includes('video')) {
      const rows = await withFallback(read, `${account.platformUserId}/media`, {fields: INSTAGRAM_FIELDS, limit: PAGE_SIZE, ...sinceParam(since)}, INSTAGRAM_PUBLIC_FIELDS);
      out.push(...rows.map(row => this.toMedia(record(row), null)));
    }
    // The stories edge is only called when stories are watched; a story is a story because of the edge it came from.
    if (formats.includes('story')) {
      const rows = await withFallback(read, `${account.platformUserId}/stories`, {fields: INSTAGRAM_FIELDS, limit: PAGE_SIZE}, INSTAGRAM_PUBLIC_FIELDS);
      out.push(...rows.map(row => this.toMedia(record(row), 'story')));
    }
    return out;
  }

  private toMedia(row: Record<string, unknown>, edge: SourceFormat | null): SourceMedia {
    return {id: text(row.id) ?? '', format: this.format(row, edge), downloadUrl: text(row.media_url), caption: text(row.caption) ?? '', permalink: text(row.permalink), createdAt: parseTime(row.timestamp)};
  }

  private format(row: Record<string, unknown>, edge: SourceFormat | null): SourceFormat | null {
    if (row.media_type !== 'VIDEO') return null;
    if (edge !== null) return edge;
    const product = text(row.media_product_type);
    return product === 'FEED' ? 'video' : product === 'STORY' ? 'story' : 'reel';
  }
}

export class FacebookSourceFetcher implements SourceFetcher {
  constructor(private readonly resolve: ContextResolver = resolveCollectorContext) {}

  async fetch(account: SocialAccount, since: Date | null, formats: readonly SourceFormat[]): Promise<SourceMedia[]> {
    const context = await this.resolve(account);
    const read = readerFor(context);
    const wantsReels = formats.includes('reel');
    const wantsVideos = formats.includes('video');
    const reels = wantsReels || wantsVideos ? await this.videos(read, account, 'video_reels', since, 'reel') : [];
    const reelIds = new Set(reels.map(media => media.id));
    // `/videos` lists reels too: what the reels edge already returned is not a feed video.
    const videos = wantsVideos ? (await this.videos(read, account, 'videos', since, 'video')).filter(media => !reelIds.has(media.id)) : [];
    const stories = formats.includes('story') ? await this.stories(read, context, account, since) : [];
    return [...(wantsReels ? reels : []), ...videos, ...stories];
  }

  private async videos(read: Reader, account: SocialAccount, edge: string, since: Date | null, format: SourceFormat): Promise<SourceMedia[]> {
    const rows = await withFallback(read, `${account.platformUserId}/${edge}`, {fields: FACEBOOK_VIDEO_FIELDS, limit: PAGE_SIZE, ...sinceParam(since)}, FACEBOOK_PUBLIC_VIDEO_FIELDS);
    return rows.map(raw => {
      const row = record(raw);
      return {id: text(row.id) ?? '', format, downloadUrl: text(row.source), caption: text(row.description) ?? '', permalink: text(row.permalink_url), createdAt: parseTime(row.created_time)};
    });
  }

  private async stories(read: Reader, context: CollectorContext, account: SocialAccount, since: Date | null): Promise<SourceMedia[]> {
    const rows = await read(`${account.platformUserId}/stories`, {fields: 'post_id,status,creation_time,media_type,media_id,url', limit: PAGE_SIZE, ...sinceParam(since)});
    return rows
      .map(record)
      .filter(row => row.media_type === 'video' && row.status === 'published')
      .map(row => {
        const mediaId = text(row.media_id) ?? '';
        return {
          id: text(row.post_id) ?? mediaId,
          format: 'story' as const,
          downloadUrl: null,
          caption: '',
          permalink: text(row.url),
          createdAt: parseTime(row.creation_time),
          resolveDownloadUrl: () => this.videoSource(context, mediaId),
        };
      });
  }

  /** The file of a story: null when it is confirmed gone, an error (so the poll backs off) when the lookup merely failed. */
  private async videoSource(context: CollectorContext, videoId: string): Promise<string | null> {
    if (videoId === '') return null;
    const response = await context.client.get(`${context.baseUrl}/${videoId}`, {fields: 'source'});
    if (!response.failed) return text(response.get('source'));
    const error = failure(response);
    if (error.transient || response.status >= 500) throw error;
    return null;
  }
}

export function fetcherFor(account: SocialAccount, resolve?: ContextResolver): SourceFetcher {
  if (account.platform === 'INSTAGRAM') return new InstagramSourceFetcher(resolve);
  if (account.platform === 'FACEBOOK') return new FacebookSourceFetcher(resolve);
  throw new AnalyticsCollectionError('unsupported', `${account.platform} cannot be a repurpose source.`);
}

export const isSourcePlatform = (platform: string): boolean => (SOURCE_PLATFORMS as readonly string[]).includes(platform);
