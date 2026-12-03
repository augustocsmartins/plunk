/**
 * Instagram (both logins), Facebook Pages and Threads: followers, discovery and per-post metrics (`INV-M 2.1-2.3`).
 * Endpoints, fields and mappings are the ones TryPost's collectors call; Telegram has none.
 */
import {ChannelPermissions} from '../../social/ChannelPermissions.js';
import {AnalyticsCollectionError, graphCode} from '../AnalyticsErrors.js';
import type {CollectorAccount} from '../CollectorRegistry.js';
import {type MetricMap, put, withEngagements} from '../metrics.js';
import {graphNextCursor, insightValues, list, metaBody, parseTime, record, subjectOf, text} from './common.js';
import type {
  CollectorContext,
  DiscoveredPublication,
  FollowerCollector,
  FollowerReading,
  MeasuredPublication,
  MetricsCollector,
  MetricsReading,
  PublicationCollector,
  PublicationContentType,
  PublicationPage,
  PublicationQuery,
} from './types.js';

const PAGE_SIZE = 50;
const url = (context: CollectorContext, path: string) => `${context.baseUrl}/${path}`;

/** Missing fields are never a measured zero (`missing follower fields are unavailable`). */
function followerCount(body: Record<string, unknown>, label: string): number {
  const value = body.followers_count;
  if (typeof value !== 'number') throw new AnalyticsCollectionError('malformed', `${label} returned no follower count`);
  return value;
}

// Instagram ------------------------------------------------------------------------------------------------------------------------

export class InstagramFollowerCollector implements FollowerCollector {
  constructor(private readonly account: CollectorAccount) {}
  async collect(context: CollectorContext): Promise<FollowerReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'followers');
    const body = metaBody(await context.client.get(url(context, this.account.platformUserId), {fields: 'followers_count'}), 'Instagram');
    return {followers: followerCount(body, 'Instagram'), precision: 'exact'};
  }
}

const INSTAGRAM_FIELDS = 'id,caption,media_type,media_url,permalink,thumbnail_url,timestamp';

export class InstagramPublicationCollector implements PublicationCollector {
  readonly canStopAtTarget = true;
  constructor(private readonly account: CollectorAccount) {}

  private get facebookLogin(): boolean {
    return this.account.metaLogin === 'UNIFIED';
  }

  async page(context: CollectorContext, query: PublicationQuery): Promise<PublicationPage> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_history');
    const fields = this.facebookLogin ? `${INSTAGRAM_FIELDS},media_product_type` : INSTAGRAM_FIELDS;
    const parameters: Record<string, string> = {fields, limit: String(PAGE_SIZE)};
    if (query.cursor) parameters.after = query.cursor;
    const response = await context.client.get(url(context, `${this.account.platformUserId}/media`), parameters);
    if (response.failed && query.cursor && response.status === 400 && graphCode(response) === 100) throw new AnalyticsCollectionError('invalid_cursor', 'Instagram rejected the saved cursor');
    const body = metaBody(response, 'Instagram');

    const publications: DiscoveredPublication[] = [];
    let undated = 0;
    let reachedCutoff = false;
    if (query.firstPage) publications.push(...(await this.stories(context)));
    for (const raw of list(body.data)) {
      const row = record(raw);
      const publishedAt = parseTime(row.timestamp);
      if (publishedAt === null) {
        undated += 1;
        continue;
      }
      if (query.cutoff && publishedAt <= query.cutoff) {
        reachedCutoff = true;
        continue;
      }
      publications.push(this.publication(row, publishedAt));
    }
    const next = graphNextCursor(body);
    return {publications, nextCursor: reachedCutoff ? null : next, exhausted: next === null, undated, reachedCutoff};
  }

  /** Instagram only returns a story for 24 hours, so the first page of every run captures them; a refusal is swallowed. */
  private async stories(context: CollectorContext): Promise<DiscoveredPublication[]> {
    const response = await context.client.get(url(context, `${this.account.platformUserId}/stories`), {fields: INSTAGRAM_FIELDS, limit: '100'});
    if (response.failed) {
      const code = graphCode(response);
      if (response.status === 403 || response.status === 400 || code === 10 || code === 200 || code === 100) return [];
      throw metaBodyError(response);
    }
    const out: DiscoveredPublication[] = [];
    for (const raw of list(record(response.json()).data)) {
      const row = record(raw);
      const publishedAt = parseTime(row.timestamp);
      if (publishedAt === null) continue;
      out.push({...this.publication({...row, media_type: 'STORY'}, publishedAt), expiresAt: new Date(publishedAt.getTime() + 24 * 3_600_000)});
    }
    return out;
  }

  private publication(row: Record<string, unknown>, publishedAt: Date): DiscoveredPublication {
    const providerType = text(row.media_type);
    const product = text(row.media_product_type);
    return {
      remoteId: text(row.id) ?? '',
      publishedAt,
      contentType: this.contentType(providerType, product),
      providerContentType: providerType,
      permalink: text(row.permalink),
      excerpt: text(row.caption),
      previewMetadata: {media_url: text(row.media_url), thumbnail_url: text(row.thumbnail_url)},
    };
  }

  private contentType(type: string | null, product: string | null): PublicationContentType {
    if (type === 'STORY' || product === 'STORY') return 'story';
    if (type === 'REELS' || product === 'REELS') return 'reel';
    if (type === 'CAROUSEL_ALBUM') return 'carousel';
    if (type === 'VIDEO') return this.facebookLogin ? 'video' : 'reel';
    if (type === 'IMAGE') return 'image';
    return 'unknown';
  }
}

function metaBodyError(response: Parameters<typeof metaBody>[0]): AnalyticsCollectionError {
  try {
    metaBody(response);
  } catch (error) {
    return error as AnalyticsCollectionError;
  }
  return new AnalyticsCollectionError('malformed', 'Unexpected answer');
}

const STORY_ACTIONS: Record<string, string> = {TAP_FORWARD: 'story_taps_forward', TAP_BACK: 'story_taps_back', TAP_EXIT: 'story_exits', SWIPE_FORWARD: 'story_swipes_forward'};

export class InstagramMetricsCollector implements MetricsCollector {
  constructor(private readonly account: CollectorAccount) {}

  async collect(context: CollectorContext, publication: MeasuredPublication): Promise<MetricsReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_insights');
    const story = publication.contentType === 'story';
    const reel = publication.contentType === 'reel';
    const endpoint = url(context, `${publication.remoteId}/insights`);
    const required = story ? 'reach,views,replies' : 'reach,views,likes,comments,shares,saved';

    const response = await context.client.get(endpoint, {metric: required});
    if (response.failed) throw await this.failure(context, publication, response, story);
    const values = insightValues(metaBody(response, 'Instagram'));
    const optionalMetrics = story
      ? ['shares', 'total_interactions', 'reposts', 'follows', 'profile_visits', 'profile_activity']
      : reel
        ? ['total_interactions', 'reposts', 'ig_reels_video_view_total_time', 'ig_reels_avg_watch_time']
        : ['total_interactions', 'reposts', 'follows', 'profile_visits', 'profile_activity'];
    Object.assign(values, await this.optional(context, endpoint, optionalMetrics));

    const metrics: MetricMap = {};
    const names: Array<[string, string, string]> = [
      ['reach', 'reach', 'reach'], ['views', 'views', 'views'], ['likes', 'reactions', 'likes'], ['comments', 'comments', 'comments'], ['replies', 'comments', 'replies'],
      ['shares', 'shares', 'shares'], ['saved', 'saves', 'saved'], ['reposts', 'reposts', 'reposts'], ['total_interactions', 'total_interactions', 'total_interactions'],
      ['follows', 'follows', 'follows'], ['profile_visits', 'profile_visits', 'profile_visits'], ['profile_activity', 'profile_activity', 'profile_activity'],
    ];
    for (const [provider, key] of names) if (values[provider] !== undefined) put(metrics, key, values[provider], provider);
    put(metrics, 'watch_time_milliseconds', values.ig_reels_video_view_total_time, 'ig_reels_video_view_total_time', {unit: 'milliseconds'});
    put(metrics, 'average_watch_time_milliseconds', values.ig_reels_avg_watch_time, 'ig_reels_avg_watch_time', {unit: 'milliseconds'});
    if (story) await this.navigation(context, endpoint, metrics);
    return {metrics: withEngagements(metrics)};
  }

  /** Tries the optional metrics together; if refused, one by one, ignoring the ones the network refuses (permission or malformed). */
  private async optional(context: CollectorContext, endpoint: string, metrics: string[]): Promise<Record<string, number>> {
    const together = await context.client.get(endpoint, {metric: metrics.join(',')});
    if (!together.failed) return insightValues(record(together.json()));
    const failure = metaBodyError(together);
    if (!['permission', 'malformed'].includes(failure.category)) throw failure;
    const out: Record<string, number> = {};
    for (const metric of metrics) {
      const one = await context.client.get(endpoint, {metric});
      if (!one.failed) Object.assign(out, insightValues(record(one.json())));
      else if (!['permission', 'malformed'].includes(metaBodyError(one).category)) throw metaBodyError(one);
    }
    return out;
  }

  private async navigation(context: CollectorContext, endpoint: string, metrics: MetricMap): Promise<void> {
    const response = await context.client.get(endpoint, {metric: 'navigation', breakdown: 'story_navigation_action_type'});
    if (response.failed) {
      if (['permission', 'malformed'].includes(metaBodyError(response).category)) return;
      throw metaBodyError(response);
    }
    const row = record(list(record(response.json()).data)[0]);
    const total = record(row.total_value);
    let sum = 0;
    let seen = false;
    for (const breakdown of list(total.breakdowns)) {
      for (const result of list(record(breakdown).results)) {
        const entry = record(result);
        const action = text(list(entry.dimension_values)[0]);
        const key = action ? STORY_ACTIONS[action] : undefined;
        if (key && typeof entry.value === 'number') {
          put(metrics, key, entry.value, 'navigation');
          sum += entry.value;
          seen = true;
        }
      }
    }
    if (typeof total.value === 'number') put(metrics, 'story_navigation', total.value, 'navigation');
    else if (seen) put(metrics, 'story_navigation', sum, 'navigation');
  }

  /**
   * A refused read is an exclusion only when the object is truly gone: Graph 100/33, the object lookup says so too, and the account's
   * media list still answers with the same token. Stories are never checked (they expire on their own).
   */
  private async failure(context: CollectorContext, publication: MeasuredPublication, response: Parameters<typeof metaBody>[0], story: boolean): Promise<AnalyticsCollectionError> {
    const error = metaBodyError(response);
    if (!error.missingObject || story) return error;
    const lookup = await context.client.get(url(context, publication.remoteId), {fields: 'id'});
    const gone = lookup.failed && metaBodyError(lookup).missingObject;
    if (!gone) return error;
    const account = await context.client.get(url(context, `${this.account.platformUserId}/media`), {fields: 'id', limit: '1'});
    return account.failed ? error : new AnalyticsCollectionError('malformed', error.message, {gone: true, deletedOnNetwork: true, missingObject: true});
  }
}

// Facebook -------------------------------------------------------------------------------------------------------------------------

export class FacebookFollowerCollector implements FollowerCollector {
  constructor(private readonly account: CollectorAccount) {}
  async collect(context: CollectorContext): Promise<FollowerReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'followers');
    const body = metaBody(await context.client.get(url(context, this.account.platformUserId), {fields: 'followers_count'}), 'Facebook');
    return {followers: followerCount(body, 'Facebook'), precision: 'exact'};
  }
}

const FACEBOOK_FIELDS = 'id,message,created_time,permalink_url,status_type,attachments{media_type,type,url,media,target,subattachments}';

export class FacebookPublicationCollector implements PublicationCollector {
  readonly canStopAtTarget = true;
  constructor(private readonly account: CollectorAccount) {}

  async page(context: CollectorContext, query: PublicationQuery): Promise<PublicationPage> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_history');
    const parameters: Record<string, string> = {fields: FACEBOOK_FIELDS, limit: String(PAGE_SIZE)};
    if (query.cursor) parameters.after = query.cursor;
    const response = await context.client.get(url(context, `${this.account.platformUserId}/published_posts`), parameters);
    if (response.failed && query.cursor && response.status === 400 && graphCode(response) === 100) throw new AnalyticsCollectionError('invalid_cursor', 'Facebook rejected the saved cursor');
    const body = metaBody(response, 'Facebook');
    const publications: DiscoveredPublication[] = [];
    let undated = 0;
    let reachedCutoff = false;
    for (const raw of list(body.data)) {
      const row = record(raw);
      const publishedAt = parseTime(row.created_time);
      if (publishedAt === null) {
        undated += 1;
        continue;
      }
      if (query.cutoff && publishedAt <= query.cutoff) {
        reachedCutoff = true;
        continue;
      }
      publications.push(await this.publication(context, row, publishedAt));
    }
    const next = graphNextCursor(body);
    return {publications, nextCursor: reachedCutoff ? null : next, exhausted: next === null, undated, reachedCutoff};
  }

  private async publication(context: CollectorContext, row: Record<string, unknown>, publishedAt: Date): Promise<DiscoveredPublication> {
    const attachment = record(list(record(row.attachments).data)[0]);
    const subattachments = list(record(attachment.subattachments).data);
    const type = `${text(attachment.media_type) ?? ''} ${text(attachment.type) ?? ''} ${text(attachment.url) ?? ''}`.toLowerCase();
    let contentType: PublicationContentType = 'text';
    if (subattachments.length > 1) contentType = 'carousel';
    else if (type.includes('reel')) contentType = 'reel';
    else if (type.includes('video')) contentType = 'video';
    else if (type.includes('photo') || type.includes('image')) contentType = 'image';
    else if (type.includes('link') || type.includes('share')) contentType = 'link';
    else if (Object.keys(attachment).length === 0) contentType = 'text';

    const target = record(attachment.target);
    const providerMetadata: Record<string, unknown> = {};
    if (contentType === 'video' || contentType === 'reel') providerMetadata.video_id = text(target.id);
    if (contentType === 'image' && subattachments.length <= 1) providerMetadata.photo_id = text(target.id);
    const preview: Record<string, unknown> = {media_url: text(record(record(attachment.media).image).src)};
    if (providerMetadata.video_id) {
      // A video's miniature is hydrated on top; losing it keeps the publication.
      const hydrate = await context.client.get(url(context, String(providerMetadata.video_id)), {fields: 'picture,permalink_url'}).catch(() => null);
      if (hydrate && !hydrate.failed) preview.thumbnail_url = text(record(hydrate.json()).picture);
    }
    return {
      remoteId: text(row.id) ?? '',
      publishedAt,
      contentType,
      providerContentType: text(row.status_type),
      permalink: text(row.permalink_url),
      excerpt: text(row.message),
      previewMetadata: preview,
      providerMetadata,
    };
  }
}

const FACEBOOK_METRICS = {
  post: 'post_media_view,post_total_media_view_unique,post_reactions_like_total,post_clicks',
  video: 'fb_reels_total_plays,post_video_likes_by_reaction_type,post_video_social_actions',
  story: 'page_story_impressions_by_story_id,page_story_impressions_by_story_id_unique,story_interaction,pages_fb_story_thread_lightweight_reactions,pages_fb_story_replies,pages_fb_story_shares',
} as const;

export class FacebookMetricsCollector implements MetricsCollector {
  constructor(private readonly account: CollectorAccount) {}

  async collect(context: CollectorContext, publication: MeasuredPublication): Promise<MetricsReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_insights');
    const story = publication.contentType === 'story';
    // A video found by discovery is listed under its post id; its insights live on the video the attachment points to.
    const attachedVideo = (publication.providerMetadata as {video_id?: string} | null)?.video_id;
    const readId = !story && attachedVideo ? attachedVideo : publication.remoteId;
    const video = !story && !readId.includes('_');
    const kind = story ? 'story' : video ? 'video' : 'post';
    const metrics: MetricMap = {};
    let refused: AnalyticsCollectionError | null = null;

    // Each read stands alone: insights are refused to small Pages and `comments` is user content.
    const attempt = async <T>(run: () => Promise<T>): Promise<T | null> => {
      try {
        return await run();
      } catch (error) {
        if (error instanceof AnalyticsCollectionError && (error.category === 'permission' || error.category === 'malformed')) {
          if (error.category === 'permission') refused = error;
          if (error.missingObject || error.gone) {
            const confirmed = await this.confirmGone(context, {...publication, remoteId: readId}, error, video);
            if (confirmed.deletedOnNetwork) throw confirmed;
          }
          return null;
        }
        throw error;
      }
    };

    const values: Record<string, number> = {};
    if (ChannelPermissionsExtended(this.account)) {
      const path = `${readId}/${video ? 'video_insights' : 'insights'}`;
      const insights = await attempt(async () => insightValues(metaBody(await context.client.get(url(context, path), {metric: FACEBOOK_METRICS[kind], period: 'lifetime'}), 'Facebook')));
      Object.assign(values, insights ?? {});
    } else {
      refused = new AnalyticsCollectionError('permission', 'The channel did not grant the read_insights permission');
    }

    let reactions: number | null = null;
    let comments: number | null = null;
    let shares: number | null = null;
    if (kind === 'post') {
      const node = await attempt(async () => metaBody(await context.client.get(url(context, publication.remoteId), {fields: 'reactions.limit(0).summary(total_count),shares'}), 'Facebook'));
      if (node) {
        const total = record(record(node.reactions).summary).total_count;
        reactions = typeof total === 'number' ? total : null;
        const count = record(node.shares).count;
        shares = typeof count === 'number' ? count : null;
      }
      const commentNode = await attempt(async () => metaBody(await context.client.get(url(context, publication.remoteId), {fields: 'comments.limit(0).summary(total_count)'}), 'Facebook'));
      const commentTotal = record(record(commentNode?.comments).summary).total_count;
      comments = typeof commentTotal === 'number' ? commentTotal : null;
    }

    put(metrics, 'impressions', story ? values.page_story_impressions_by_story_id : values.post_media_view, story ? 'page_story_impressions_by_story_id' : 'post_media_view');
    put(metrics, 'reach', story ? values.page_story_impressions_by_story_id_unique : values.post_total_media_view_unique, story ? 'page_story_impressions_by_story_id_unique' : 'post_total_media_view_unique');
    put(metrics, 'views', values.fb_reels_total_plays, 'fb_reels_total_plays');
    put(metrics, 'reactions', reactions ?? values.post_reactions_like_total ?? values.post_video_likes_by_reaction_type ?? values.pages_fb_story_thread_lightweight_reactions, reactions !== null ? 'reactions' : 'post_reactions_like_total');
    put(metrics, 'comments', comments ?? values.pages_fb_story_replies, comments !== null ? 'comments' : 'pages_fb_story_replies');
    put(metrics, 'shares', shares ?? values.pages_fb_story_shares, shares !== null ? 'shares' : 'pages_fb_story_shares');
    put(metrics, 'clicks', values.post_clicks, 'post_clicks');
    put(metrics, 'total_interactions', story ? values.story_interaction : values.post_video_social_actions, story ? 'story_interaction' : 'post_video_social_actions');

    if (Object.keys(metrics).length === 0) {
      if (refused) throw refused;
      throw new AnalyticsCollectionError('malformed', 'Facebook returned no supported metric');
    }
    return {metrics: withEngagements(metrics)};
  }

  /**
   * An id of a post is confirmed gone through its insights (the node answers code 10 for missing permission too); a video through its
   * node; and the Page's own list must still answer. A Reel answering `malformed` already counts as a possible exclusion.
   */
  private async confirmGone(context: CollectorContext, publication: MeasuredPublication, error: AnalyticsCollectionError, video: boolean): Promise<AnalyticsCollectionError> {
    const probe = video
      ? await context.client.get(url(context, publication.remoteId), {fields: 'id'})
      : await context.client.get(url(context, `${publication.remoteId}/insights`), {metric: 'post_media_view', period: 'lifetime'});
    const missing = probe.failed && (metaBodyError(probe).missingObject || (video && publication.contentType === 'reel' && metaBodyError(probe).category === 'malformed'));
    if (!missing) return error;
    const page = await context.client.get(url(context, `${this.account.platformUserId}/published_posts`), {fields: 'id', limit: '1'});
    return page.failed ? error : new AnalyticsCollectionError('malformed', error.message, {gone: true, deletedOnNetwork: true, missingObject: true});
  }
}

/** The insights tab of the Graph needs `read_insights` on top of the basic read; without it only the node counts are read. */
const ChannelPermissionsExtended = (account: CollectorAccount): boolean => ChannelPermissions.permits(subjectOf(account), 'post_insights_extended');

// Threads --------------------------------------------------------------------------------------------------------------------------

export class ThreadsFollowerCollector implements FollowerCollector {
  constructor(private readonly account: CollectorAccount) {}
  async collect(context: CollectorContext): Promise<FollowerReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'followers');
    const body = metaBody(await context.client.get(url(context, `${this.account.platformUserId}/threads_insights`), {metric: 'followers_count'}), 'Threads');
    const value = record(record(list(body.data)[0]).total_value).value;
    if (typeof value !== 'number') throw new AnalyticsCollectionError('malformed', 'Threads returned no follower count');
    return {followers: value, precision: 'exact'};
  }
}

const THREADS_FIELDS = 'id,media_product_type,media_type,media_url,permalink,text,timestamp,thumbnail_url,is_quote_post,poll_attachment';

export class ThreadsPublicationCollector implements PublicationCollector {
  readonly canStopAtTarget = true;
  constructor(private readonly account: CollectorAccount) {}

  async page(context: CollectorContext, query: PublicationQuery): Promise<PublicationPage> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_history');
    const parameters: Record<string, string> = {fields: THREADS_FIELDS, limit: String(PAGE_SIZE)};
    if (query.cursor) parameters.after = query.cursor;
    const response = await context.client.get(url(context, `${this.account.platformUserId}/threads`), parameters);
    if (response.failed && query.cursor && response.status === 400 && graphCode(response) === 100) throw new AnalyticsCollectionError('invalid_cursor', 'Threads rejected the saved cursor');
    const body = metaBody(response, 'Threads');
    const publications: DiscoveredPublication[] = [];
    let undated = 0;
    let reachedCutoff = false;
    for (const raw of list(body.data)) {
      const row = record(raw);
      const publishedAt = parseTime(row.timestamp);
      if (publishedAt === null) {
        undated += 1;
        continue;
      }
      if (query.cutoff && publishedAt <= query.cutoff) {
        reachedCutoff = true;
        continue;
      }
      const type = text(row.media_type);
      const poll = Object.keys(record(row.poll_attachment)).length > 0;
      publications.push({
        remoteId: text(row.id) ?? '',
        publishedAt,
        contentType: poll ? 'poll' : type === 'VIDEO' ? 'video' : type === 'IMAGE' ? 'image' : type === 'CAROUSEL_ALBUM' ? 'carousel' : 'text',
        providerContentType: type,
        permalink: text(row.permalink),
        excerpt: text(row.text),
        previewMetadata: {media_url: text(row.media_url), thumbnail_url: text(row.thumbnail_url)},
        providerMetadata: poll ? {poll: record(row.poll_attachment)} : null,
      });
    }
    const next = graphNextCursor(body);
    return {publications, nextCursor: reachedCutoff ? null : next, exhausted: next === null, undated, reachedCutoff};
  }
}

export class ThreadsMetricsCollector implements MetricsCollector {
  constructor(private readonly account: CollectorAccount) {}

  async collect(context: CollectorContext, publication: MeasuredPublication): Promise<MetricsReading> {
    AnalyticsCollectionError.unlessPermitted(subjectOf(this.account), 'post_insights');
    const values = insightValues(metaBody(await context.client.get(url(context, `${publication.remoteId}/insights`), {metric: 'views,likes,replies,reposts,quotes'}), 'Threads'));
    const metrics: MetricMap = {};
    put(metrics, 'views', values.views, 'views');
    put(metrics, 'reactions', values.likes, 'likes');
    put(metrics, 'comments', values.replies, 'replies');
    put(metrics, 'shares', values.reposts, 'reposts');
    put(metrics, 'quotes', values.quotes, 'quotes');
    if (Object.keys(metrics).length === 0) throw new AnalyticsCollectionError('malformed', 'Threads returned no supported metric');
    const reading: MetricsReading = {metrics: withEngagements(metrics)};
    // A poll's result is read while it is open; it is merged into the publication's metadata.
    const known = record(publication.providerMetadata).poll;
    if (publication.contentType === 'poll' && record(known).closed !== true) {
      const poll = await context.client.get(url(context, publication.remoteId), {fields: 'poll_attachment'});
      if (!poll.failed) {
        const attachment = record(record(poll.json()).poll_attachment);
        if (Object.keys(attachment).length > 0) reading.providerMetadata = {poll: {...attachment, closed: parseTime(attachment.expiration_timestamp) !== null && parseTime(attachment.expiration_timestamp)! <= context.now}};
      }
    }
    return reading;
  }
}
