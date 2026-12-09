/**
 * YouTube: Data API v3 for counts and discovery, Analytics API v2 for the extended report (`INV-M 2.5`). Discovery does not tell Shorts
 * apart (every upload is a `video`). Quota errors are rate limits, never permission failures.
 */
import {AnalyticsCollectionError, httpFailure} from '../AnalyticsErrors.js';
import type {CollectorAccount} from '../CollectorRegistry.js';
import {type MetricMap, put, withEngagements} from '../metrics.js';
import {ChannelPermissions} from '../../social/ChannelPermissions.js';
import {list, parseTime, record, subjectOf, text} from './common.js';
import {type CollectorContext, type DiscoveredPublication, type FollowerCollector, type FollowerReading, type MeasuredPublication, memoryCache, type MetricsCollector, type MetricsReading, type PublicationCollector, type PublicationPage, type PublicationQuery} from './types.js';

export const YOUTUBE_ANALYTICS_URL = 'https://youtubeanalytics.googleapis.com/v2';
const UPLOADS_TTL_SECONDS = 30 * 86_400;
const STATS_TTL_SECONDS = 6 * 3600;
const PAGE_SIZE = 50;
const REPORT_METRICS = 'views,engagedViews,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,videosAddedToPlaylists,subscribersGained,subscribersLost';

function ok(response: Parameters<typeof httpFailure>[0], label = 'YouTube'): Record<string, unknown> {
  if (response.failed) throw httpFailure(response, label);
  return record(response.json());
}

export class YouTubeFollowerCollector implements FollowerCollector {
  constructor(private readonly account: CollectorAccount) {}
  async collect(context: CollectorContext): Promise<FollowerReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'followers');
    const body = ok(await context.client.get(`${context.baseUrl}/channels`, {part: 'statistics', id: this.account.platformUserId}));
    const statistics = record(record(list(body.items)[0]).statistics);
    // A hidden total is unavailable, never a measured zero.
    if (statistics.hiddenSubscriberCount === true) return {followers: null, precision: 'approximate'};
    const count = Number(statistics.subscriberCount);
    if (statistics.subscriberCount === undefined || !Number.isFinite(count)) throw new AnalyticsCollectionError('malformed', 'YouTube returned no subscriber count');
    return {followers: count, precision: 'approximate'};
  }
}

export class YouTubePublicationCollector implements PublicationCollector {
  readonly canStopAtTarget = true;
  constructor(private readonly account: CollectorAccount) {}

  async page(context: CollectorContext, query: PublicationQuery): Promise<PublicationPage> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_history');
    const playlist = await this.uploadsPlaylist(context);
    const parameters: Record<string, string> = {part: 'contentDetails', playlistId: playlist, maxResults: String(PAGE_SIZE)};
    if (query.cursor) parameters.pageToken = query.cursor;
    const response = await context.client.get(`${context.baseUrl}/playlistItems`, parameters);
    if (response.failed && response.status === 400 && /invalidPageToken|pageToken/i.test(response.body)) throw new AnalyticsCollectionError('invalid_cursor', 'YouTube rejected the saved page token');
    const body = ok(response);
    const ids = list(body.items).map(item => text(record(record(item).contentDetails).videoId)).filter((id): id is string => id !== null);
    const publications: DiscoveredPublication[] = [];
    let undated = 0;
    let reachedCutoff = false;
    if (ids.length > 0) {
      // One batch hydrates the whole page.
      const videos = ok(await context.client.get(`${context.baseUrl}/videos`, {part: 'snippet,contentDetails', id: ids.join(',')}));
      for (const raw of list(videos.items)) {
        const row = record(raw);
        const snippet = record(row.snippet);
        const publishedAt = parseTime(snippet.publishedAt);
        if (publishedAt === null) {
          undated += 1;
          continue;
        }
        if (query.cutoff && publishedAt <= query.cutoff) {
          reachedCutoff = true;
          continue;
        }
        const id = text(row.id) ?? '';
        const thumbs = record(snippet.thumbnails);
        publications.push({
          remoteId: id,
          publishedAt,
          contentType: 'video',
          contentTypeReported: false,
          providerContentType: 'video',
          permalink: `https://www.youtube.com/watch?v=${id}`,
          excerpt: text(snippet.title),
          previewMetadata: {thumbnail_url: text(record(thumbs.medium).url) ?? text(record(thumbs.default).url)},
          providerMetadata: {short_classification: 'unknown', duration: text(record(row.contentDetails).duration)},
        });
      }
    }
    const next = text(body.nextPageToken);
    return {publications, nextCursor: next && !reachedCutoff ? next : null, exhausted: next === null, undated, reachedCutoff};
  }

  /** The uploads playlist is resolved once and kept for 30 days. */
  private async uploadsPlaylist(context: CollectorContext): Promise<string> {
    const cache = context.cache ?? (context.cache = memoryCache());
    const key = `analytics:youtube-uploads:${this.account.id}:${this.account.platformUserId}`;
    const cached = await cache.get(key);
    if (cached) return cached;
    const body = ok(await context.client.get(`${context.baseUrl}/channels`, {part: 'contentDetails', id: this.account.platformUserId}));
    const uploads = text(record(record(record(list(body.items)[0]).contentDetails).relatedPlaylists).uploads);
    if (!uploads) throw new AnalyticsCollectionError('malformed', 'YouTube returned no uploads playlist');
    await cache.set(key, uploads, UPLOADS_TTL_SECONDS);
    return uploads;
  }
}

export class YouTubeMetricsCollector implements MetricsCollector {
  constructor(private readonly account: CollectorAccount) {}

  async collect(context: CollectorContext, publication: MeasuredPublication, observationDate: string): Promise<MetricsReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_insights');
    const cache = context.cache ?? (context.cache = memoryCache());
    const statistics = await this.statistics(context, cache, publication, observationDate);
    const metrics: MetricMap = {};
    put(metrics, 'views', statistics.viewCount, 'viewCount');
    put(metrics, 'reactions', statistics.likeCount, 'likeCount');
    put(metrics, 'comments', statistics.commentCount, 'commentCount');

    // The Analytics report adds watch time and more; without its scope (or if refused) the Data API counts stand alone.
    if (ChannelPermissions.permits(subjectOf(this.account), 'post_insights_extended')) {
      const report = await context.client.get(`${YOUTUBE_ANALYTICS_URL}/reports`, {
        ids: 'channel==MINE',
        startDate: publication.providerPublishedAt.toISOString().slice(0, 10),
        endDate: observationDate,
        metrics: REPORT_METRICS,
        filters: `video==${publication.remoteId}`,
      });
      if (report.failed) {
        const failure = httpFailure(report, 'YouTube Analytics');
        if (!['permission', 'malformed'].includes(failure.category)) throw failure;
      } else {
        const body = record(report.json());
        const headers = list(body.columnHeaders).map(header => text(record(header).name));
        const row = list(list(body.rows)[0]);
        const at = (name: string): unknown => row[headers.indexOf(name)];
        if (row.length > 0) {
          put(metrics, 'engaged_views', at('engagedViews'), 'engagedViews');
          put(metrics, 'watch_time_milliseconds', at('estimatedMinutesWatched'), 'estimatedMinutesWatched', {unit: 'milliseconds', multiplier: 60_000});
          put(metrics, 'average_watch_time_milliseconds', at('averageViewDuration'), 'averageViewDuration', {unit: 'milliseconds', multiplier: 1000});
          put(metrics, 'average_percentage_viewed', at('averageViewPercentage'), 'averageViewPercentage', {unit: 'percent'});
          put(metrics, 'shares', at('shares'), 'shares');
          put(metrics, 'saves', at('videosAddedToPlaylists'), 'videosAddedToPlaylists');
          put(metrics, 'subscribers_gained', at('subscribersGained'), 'subscribersGained');
          put(metrics, 'subscribers_lost', at('subscribersLost'), 'subscribersLost');
        }
      }
    }
    return {metrics: withEngagements(metrics)};
  }

  /** One call reads up to 50 videos; the others of the channel that need today's read ride along and are cached for 6 hours. */
  private async statistics(context: CollectorContext, cache: NonNullable<CollectorContext['cache']>, publication: MeasuredPublication, date: string): Promise<Record<string, unknown>> {
    const key = (id: string) => `analytics:youtube-stats:${id}:${date}`;
    const cached = await cache.get(key(publication.remoteId));
    if (cached) return record(JSON.parse(cached));
    const ids = [publication.remoteId, ...(publication.siblingRemoteIds ?? []).filter(id => id !== publication.remoteId)].slice(0, PAGE_SIZE);
    const body = ok(await context.client.get(`${context.baseUrl}/videos`, {part: 'statistics', id: ids.join(',')}));
    const found = new Map(list(body.items).map(item => [text(record(item).id) ?? '', record(record(item).statistics)] as const));
    for (const [id, statistics] of found) await cache.set(key(id), JSON.stringify(statistics), STATS_TTL_SECONDS);
    let mine = found.get(publication.remoteId);
    // A video missing from a batch is asked for again on its own before it is reported gone (a batch can drop one for another reason).
    if (!mine && ids.length > 1) {
      const alone = ok(await context.client.get(`${context.baseUrl}/videos`, {part: 'statistics', id: publication.remoteId}));
      const item = list(alone.items).map(record).find(row => text(row.id) === publication.remoteId);
      if (item) {
        mine = record(item.statistics);
        await cache.set(key(publication.remoteId), JSON.stringify(mine), STATS_TTL_SECONDS);
      }
    }
    // A video absent from its own answer is gone from the channel.
    if (!mine) throw new AnalyticsCollectionError('malformed', 'YouTube no longer returns the video', {gone: true, deletedOnNetwork: true});
    return mine;
  }
}
