/**
 * Pinterest: followers, `pins` discovery (walks every pin: it cannot stop at the cutoff) and `pins/{id}/analytics` (`INV-M 2.6`).
 * Impressions, saves and clicks are a rolling 90 days; comments and reactions are lifetime.
 */
import {AnalyticsCollectionError, httpFailure} from '../AnalyticsErrors.js';
import type {CollectorAccount} from '../CollectorRegistry.js';
import {type MetricMap, put, withEngagements} from '../metrics.js';
import {list, parseTime, record, subjectOf, text} from './common.js';
import type {CollectorContext, DiscoveredPublication, FollowerCollector, FollowerReading, MeasuredPublication, MetricsCollector, MetricsReading, PublicationCollector, PublicationPage, PublicationQuery} from './types.js';

function ok(response: Parameters<typeof httpFailure>[0]): Record<string, unknown> {
  if (response.failed) throw httpFailure(response, 'Pinterest');
  return record(response.json());
}

export class PinterestFollowerCollector implements FollowerCollector {
  constructor(private readonly account: CollectorAccount) {}
  async collect(context: CollectorContext): Promise<FollowerReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'followers');
    const body = ok(await context.client.get(`${context.baseUrl}/user_account`, {}));
    if (typeof body.follower_count !== 'number') throw new AnalyticsCollectionError('malformed', 'Pinterest returned no follower count');
    return {followers: body.follower_count, precision: 'exact'};
  }
}

/** The documented sizes first, the original last. */
const SIZES = ['600x', '400x300', '150x150', '1200x', 'originals'];

function thumbnail(media: Record<string, unknown>): string | null {
  const images = record(media.images);
  for (const size of SIZES) {
    const url = text(record(images[size]).url);
    if (url) return url;
  }
  return null;
}

export class PinterestPublicationCollector implements PublicationCollector {
  /** Pins are not in date order: a page across the cutoff only skips the old pins and the walk goes on to the end. */
  readonly canStopAtTarget = false;
  constructor(private readonly account: CollectorAccount) {}

  async page(context: CollectorContext, query: PublicationQuery): Promise<PublicationPage> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_history');
    const parameters: Record<string, string> = {page_size: '250', pin_filter: 'exclude_repins'};
    if (query.cursor) parameters.bookmark = query.cursor;
    const response = await context.client.get(`${context.baseUrl}/pins`, parameters);
    if (response.failed && query.cursor && response.status === 400) throw new AnalyticsCollectionError('invalid_cursor', 'Pinterest rejected the saved bookmark');
    const body = ok(response);
    const publications: DiscoveredPublication[] = [];
    let undated = 0;
    for (const raw of list(body.items)) {
      const row = record(raw);
      const publishedAt = parseTime(row.created_at);
      if (publishedAt === null) {
        undated += 1;
        continue;
      }
      if (query.cutoff && publishedAt <= query.cutoff) continue;
      const media = record(row.media);
      const mediaType = text(media.media_type);
      const id = text(row.id) ?? '';
      publications.push({
        remoteId: id,
        publishedAt,
        contentType: mediaType === 'video' ? 'video' : mediaType === 'multiple_images' || mediaType === 'multiple_mixed' || mediaType === 'carousel' ? 'carousel' : 'image',
        providerContentType: mediaType,
        permalink: `https://www.pinterest.com/pin/${id}/`,
        excerpt: text(row.title) ?? text(row.description),
        previewMetadata: {thumbnail_url: thumbnail(media)},
      });
    }
    const next = text(body.bookmark);
    return {publications, nextCursor: next, exhausted: next === null, undated, reachedCutoff: false};
  }
}

const BASE_METRICS = ['IMPRESSION', 'SAVE', 'PIN_CLICK', 'OUTBOUND_CLICK', 'SAVE_RATE', 'TOTAL_COMMENTS', 'TOTAL_REACTIONS'];
const VIDEO_METRICS = ['VIDEO_MRC_VIEW', 'VIDEO_AVG_WATCH_TIME', 'VIDEO_10S_VIEW', 'QUARTILE_95_PERCENT_VIEW', 'VIDEO_V50_WATCH_TIME'];

export class PinterestMetricsCollector implements MetricsCollector {
  constructor(private readonly account: CollectorAccount) {}

  async collect(context: CollectorContext, publication: MeasuredPublication, observationDate: string): Promise<MetricsReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_insights');
    const end = new Date(`${observationDate}T00:00:00Z`);
    const start = new Date(end.getTime() - 89 * 86_400_000);
    const video = publication.contentType === 'video' || publication.contentType === 'short';
    const response = await context.client.get(`${context.baseUrl}/pins/${publication.remoteId}/analytics`, {
      start_date: start.toISOString().slice(0, 10),
      end_date: observationDate,
      metric_types: [...BASE_METRICS, ...(video ? VIDEO_METRICS : [])].join(','),
    });
    if (response.failed) throw await this.failure(context, publication, response);
    const all = record(record(response.json()).all);
    const summary = record(all.summary_metrics);
    const lifetime = record(all.lifetime_metrics);
    const rolling = {timeBasis: 'rolling_90_days'} as const;
    const metrics: MetricMap = {};
    put(metrics, 'impressions', summary.IMPRESSION, 'IMPRESSION', rolling);
    put(metrics, 'saves', summary.SAVE, 'SAVE', rolling);
    put(metrics, 'pin_clicks', summary.PIN_CLICK, 'PIN_CLICK', rolling);
    put(metrics, 'outbound_clicks', summary.OUTBOUND_CLICK, 'OUTBOUND_CLICK', rolling);
    if (typeof summary.SAVE_RATE === 'number') put(metrics, 'save_rate', summary.SAVE_RATE * 100, 'SAVE_RATE', {...rolling, unit: 'percent'});
    put(metrics, 'video_views', summary.VIDEO_MRC_VIEW, 'VIDEO_MRC_VIEW', rolling);
    put(metrics, 'average_video_play_time_milliseconds', summary.VIDEO_AVG_WATCH_TIME, 'VIDEO_AVG_WATCH_TIME', {...rolling, unit: 'milliseconds'});
    put(metrics, 'video_views_10_seconds', summary.VIDEO_10S_VIEW, 'VIDEO_10S_VIEW', rolling);
    put(metrics, 'video_views_95_percent', summary.QUARTILE_95_PERCENT_VIEW, 'QUARTILE_95_PERCENT_VIEW', rolling);
    put(metrics, 'total_play_time_milliseconds', summary.VIDEO_V50_WATCH_TIME, 'VIDEO_V50_WATCH_TIME', {...rolling, unit: 'milliseconds'});
    put(metrics, 'comments', lifetime.TOTAL_COMMENTS, 'TOTAL_COMMENTS');
    put(metrics, 'reactions', lifetime.TOTAL_REACTIONS, 'TOTAL_REACTIONS');
    if (Object.keys(metrics).length === 0) throw new AnalyticsCollectionError('malformed', 'Pinterest returned no supported metric');
    return {metrics: withEngagements(metrics)};
  }

  /** A 404 on the analytics is an exclusion only if the pin itself is gone and the account's pin list still answers. */
  private async failure(context: CollectorContext, publication: MeasuredPublication, response: Parameters<typeof httpFailure>[0]): Promise<AnalyticsCollectionError> {
    const error = httpFailure(response, 'Pinterest');
    if (response.status !== 404) return error;
    const pin = await context.client.get(`${context.baseUrl}/pins/${publication.remoteId}`, {});
    if (pin.status !== 404) return error;
    const pins = await context.client.get(`${context.baseUrl}/pins`, {page_size: '1'});
    return pins.failed ? error : new AnalyticsCollectionError('malformed', error.message, {gone: true, deletedOnNetwork: true});
  }
}
