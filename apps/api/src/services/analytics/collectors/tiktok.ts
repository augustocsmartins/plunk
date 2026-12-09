/** TikTok: followers, `video/list` discovery and `video/query` metrics (`INV-M 2.4`). Only four metrics exist; reach is never collected. */
import {AnalyticsCollectionError, tiktokFailure} from '../AnalyticsErrors.js';
import type {CollectorAccount} from '../CollectorRegistry.js';
import {type MetricMap, put, withEngagements} from '../metrics.js';
import {list, parseTime, record, subjectOf, text} from './common.js';
import type {CollectorContext, DiscoveredPublication, FollowerCollector, FollowerReading, MeasuredPublication, MetricsCollector, MetricsReading, PublicationCollector, PublicationPage, PublicationQuery} from './types.js';

const MAX_COUNT = 20;
const LIST_FIELDS = 'id,title,video_description,create_time,duration,cover_image_url,share_url';

function ok(response: Parameters<typeof tiktokFailure>[0]): Record<string, unknown> {
  const failure = tiktokFailure(response);
  if (failure) throw failure;
  return record(response.json());
}

const cursorRefused = (response: Parameters<typeof tiktokFailure>[0]): boolean => {
  const code = String(response.get('error.code') ?? '');
  const message = String(response.get('error.message') ?? '');
  return (code !== '' && code !== 'ok' && /cursor/i.test(`${code} ${message}`)) || (response.status === 400 && /cursor/i.test(`${code} ${message}`));
};

export class TikTokFollowerCollector implements FollowerCollector {
  constructor(private readonly account: CollectorAccount) {}
  async collect(context: CollectorContext): Promise<FollowerReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'followers');
    const body = ok(await context.client.get(`${context.baseUrl}/user/info/`, {fields: 'follower_count'}));
    const value = record(record(body.data).user).follower_count;
    if (typeof value !== 'number') throw new AnalyticsCollectionError('malformed', 'TikTok returned no follower count');
    return {followers: value, precision: 'exact'};
  }
}

/** The moment a signed cover URL stops working (`x-expires` or `expires`, epoch seconds). */
export function coverExpiry(url: string | null): Date | null {
  if (!url) return null;
  try {
    const parameters = new URL(url).searchParams;
    const raw = parameters.get('x-expires') ?? parameters.get('expires');
    return raw && /^\d+$/.test(raw) ? new Date(Number(raw) * 1000) : null;
  } catch {
    return null;
  }
}

export class TikTokPublicationCollector implements PublicationCollector {
  readonly canStopAtTarget = true;
  constructor(private readonly account: CollectorAccount) {}

  async page(context: CollectorContext, query: PublicationQuery): Promise<PublicationPage> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_history');
    const response = await context.client.postJson(`${context.baseUrl}/video/list/?fields=${LIST_FIELDS}`, {max_count: MAX_COUNT, ...(query.cursor ? {cursor: Number(query.cursor)} : {})});
    if (query.cursor && cursorRefused(response)) throw new AnalyticsCollectionError('invalid_cursor', 'TikTok rejected the saved cursor');
    const data = record(ok(response).data);
    const publications: DiscoveredPublication[] = [];
    let undated = 0;
    let reachedCutoff = false;
    for (const raw of list(data.videos).slice(0, MAX_COUNT)) {
      const row = record(raw);
      const publishedAt = parseTime(row.create_time);
      if (publishedAt === null) {
        undated += 1;
        continue;
      }
      if (query.cutoff && publishedAt <= query.cutoff) {
        reachedCutoff = true;
        continue;
      }
      const cover = text(row.cover_image_url);
      publications.push({
        remoteId: text(row.id) ?? '',
        publishedAt,
        // TikTok does not report a type: every row is a video.
        contentType: 'video',
        contentTypeReported: false,
        permalink: text(row.share_url),
        excerpt: text(row.video_description) ?? text(row.title),
        previewMetadata: {thumbnail_url: cover, thumbnail_expires_at: coverExpiry(cover)?.toISOString() ?? null},
        providerMetadata: {duration: typeof row.duration === 'number' ? row.duration : null},
      });
    }
    const more = data.has_more === true && data.cursor !== undefined && data.cursor !== null;
    return {publications, nextCursor: more && !reachedCutoff ? String(data.cursor) : null, exhausted: !more, undated, reachedCutoff};
  }
}

export class TikTokMetricsCollector implements MetricsCollector {
  constructor(private readonly account: CollectorAccount) {}

  async collect(context: CollectorContext, publication: MeasuredPublication): Promise<MetricsReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_insights');
    let videoId = publication.remoteId;
    let resolvedRemoteId: string | undefined;
    // A post tracked by its publish id has no public video id until moderation ends.
    if (!/^\d+$/.test(videoId)) {
      const status = ok(await context.client.postJson(`${context.baseUrl}/post/publish/status/fetch/`, {publish_id: videoId}));
      // The field is spelled this way by the API.
      const id = text(list(record(status.data).publicaly_available_post_id)[0]);
      if (!id) throw new AnalyticsCollectionError('delayed', 'TikTok has not published the video id yet');
      videoId = id;
      resolvedRemoteId = id;
    }
    const body = ok(await context.client.postJson(`${context.baseUrl}/video/query/?fields=id,view_count,like_count,comment_count,share_count`, {filters: {video_ids: [videoId]}}));
    const video = list(record(body.data).videos).map(record).find(row => text(row.id) === videoId);
    if (!video) throw new AnalyticsCollectionError('malformed', 'TikTok did not return the video');
    const metrics: MetricMap = {};
    put(metrics, 'views', video.view_count, 'view_count');
    put(metrics, 'reactions', video.like_count, 'like_count');
    put(metrics, 'comments', video.comment_count, 'comment_count');
    put(metrics, 'shares', video.share_count, 'share_count');
    if (Object.keys(metrics).length === 0) throw new AnalyticsCollectionError('malformed', 'TikTok returned no supported metric');
    return {metrics: withEngagements(metrics), ...(resolvedRemoteId ? {resolvedRemoteId} : {})};
  }
}
