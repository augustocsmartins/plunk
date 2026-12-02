/**
 * Publishes one post to TikTok through the Content Posting API: a video (`/post/publish/video/init/`) or a carousel of photos
 * (`/post/publish/content/init/`), both pulled by TikTok from a public URL, then the status of the publish until TikTok says it is out.
 * A port of TryPost `TikTokPublisher`: the same call sequence, the same checkpoint right after the init, the same status schedule
 * (a first check after 5 s, then 30 s, 1 min and one a minute, within an hour, as `PlatformUnavailableError` with the delay of each
 * attempt), the same reading of a refused status (pending for five minutes, never a second init) and the same error mapping.
 *
 * On purpose different from TryPost:
 * - The server never processes media. A photo wider than 1080 px (or of unknown size, or not a JPEG/WebP) goes as the JPEG Cloudflare
 *   Images answers at 1080 px; TryPost downloaded it, resized it and hosted a copy to delete later. No derivative exists, so none is kept.
 * - The video is pulled from its own public URL; the media domain has to be verified in TikTok's portal (`url_ownership_unverified`).
 * - Decision D5: a connection that drops while the init is in flight is not sent again (TikTok may have accepted it): the post fails
 *   with the "check your profile" message. A connection that drops on a status check is only a late check.
 * - The 64-bit video id is read from the text of the answer: a JavaScript number cannot hold it.
 * - The token travels in the `Authorization` header (as everywhere), never in a body or URL.
 */
import {contentTypeNetwork, displayLength, displayTextFor, isContentType, maxContentLength, requiredMetaViolation, sanitizeContent} from '@plunk/shared';
import signale from 'signale';

import {currentUrl, type MediaFile, MediaTransforms} from '../media/MediaTransforms.js';
import {messageFor} from '../posts/PostErrors.js';
import {ChannelPermissions} from '../social/ChannelPermissions.js';
import {GraphClient, GraphConnectionError} from './GraphClient.js';
import type {GraphResponse} from './GraphResponse.js';
import {MEDIA_WARNINGS_RESULT, type NetworkPublisher, type PublishablePost, type PublishContext, type PublishResult} from './NetworkPublisher.js';
import {ContentLimitError, MissingPermissionError, PlatformUnavailableError, TokenExpiredError} from './PublishErrors.js';
import {TIKTOK_INIT_AT, TIKTOK_PUBLISH_ID, TIKTOK_STATUS, tiktokInitAt, tiktokPublishId} from './PublishCheckpoint.js';
import {createPublishContext} from './PublishContext.js';
import {
  TIKTOK_UNCONFIRMED_MESSAGE,
  TikTokPublishError,
  tiktokErrorFor,
  tiktokFailReason,
  tiktokPublishStatus,
  tiktokUnconfirmed,
} from './TikTokErrors.js';

/** The seconds after TikTok accepted a publish at which its status is checked; after the last one, once a minute. */
export const TIKTOK_STATUS_CHECKS_SECONDS = [5, 30, 60] as const;
export const TIKTOK_STATUS_CHECK_INTERVAL_SECONDS = 60;
export const TIKTOK_STATUS_WINDOW_SECONDS = 3600;
/** The checks after the first, which runs in the publish itself: the two other early ones, then one a minute until the window closes. */
export const TIKTOK_STATUS_MAX_RETRIES = 2 + (TIKTOK_STATUS_WINDOW_SECONDS - TIKTOK_STATUS_CHECKS_SECONDS[2]) / TIKTOK_STATUS_CHECK_INTERVAL_SECONDS;
/**
 * How long a status TikTok refuses still counts as TikTok not knowing the publish yet. It refused publish ids it had published in the
 * same second (TryPost, October 2026), so a refusal fails the post only after this, and never sends it again.
 */
export const TIKTOK_STATUS_UNCONFIRMED_SECONDS = 300;
/** TikTok takes photos up to this width (`picture_size_check_failed` above it) and only these formats. */
export const TIKTOK_PHOTO_MAX_WIDTH = 1080;
const PHOTO_MIMES = ['image/jpeg', 'image/webp'];

export interface TikTokPublisherOptions {
  client: GraphClient;
  /** `https://open.tiktokapis.com/v2`. */
  baseUrl: string;
  transforms: MediaTransforms;
  /** The wait before the first status check (tests pass a spy that moves the clock). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  log?: {warn: (message: string, data?: unknown) => void; error: (message: string, data?: unknown) => void};
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const itemsOf = (media: unknown): MediaFile[] => (Array.isArray(media) ? (media.filter(isRecord) as MediaFile[]) : []);
const kindOf = (item: MediaFile): 'video' | 'image' | 'other' => {
  const type = (item as Json).type;
  if (type === 'video' || type === 'image') return type;
  const mime = (item.mime_type ?? '').split(';')[0]!.trim().toLowerCase();
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('image/')) return 'image';
  return /\.(mp4|mov|webm|m4v)$/i.test(item.path ?? '') ? 'video' : /\.(jpe?g|png|webp|heic|heif|gif)$/i.test(item.path ?? '') ? 'image' : 'other';
};

/** `TikTokPublisher::postUrl`: the video's page, or the profile while the video id is still unknown; null without a username. */
export function tiktokPostUrl(username: string | null | undefined, videoId: string | null = null): string | null {
  if (typeof username !== 'string' || username === '') return null;
  return videoId !== null ? `https://www.tiktok.com/@${username}/video/${videoId}` : `https://www.tiktok.com/@${username}`;
}

/**
 * The public video id of a status answer: the first of `publicaly_available_post_id` (TikTok's own spelling), as a string of digits, or
 * null. It is read from the text: the id is a 64-bit integer that JSON.parse would round.
 */
export function tiktokVideoIdFrom(response: GraphResponse): string | null {
  const match = /"publicaly_available_post_id"\s*:\s*\[\s*(?:"(\d+)"|(\d+))\s*[,\]]/.exec(response.body);
  return match?.[1] ?? match?.[2] ?? null;
}

const asBoolean = (value: unknown): boolean => value === true;

export class TikTokPublisher implements NetworkPublisher {
  private post!: PublishablePost;
  private ctx!: PublishContext;
  private warnings: string[] = [];
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;
  private readonly log: NonNullable<TikTokPublisherOptions['log']>;

  constructor(private readonly options: TikTokPublisherOptions) {
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? {warn: (message, data) => signale.warn(message, data), error: (message, data) => signale.error(message, data)};
  }

  private get meta(): Json {
    return isRecord(this.post.meta) ? this.post.meta : {};
  }

  /** `PublishContentValidator::validate` for TikTok: nothing is sent when the post cannot go out as it stands. */
  validate(post: PublishablePost): void {
    const type = post.contentType;
    if (!isContentType(type) || contentTypeNetwork(type) !== 'TIKTOK') return;
    const blocked = ChannelPermissions.blockingFeature({platform: post.account.platform, metaLogin: post.account.metaLogin, scopes: post.account.scopes}, ['publish']);
    if (blocked) throw new MissingPermissionError(ChannelPermissions.reconnectMessage('TikTok', blocked), blocked, 'tiktok');
    const text = displayTextFor(post.content ?? '', 'TIKTOK');
    const limit = maxContentLength('TIKTOK');
    if (displayLength(text) > limit) throw new ContentLimitError(`The text is too long for TikTok (limit ${limit} characters).`, 'tiktok');
  }

  async publish(post: PublishablePost, ctx?: PublishContext): Promise<PublishResult> {
    this.post = post;
    this.ctx = ctx ?? createPublishContext(post, async () => undefined);
    this.warnings = [];
    this.validate(post);

    const content = sanitizeContent(post.content ?? '', 'TIKTOK');

    // A publish TikTok already accepted is only asked about: the init is never sent twice.
    const accepted = tiktokPublishId(post.errorContext);
    if (accepted !== null) return this.complete(accepted, tiktokInitAt(post.errorContext) ?? (await this.rememberPublishId(accepted)));

    const media = itemsOf(post.media);
    if (media.length === 0) throw new TikTokPublishError({userMessage: 'TikTok requires media (video or photos) to publish.', category: 'media_format'});
    const first = kindOf(media[0]!);
    if (first === 'video') return this.publishVideo(media[0]!, content);
    if (first === 'image') return this.publishPhotos(media.filter(item => kindOf(item) === 'image'), content);
    throw new TikTokPublishError({userMessage: 'TikTok only supports video or image content.', category: 'media_format'});
  }

  /**
   * The public video id TikTok reports for a published post's publish id. TikTok sends it only once the post clears moderation, which
   * can take hours; null while it has not, and when TikTok cannot be reached or refuses.
   */
  async publicVideoId(publishId: string): Promise<string | null> {
    let response: GraphResponse;
    try {
      response = await this.options.client.postJson(`${this.options.baseUrl}/post/publish/status/fetch/`, {publish_id: publishId});
    } catch (error) {
      if (error instanceof GraphConnectionError) return null;
      throw error;
    }
    return response.failed ? null : tiktokVideoIdFrom(response);
  }

  /**
   * The privacy level the user picked. TikTok's UX guideline 2b forbids any default: the composer enforces the same rule, this is the
   * safety net for jobs that bypass it.
   */
  private privacyLevel(): string {
    const violation = requiredMetaViolation('TIKTOK', null, this.meta, 'tiktok_video');
    if (violation !== null) throw new TikTokPublishError({userMessage: messageFor(violation.code), category: 'content_policy'});
    return this.meta.privacy_level as string;
  }

  private brandFlags(): Json {
    return {
      ...(asBoolean(this.meta.brand_content_toggle) ? {brand_content_toggle: true} : {}),
      ...(asBoolean(this.meta.brand_organic_toggle) ? {brand_organic_toggle: true} : {}),
    };
  }

  /** A video's caption goes in `title` (TikTok caps it at 2200 characters). */
  private videoPostInfo(content: string, coverOffsetMs: number | null): Json {
    return {
      title: content,
      privacy_level: this.privacyLevel(),
      disable_duet: !asBoolean(this.meta.allow_duet),
      disable_comment: !asBoolean(this.meta.allow_comments),
      disable_stitch: !asBoolean(this.meta.allow_stitch),
      ...(asBoolean(this.meta.is_aigc) ? {is_aigc: true} : {}),
      ...this.brandFlags(),
      ...(coverOffsetMs === null ? {} : {video_cover_timestamp_ms: coverOffsetMs}),
    };
  }

  /** A carousel's caption goes in `description`; `title` is a separate 90-character headline that is not offered. Duet, stitch and AI do not apply. */
  private photoPostInfo(content: string): Json {
    return {
      description: content,
      privacy_level: this.privacyLevel(),
      disable_comment: !asBoolean(this.meta.allow_comments),
      ...this.brandFlags(),
      // Auto-add music is only for photos.
      ...(asBoolean(this.meta.auto_add_music) ? {auto_add_music: true} : {}),
    };
  }

  private coverOffsetMs(video: MediaFile): number | null {
    const offset = isRecord(video.meta) ? video.meta.cover_offset_ms : undefined;
    return typeof offset === 'number' && Number.isInteger(offset) && offset >= 0 ? offset : null;
  }

  private async publishVideo(video: MediaFile, content: string): Promise<PublishResult> {
    const response = await this.init('video', '/post/publish/video/init/', {
      post_info: this.videoPostInfo(content, this.coverOffsetMs(video)),
      source_info: {source: 'PULL_FROM_URL', video_url: currentUrl(video)},
    });
    return this.afterInit(response);
  }

  private async publishPhotos(images: MediaFile[], content: string): Promise<PublishResult> {
    if (images.length === 0) throw new TikTokPublishError({userMessage: 'No valid images found for TikTok photo post', category: 'media_format'});
    const response = await this.init('photo', '/post/publish/content/init/', {
      post_info: this.photoPostInfo(content),
      source_info: {source: 'PULL_FROM_URL', photo_cover_index: 0, photo_images: images.map(image => this.photoUrl(image))},
      post_mode: 'DIRECT_POST',
      media_type: 'PHOTO',
    });
    return this.afterInit(response);
  }

  /**
   * The URL TikTok pulls for a photo. TikTok refuses a photo wider than 1080 px (`picture_size_check_failed`) and takes only JPEG and WebP, and
   * it fetches the bytes itself, so a photo outside the spec is the JPEG Cloudflare Images answers at 1080 px; one inside it goes as it is.
   */
  private photoUrl(image: MediaFile): string {
    const width = isRecord(image.meta) ? Number(image.meta.width) : NaN;
    const mime = (image.mime_type ?? '').split(';')[0]!.trim().toLowerCase();
    if (Number.isFinite(width) && width > 0 && width <= TIKTOK_PHOTO_MAX_WIDTH && PHOTO_MIMES.includes(mime)) return currentUrl(image);
    const variant = this.options.transforms.imageFor('TIKTOK', image);
    if (variant.warning) this.warnings.push(variant.warning);
    return variant.url;
  }

  /**
   * The init call. A dropped connection is not retried: TikTok may have accepted the publish, and the answer that names its id is lost, so
   * sending it again could post twice (decision D5).
   */
  private async init(label: string, path: string, body: Json): Promise<GraphResponse> {
    let response: GraphResponse;
    try {
      response = await this.options.client.postJson(`${this.options.baseUrl}${path}`, body);
    } catch (error) {
      if (!(error instanceof GraphConnectionError)) throw error;
      this.log.error(`TikTok ${label} publish: no answer`, {message: error.message});
      throw new TikTokPublishError({userMessage: TIKTOK_UNCONFIRMED_MESSAGE, category: 'unknown'});
    }
    if (response.failed) {
      this.log.error(`TikTok ${label} publish failed`, {status: response.status, body: response.body});
      throw tiktokErrorFor(response);
    }
    return response;
  }

  private async afterInit(response: GraphResponse): Promise<PublishResult> {
    const publishId = this.requirePublishId(response.get('data.publish_id'));
    const initAt = await this.rememberPublishId(publishId);
    // TikTok may not know a publish id it has just returned yet: the first check waits a few seconds.
    await this.sleep(TIKTOK_STATUS_CHECKS_SECONDS[0] * 1000);
    return this.complete(publishId, initAt);
  }

  private requirePublishId(value: unknown): string {
    if (typeof value === 'string' && value !== '') return value;
    throw new TikTokPublishError({userMessage: 'TikTok did not return a publish_id', category: 'server_error'});
  }

  /**
   * Stores the publish id before any status check, so a crash after the init resumes without creating a second publish, with the moment
   * the checks are timed from. A resume whose checkpoint has no such moment (written before it existed, or reset by a manual retry)
   * starts it there.
   */
  private async rememberPublishId(publishId: string): Promise<Date> {
    const initAt = this.now();
    await this.ctx.remember({[TIKTOK_PUBLISH_ID]: publishId, [TIKTOK_INIT_AT]: initAt.toISOString()});
    return initAt;
  }

  private async complete(publishId: string, initAt: Date): Promise<PublishResult> {
    const response = await this.waitForPublishStatus(publishId, initAt);
    const videoId = tiktokVideoIdFrom(response);
    const result: PublishResult = {id: videoId ?? publishId, url: tiktokPostUrl(this.post.account.username, videoId)};
    return this.warnings.length === 0 ? result : {...result, [MEDIA_WARNINGS_RESULT]: [...new Set(this.warnings)]};
  }

  /**
   * A refused status fetch is not a failed publish: TikTok has refused publish ids it went on to publish. It is checked again until
   * {@link TIKTOK_STATUS_UNCONFIRMED_SECONDS}, then fails without sending the post again. Only a refusal the user must fix (permissions, an
   * account barred from posting) fails at once. A rejected post comes back as a FAILED status with its `fail_reason`.
   */
  private async waitForPublishStatus(publishId: string, initAt: Date): Promise<GraphResponse> {
    let response: GraphResponse;
    try {
      response = await this.options.client.postJson(`${this.options.baseUrl}/post/publish/status/fetch/`, {publish_id: publishId});
    } catch (error) {
      if (!(error instanceof GraphConnectionError)) throw error;
      throw this.pendingPublish(publishId, initAt);
    }

    if (response.failed) {
      if (response.tooManyRequests || response.serverError) throw this.pendingPublish(publishId, initAt, response.status);
      const refusal = tiktokErrorFor(response);
      if (refusal instanceof TokenExpiredError) throw refusal;
      if (refusal.category === 'permission' || refusal.category === 'content_policy') throw refusal;
      if (this.secondsSince(initAt) < TIKTOK_STATUS_UNCONFIRMED_SECONDS) throw this.pendingPublish(publishId, initAt, response.status);
      throw tiktokUnconfirmed(refusal);
    }

    const rawStatus = response.get('data.status');
    const status = typeof rawStatus === 'string' ? rawStatus : '';
    switch (tiktokPublishStatus(status)) {
      case 'PUBLISH_COMPLETE':
        return response;
      case 'FAILED': {
        const reason = response.get('data.fail_reason');
        throw tiktokFailReason(typeof reason === 'string' ? reason : 'Unknown error', response.body);
      }
      default:
        throw this.pendingPublish(publishId, initAt, null, status !== '' ? status : null);
    }
  }

  private pendingPublish(publishId: string, initAt: Date, httpStatus: number | null = null, status: string | null = null): PlatformUnavailableError {
    return new PlatformUnavailableError(`TikTok is still processing publish_id ${publishId}`, {
      httpStatus,
      context: {[TIKTOK_PUBLISH_ID]: publishId, ...(status === null ? {} : {[TIKTOK_STATUS]: status})},
      retryDelaySeconds: this.secondsUntilNextStatusCheck(initAt),
      maxRetries: TIKTOK_STATUS_MAX_RETRIES,
    });
  }

  /** The seconds to the next check: the next of 5 s, 30 s and 1 min after the init, then the next whole minute. */
  private secondsUntilNextStatusCheck(initAt: Date): number {
    const elapsed = this.secondsSince(initAt);
    const next = TIKTOK_STATUS_CHECKS_SECONDS.find(seconds => seconds > elapsed) ?? (Math.floor(elapsed / TIKTOK_STATUS_CHECK_INTERVAL_SECONDS) + 1) * TIKTOK_STATUS_CHECK_INTERVAL_SECONDS;
    return Math.max(1, next - elapsed);
  }

  private secondsSince(moment: Date): number {
    return Math.max(0, Math.trunc((this.now().getTime() - moment.getTime()) / 1000));
  }
}
