/**
 * Publishes one post to a Facebook Page through the Graph API: text and link, one photo, several photos, a feed video, a Reel and a
 * Story (photo or video). A port of TryPost `FacebookPublisher` (lines 55-917), same call sequence and error mapping.
 *
 * On purpose different from TryPost:
 * - The server never processes media. Images and the Story photo are the Cloudflare URLs `MediaTransforms` builds, a video goes by its
 *   public URL (`file_url`), and a cover is fetched as the JPEG the edge answers and passed on as bytes (no decoding).
 * - The only video bytes that pass through the worker are a Reel Meta refused to fetch by URL: they stream from R2 in ranges (D2).
 * - Decision D5: what Facebook answered is stored (`ctx.once`) before any wait or second call, so a retry never posts twice, and the
 *   upload session of a Reel or Story that failed for good is forgotten so a manual retry starts a fresh one.
 * - The Page token travels in the `Authorization` header (`Bearer` on Graph, `OAuth` on the upload host), never in a URL or body.
 */
import type {Readable} from 'node:stream';

import {
  altTextMaxLength,
  classifyMedia,
  contentTypeNetwork,
  displayLength,
  facebookLinkPreviewUrl,
  isContentType,
  maxContentLength,
  plainText,
  preferredImageDimensions,
} from '@plunk/shared';

import {currentUrl, type MediaFile, type MediaTransforms} from '../media/MediaTransforms.js';
import {ChannelPermissions} from '../social/ChannelPermissions.js';
import {
  type CoverFailureRecord,
  coverDelayUntil,
  coverFailure,
  coverFileReason,
  FACEBOOK_COVER_FAILURE,
  FACEBOOK_COVER_WARNING,
} from './FacebookCover.js';
import {
  FacebookPublishError,
  facebookErrorFor,
  FILE_URL_PROCESSING_ERROR,
  isRetryableUpload,
} from './FacebookErrors.js';
import {assertRuploadUrl} from './FacebookHosts.js';
import {GraphConnectionError, type GraphClient} from './GraphClient.js';
import type {GraphResponse} from './GraphResponse.js';
import {isTransientFailure} from './InstagramErrors.js';
import {networkLimitReset} from './NetworkLimitReset.js';
import type {JsonValue, NetworkPublisher, PublishablePost, PublishContext, PublishResult} from './NetworkPublisher.js';
import {type PostContext, PUBLISH_STEPS, publishSteps} from './PublishCheckpoint.js';
import {createPublishContext} from './PublishContext.js';
import {ContentLimitError, MissingPermissionError, PlatformUnavailableError, TokenExpiredError} from './PublishErrors.js';
import {redactSecrets} from './TokenRedactor.js';

export const VIDEO_UPLOAD_POLL_SECONDS = 5;
export const VIDEO_UPLOAD_MAX_POLLS = 60;
export const UNREACHABLE_RETRY_DELAY_SECONDS = 60;
/** Meta's limit for a video thumbnail: "Maximum thumbnail file size 10MB". */
export const COVER_MAX_BYTES = 10 * 1024 * 1024;
const COVER_DOWNLOAD_TIMEOUT_MS = 120_000;
/** A relayed Reel may run as long as the job (900 s), so its upload is not held to Graph's 120 s. */
const RELAY_TIMEOUT_MS = 880_000;

export const VIDEO_PROCESSING_FAILED = 'Facebook could not process the video. Please try another file.';

type Json = Record<string, unknown>;
type Fields = Record<string, string | null | undefined>;

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const blank = (value: string | null | undefined): boolean => value === null || value === undefined || value.trim() === '';

const itemsOf = (media: unknown): MediaFile[] => (Array.isArray(media) ? (media.filter(isRecord) as MediaFile[]) : []);
const metaOf = (item: MediaFile): Json => (isRecord(item.meta) ? item.meta : {});
const kindOf = (item: MediaFile): 'image' | 'video' | null => {
  const type = (item as Json).type;
  if (type === 'image' || type === 'video') return type;
  const kind = classifyMedia(item.mime_type, item.path);
  return kind === 'image' || kind === 'video' ? kind : null;
};
const isVideo = (item: MediaFile): boolean => kindOf(item) === 'video';
const isImage = (item: MediaFile): boolean => kindOf(item) === 'image';

function altTextFor(item: MediaFile): string | null {
  const alt = metaOf(item).alt_text;
  const max = altTextMaxLength('FACEBOOK');
  if (typeof alt !== 'string' || alt.trim() === '' || max === null) return null;
  return Array.from(alt.trim()).slice(0, max).join('');
}

const coverOf = (item: MediaFile): MediaFile | null => {
  const cover = metaOf(item).cover;
  return isRecord(cover) && (typeof cover.url === 'string' || typeof cover.path === 'string') ? (cover as MediaFile) : null;
};

const filledFields = (fields: Fields): Record<string, string> => Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => !blank(entry[1])));
const stringId = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : typeof value === 'number' ? String(value) : null);

const feedPostResult = (id: string): PublishResult => ({id, url: `https://www.facebook.com/${id}`});
const storyResult = (pageId: string, id: string): PublishResult => ({id, url: `https://www.facebook.com/stories/${pageId}/${id}`});

export interface FacebookPublisherOptions {
  client: GraphClient;
  /** `https://graph.facebook.com/vNN.N`. */
  baseUrl: string;
  transforms: MediaTransforms;
  /** Paths of the videos stored for this post: the only bytes the worker may relay when Meta refuses a Reel's URL. */
  ownedPaths?: readonly string[];
  /** The stored video as a byte stream (D2); defaults to the R2 range relay. */
  relay?: {size(key: string): Promise<number | null>; stream(key: string): Readable};
  /** Downloads a cover image; defaults to the global fetch. */
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
  log?: {warn: (message: string, data?: unknown) => void; error: (message: string, data?: unknown) => void};
}

export class FacebookPublisher implements NetworkPublisher {
  private post!: PublishablePost;
  private ctx!: PublishContext;
  private warnings: string[] = [];

  constructor(private readonly options: FacebookPublisherOptions) {}

  private get client(): GraphClient {
    return this.options.client;
  }

  private get base(): string {
    return this.options.baseUrl;
  }

  private get log(): NonNullable<FacebookPublisherOptions['log']> {
    return this.options.log ?? {warn: () => undefined, error: () => undefined};
  }

  private get meta(): Json {
    return isRecord(this.post.meta) ? this.post.meta : {};
  }

  /** `PublishContentValidator::validate`: nothing is sent when the post cannot go out as it stands. */
  validate(post: PublishablePost): void {
    const type = post.contentType;
    if (!isContentType(type) || contentTypeNetwork(type) !== 'FACEBOOK') return;
    const subject = {platform: post.account.platform, metaLogin: post.account.metaLogin, scopes: post.account.scopes};
    const blocked = ChannelPermissions.blockingFeature(subject, ['publish']);
    if (blocked) throw new MissingPermissionError(ChannelPermissions.reconnectMessage('Facebook', blocked), blocked, 'facebook');
    if (type === 'facebook_story') return;
    const text = this.caption(post);
    if (text !== null && displayLength(text) > maxContentLength('FACEBOOK')) throw new ContentLimitError('The caption is too long for Facebook.', 'facebook');
  }

  private caption(post: PublishablePost): string | null {
    if (post.content === null || post.content === '') return null;
    return plainText(post.content);
  }

  async publish(post: PublishablePost, ctx?: PublishContext): Promise<PublishResult> {
    this.post = post;
    this.ctx = ctx ?? createPublishContext(post, async () => undefined);
    this.warnings = [];
    this.validate(post);

    const pageId = post.account.platformUserId;
    const content = this.caption(post);
    const media = itemsOf(post.media);

    let result: PublishResult;
    switch (post.contentType) {
      case 'facebook_reel':
        result = await this.publishReel(pageId, content, this.requireVideo(media[0], 'Reels'));
        break;
      case 'facebook_story':
        result = await this.publishStory(pageId, this.requireMedia(media[0], 'Stories'));
        break;
      case 'facebook_post':
        result = await this.publishPost(pageId, content, media, this.meta.link_preview !== false);
        break;
      default:
        throw new FacebookPublishError({userMessage: `Unsupported Facebook content type: ${post.contentType ?? ''}`, category: 'media_format'});
    }
    return this.warnings.length === 0 ? result : {...result, media_warnings: [...new Set(this.warnings)]};
  }

  // Feed ------------------------------------------------------------------------------------------------------------------------

  private async publishPost(pageId: string, content: string | null, media: MediaFile[], attachLink: boolean): Promise<PublishResult> {
    if (media.length === 0) return this.publishTextPost(pageId, content, attachLink);
    const first = media[0]!;
    if (isVideo(first)) return this.publishVideoPost(pageId, content, first);
    if (isImage(first) && media.length === 1) return this.publishSingleImagePost(pageId, content, first);
    if (isImage(first)) return this.publishMultiImagePost(pageId, content, media);
    throw new FacebookPublishError({userMessage: 'Unsupported media type for Facebook', category: 'media_format'});
  }

  private async publishTextPost(pageId: string, content: string | null, attachLink: boolean): Promise<PublishResult> {
    if (content === null || blank(content)) {
      throw new FacebookPublishError({userMessage: 'Facebook text posts require content. Please add text to your post.', category: 'media_format'});
    }
    const link = attachLink ? facebookLinkPreviewUrl(content) : null;
    const stored = await this.ctx.once('feed', async () => ({id: this.idOf(link === null ? await this.postTextToFeed(pageId, content, null) : await this.postTextWithLink(pageId, content, link), 'id')}));
    return feedPostResult(stored.id);
  }

  /**
   * Facebook can reject the link and not the post: 1609005 (scrape failed), 1500 (invalid URL) or 200/1609008 (a facebook.com URL). The
   * caption published as plain text before `link` existed, so on those codes the card is dropped and the text is posted once more. Any
   * other error fails the post; the first attempt stays quiet in the log because only the retry says whether the publish failed.
   */
  private async postTextWithLink(pageId: string, content: string, link: string): Promise<GraphResponse> {
    try {
      return await this.postTextToFeed(pageId, content, link, false);
    } catch (error) {
      if (!(error instanceof FacebookPublishError)) throw error;
      if (!error.rejectsLink()) {
        this.log.error('Facebook text post failed', {platform_error_code: error.platformErrorCode, body: redactSecrets(error.rawResponse ?? '')});
        throw error;
      }
      this.log.warn('Facebook rejected the link preview; publishing the text without it', {platform_error_code: error.platformErrorCode, platform_error_subcode: error.platformErrorSubcode});
    }
    return this.postTextToFeed(pageId, content, null);
  }

  /** The Page feed `link` field is what makes Facebook scrape Open Graph and render the preview; a URL left only in `message` is not unfurled. */
  private postTextToFeed(pageId: string, content: string, link: string | null, reportFailure = true): Promise<GraphResponse> {
    return this.postToGraph(`${pageId}/feed`, {message: content, link}, 'text post', {reportFailure});
  }

  private async publishSingleImagePost(pageId: string, content: string | null, item: MediaFile): Promise<PublishResult> {
    const stored = await this.ctx.once('photo', async () => {
      const response = await this.postToGraph(`${pageId}/photos`, {url: this.imageUrl(item), message: content, alt_text_custom: altTextFor(item)}, 'single image post');
      return {id: stringId(response.get('post_id')) ?? this.idOf(response, 'id')};
    });
    return feedPostResult(stored.id);
  }

  /**
   * Every image is uploaded unpublished and then attached to one feed post. An image Facebook rejects is skipped so the rest still goes
   * out; the post only fails when none of them made it. Each upload is stored, so a retry attaches the same photos.
   */
  private async publishMultiImagePost(pageId: string, content: string | null, media: MediaFile[]): Promise<PublishResult> {
    const photoIds: string[] = [];
    let index = 0;
    for (const item of media.filter(isImage)) {
      const stored = await this.ctx.once(`photo_${index++}`, async () => ({id: await this.uploadUnpublishedPhoto(pageId, item)}));
      if (stored.id !== null) photoIds.push(stored.id);
    }
    if (photoIds.length === 0) throw new FacebookPublishError({userMessage: 'Failed to upload any images to Facebook', category: 'server_error'});

    const stored = await this.ctx.once('feed', async () => {
      const attached = Object.fromEntries(photoIds.map((photoId, position) => [`attached_media[${position}]`, JSON.stringify({media_fbid: photoId})]));
      return {id: this.idOf(await this.postToGraph(`${pageId}/feed`, {message: content, ...attached}, 'multi-image post'), 'id')};
    });
    return feedPostResult(stored.id);
  }

  /** The id of an unpublished Page photo, or null when Facebook refused it (a refused photo is skipped, not fatal). */
  private async uploadUnpublishedPhoto(pageId: string, item: MediaFile, url?: string): Promise<string | null> {
    const response = await this.reach(() => this.client.postForm(`${this.base}/${pageId}/photos`, filledFields({url: url ?? this.imageUrl(item), published: 'false', alt_text_custom: altTextFor(item)})), 'image upload');
    const photoId = stringId(response.get('id'));
    if (response.failed || photoId === null) {
      this.log.error('Facebook image upload failed', {status: response.status, body: redactSecrets(response.body)});
      return null;
    }
    return photoId;
  }

  /**
   * A cover that cannot be downloaded or converted, or whose `thumb` Facebook refuses, publishes the video with the cover Facebook picks
   * and says why. The video goes by its public URL; Facebook fetches it.
   */
  private async publishVideoPost(pageId: string, content: string | null, item: MediaFile): Promise<PublishResult> {
    const stored = await this.ctx.once('video', async () => {
      const payload: Fields = {file_url: currentUrl(item), description: content};
      let failure: CoverFailureRecord | null = null;
      let thumb: Uint8Array | null = null;
      try {
        const cover = coverOf(item);
        thumb = cover === null ? null : await this.coverJpeg(cover);
      } catch (error) {
        if (!(error instanceof FacebookPublishError)) throw error;
        failure = coverFailure(coverFileReason(error), error);
      }

      let response: GraphResponse;
      try {
        response = await this.postToGraph(`${pageId}/videos`, payload, 'video post', {reportFailure: false, image: thumb});
      } catch (error) {
        // Meta documents no code of its own for a refused thumbnail; any other refusal would hold the second request too, and sending
        // again after a transient one could post the video twice.
        if (!(error instanceof FacebookPublishError) || thumb === null || !error.rejectsParameter()) {
          if (error instanceof FacebookPublishError) this.log.error('Facebook video post failed', {platform_error_code: error.platformErrorCode, body: redactSecrets(error.rawResponse ?? '')});
          throw error;
        }
        response = await this.postToGraph(`${pageId}/videos`, payload, 'video post');
        failure = coverFailure('refused', error);
      }
      return {id: this.idOf(response, 'id'), cover_failure: failure as JsonValue};
    });

    const result: PublishResult = {id: stored.id, url: `https://www.facebook.com/${pageId}/videos/${stored.id}`};
    return stored.cover_failure === null ? result : {...result, [FACEBOOK_COVER_WARNING]: true, [FACEBOOK_COVER_FAILURE]: stored.cover_failure as Record<string, string>};
  }

  // Reel and Story --------------------------------------------------------------------------------------------------------------

  private async publishReel(pageId: string, content: string | null, item: MediaFile): Promise<PublishResult> {
    const stored = await this.finishResumable(pageId, 'video_reels', item, true, {video_state: 'PUBLISHED', description: content}, 'id', 'reel finish');
    return {id: stored.id, url: `https://www.facebook.com/reel/${stored.id}`};
  }

  private async publishStory(pageId: string, item: MediaFile): Promise<PublishResult> {
    if (isImage(item)) return this.publishPhotoStory(pageId, item);
    const stored = await this.finishResumable(pageId, 'video_stories', item, false, {}, 'post_id', 'story finish');
    return storyResult(pageId, stored.id);
  }

  /**
   * The whole resumable flow stored as one step (D5): once Facebook answered `finish`, a retry returns that answer without polling or
   * calling again. A failure that is final for the session drops the stored session so a manual retry opens a new one.
   */
  private finishResumable(pageId: string, edge: string, item: MediaFile, relayOnRefusal: boolean, extra: Fields, idKey: string, label: string): Promise<{id: string}> {
    return this.ctx.once('finish', async () => {
      try {
        const videoId = await this.uploadVideo(pageId, edge, item, relayOnRefusal);
        const response = await this.postToGraph(`${pageId}/${edge}`, {upload_phase: 'finish', video_id: videoId, ...extra}, label);
        return {id: stringId(response.get(idKey)) ?? videoId};
      } catch (error) {
        return this.forgetUploadOnFailure(error);
      }
    });
  }

  /**
   * A photo story is an unpublished Page photo handed to `photo_stories`. The photo is the 9:16 URL `MediaTransforms.storyImage` builds,
   * fitted on a blurred copy of itself, so an off-ratio photo is not cropped by the network.
   */
  private async publishPhotoStory(pageId: string, item: MediaFile): Promise<PublishResult> {
    const dimensions = preferredImageDimensions('facebook_story');
    const photo = await this.ctx.once('photo', async () => {
      const variant = this.options.transforms.storyImage(item, dimensions);
      if (variant.warning !== undefined) this.warnings.push(variant.warning);
      const id = await this.uploadUnpublishedPhoto(pageId, item, variant.url);
      if (id === null) throw new FacebookPublishError({userMessage: 'Facebook could not upload the story photo.', category: 'server_error'});
      return {id};
    });
    const stored = await this.ctx.once('story', async () => {
      const response = await this.postToGraph(`${pageId}/photo_stories`, {photo_id: photo.id}, 'photo story');
      return {id: stringId(response.get('post_id')) ?? photo.id};
    });
    return storyResult(pageId, stored.id);
  }

  /**
   * Meta's resumable video flow, shared by Reels and Stories. `start` on the Graph edge opens a session and returns a rupload URL; we hand
   * that URL our CDN link and Meta fetches the file itself, so bytes only pass through the worker if Meta refuses a Reel's hosted URL.
   * The fetch is asynchronous, so the caller must not `finish` until the status poll reports the upload complete: finishing an empty
   * session is error 6000. The session and the upload are stored (D5); a session that failed for good is forgotten.
   */
  private async uploadVideo(pageId: string, edge: string, item: MediaFile, relayOnRefusal: boolean): Promise<string> {
    const session = await this.ctx.once('upload_start', () => this.startVideoUpload(pageId, edge));
    await this.ctx.once('upload_sent', async () => {
      try {
        await this.uploadVideoFromUrl(session.upload_url, currentUrl(item));
      } catch (error) {
        if (!relayOnRefusal || !(error instanceof FacebookPublishError) || error.platformErrorCode !== FILE_URL_PROCESSING_ERROR) throw error;
        await this.uploadStoredVideo(session.upload_url, item, error);
      }
      return {sent: true};
    });
    await this.waitForVideoUpload(session.video_id);
    return session.video_id;
  }

  /** A failure that is final for this session (not "try again later") drops the stored session, so a manual retry opens a new one. */
  private async forgetUploadOnFailure(error: unknown): Promise<never> {
    if (error instanceof FacebookPublishError || error instanceof TokenExpiredError) {
      const {upload_start: _start, upload_sent: _sent, ...kept} = publishSteps(this.post.errorContext);
      await this.ctx.remember({[PUBLISH_STEPS]: kept} as PostContext);
    }
    throw error;
  }

  private async startVideoUpload(pageId: string, edge: string): Promise<{video_id: string; upload_url: string}> {
    const response = await this.postToGraph(`${pageId}/${edge}`, {upload_phase: 'start'}, `${edge} start`);
    const videoId = stringId(response.get('video_id'));
    const uploadUrl = response.get('upload_url');
    if (videoId === null || typeof uploadUrl !== 'string' || uploadUrl === '') {
      throw new FacebookPublishError({userMessage: 'Facebook did not start the video upload. Please try again.', category: 'server_error', rawResponse: response.body});
    }
    this.assertUploadHost(uploadUrl);
    return {video_id: videoId, upload_url: uploadUrl};
  }

  /** The `upload_url` must point at Meta's rupload host: anything else would send the Page token and our media URL to a third party. */
  private assertUploadHost(uploadUrl: string): void {
    try {
      assertRuploadUrl(uploadUrl, this.options.env ?? process.env);
    } catch {
      throw new FacebookPublishError({userMessage: 'Facebook returned an invalid upload URL.', category: 'server_error', rawResponse: uploadUrl});
    }
  }

  /** The request is the two headers and no body; Meta fetches `file_url`. */
  private async uploadVideoFromUrl(uploadUrl: string, videoUrl: string): Promise<void> {
    const response = await this.reach(() => this.client.postRaw(uploadUrl, {headers: {Authorization: this.client.oauthAuthorization, file_url: videoUrl}}), 'video upload');
    this.validateVideoUploadResponse(response);
  }

  /** Meta refused to fetch the owned Reel's URL: stream the stored file to the upload host in ranges, without a temporary file (D2). */
  private async uploadStoredVideo(uploadUrl: string, item: MediaFile, hostedFailure: FacebookPublishError): Promise<void> {
    const path = item.path;
    if (typeof path !== 'string' || !(this.options.ownedPaths ?? []).includes(path)) throw hostedFailure;
    // Loaded only here: nothing but a refused Reel reads R2, so a post that never needs it never touches the storage module.
    const relay: NonNullable<FacebookPublisherOptions['relay']> = this.options.relay ?? (await import('../media/MediaRelay.js').then(({r2Reader, relayReadable}) => ({size: (key: string) => r2Reader.size(key), stream: (key: string) => relayReadable(key)})));
    let size: number | null;
    try {
      size = await relay.size(path);
    } catch {
      throw hostedFailure;
    }
    if (size === null) throw hostedFailure;
    const stream = relay.stream(path);
    try {
      const response = await this.reach(
        () => this.client.postRaw(uploadUrl, {headers: {Authorization: this.client.oauthAuthorization, Offset: '0', file_size: String(size), 'Content-Length': String(size), 'Content-Type': 'application/octet-stream'}, body: stream as unknown as BodyInit, stream: true, timeoutMs: RELAY_TIMEOUT_MS}),
        'video upload',
      );
      this.validateVideoUploadResponse(response);
    } finally {
      stream.destroy();
    }
  }

  private validateVideoUploadResponse(response: GraphResponse): void {
    if (response.failed) {
      this.log.error('Facebook video upload failed', {body: redactSecrets(response.body)});
      if (isRetryableUpload(response)) throw new PlatformUnavailableError(`Facebook video upload failed with ${response.status}`, {httpStatus: response.status});
      throw facebookErrorFor(response);
    }
    if (response.get('success') !== true) {
      throw new FacebookPublishError({userMessage: 'Facebook did not accept the video. Please try again.', category: 'server_error', rawResponse: response.body});
    }
  }

  private async waitForVideoUpload(videoId: string): Promise<void> {
    const sleep = this.options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
    for (let attempt = 1; attempt <= VIDEO_UPLOAD_MAX_POLLS; attempt++) {
      if (attempt > 1) await sleep(VIDEO_UPLOAD_POLL_SECONDS * 1000);
      const response = await this.readVideoStatus(videoId, 'video status');
      if (response.failed) {
        if (!isTransientFailure(response)) throw facebookErrorFor(response);
        this.log.warn('Facebook video status check failed transiently', {video_id: videoId, status: response.status, body: redactSecrets(response.body)});
        continue;
      }
      const status = isRecord(response.get('status')) ? (response.get('status') as Json) : {};
      const failure = videoUploadFailure(status);
      if (failure !== null) throw new FacebookPublishError({userMessage: failure, category: 'media_format', rawResponse: response.body});
      if (videoUploadComplete(status)) return;
    }
    throw new FacebookPublishError({userMessage: 'Facebook took too long to fetch the video. Please try again.', category: 'server_error'});
  }

  private readVideoStatus(videoId: string, label: string): Promise<GraphResponse> {
    return this.reach(() => this.client.get(`${this.base}/${videoId}`, {fields: 'status'}), label);
  }

  // The Reel cover ---------------------------------------------------------------------------------------------------------------

  /**
   * Whether Facebook is still processing the published Reel, which may not take a cover yet: every status but `ready` counts as
   * processing (`upload_complete` comes before it).
   *
   * @throws PlatformUnavailableError when the status read fails for now; FacebookPublishError when Facebook refuses the read or the Reel will never be ready.
   */
  async reelIsProcessing(videoId: string): Promise<boolean> {
    const response = await this.readVideoStatus(videoId, 'reel status');
    if (response.failed && isTransientFailure(response)) {
      throw new PlatformUnavailableError(`Facebook reel status failed for now: ${redactSecrets(response.body)}`, {httpStatus: response.status});
    }
    if (response.failed) throw facebookErrorFor(response);
    const status = isRecord(response.get('status')) ? (response.get('status') as Json) : {};
    const videoStatus = typeof status.video_status === 'string' ? status.video_status : '';
    if (videoStatus === 'error' || videoStatus === 'expired') {
      throw new FacebookPublishError({userMessage: `Facebook could not process the Reel (${videoStatus})`, category: 'media_format'});
    }
    return videoStatus !== 'ready';
  }

  /**
   * Sets a published Reel's cover as its preferred thumbnail (`/{video-id}/thumbnails`); the Reel takes none when it is published.
   *
   * @throws PlatformUnavailableError for a failure a later try may fix, with the wait until the network's own reset when it sent one.
   */
  async setReelCover(videoId: string, cover: MediaFile): Promise<void> {
    await this.postToGraph(`${videoId}/thumbnails`, {is_preferred: 'true'}, 'reel cover', {image: await this.coverJpeg(cover), imageField: 'source', transientFailsForNow: true});
  }

  /**
   * The cover as JPEG bytes within Facebook's thumbnail limit. The edge converts (`MediaTransforms.cover`); the worker only checks what
   * came back is a JPEG of up to 10 MB.
   *
   * @throws FacebookPublishError when it cannot be downloaded (server error, tried again) or is not a usable JPEG (media format).
   */
  private async coverJpeg(cover: MediaFile): Promise<Uint8Array> {
    const variant = this.options.transforms.cover('FACEBOOK', cover);
    if (variant === null) throw new FacebookPublishError({userMessage: 'The cover image could not be made a JPEG for Facebook.', category: 'media_format'});
    let bytes: Uint8Array;
    try {
      const response = await (this.options.fetch ?? globalThis.fetch)(variant.url, {signal: AbortSignal.timeout(COVER_DOWNLOAD_TIMEOUT_MS), redirect: 'error'});
      if (!response.ok) throw new Error(`status ${response.status}`);
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw new FacebookPublishError({userMessage: 'Failed to download the cover image for Facebook', category: 'server_error'});
    }
    if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new FacebookPublishError({userMessage: 'The cover image is not an image Facebook takes.', category: 'media_format'});
    if (bytes.length > COVER_MAX_BYTES) throw new FacebookPublishError({userMessage: 'The cover image is too large for Facebook (max 10 MB).', category: 'media_format'});
    return bytes;
  }

  // Calls -----------------------------------------------------------------------------------------------------------------------

  private imageUrl(item: MediaFile): string {
    const variant = this.options.transforms.imageFor('FACEBOOK', item);
    if (variant.warning !== undefined) this.warnings.push(variant.warning);
    return variant.url;
  }

  private idOf(response: GraphResponse, key: string): string {
    const id = stringId(response.get(key));
    if (id === null) {
      throw new FacebookPublishError({userMessage: 'Facebook accepted the post but sent no id. Check the Page before trying again.', category: 'unknown', rawResponse: response.body});
    }
    return id;
  }

  private requireMedia(item: MediaFile | undefined, format: string): MediaFile {
    if (item === undefined || (!isVideo(item) && !isImage(item))) {
      throw new FacebookPublishError({userMessage: `Facebook ${format} require an image or a video file.`, category: 'media_format'});
    }
    return item;
  }

  private requireVideo(item: MediaFile | undefined, format: string): MediaFile {
    if (item === undefined || !isVideo(item)) throw new FacebookPublishError({userMessage: `Facebook ${format} require a video file.`, category: 'media_format'});
    return item;
  }

  /**
   * POST a form payload to a Graph edge and turn any failure into the typed error, logging the redacted body under `label` first. An
   * `image` (JPEG bytes) goes as a multipart file named `imageField` next to the payload; blank fields are left out. With
   * `transientFailsForNow`, a failure a later try may fix is thrown as unavailable instead.
   */
  private async postToGraph(
    path: string,
    payload: Fields,
    label: string,
    options: {reportFailure?: boolean; image?: Uint8Array | null; imageField?: string; transientFailsForNow?: boolean} = {},
  ): Promise<GraphResponse> {
    const url = `${this.base}/${path}`;
    const fields = filledFields(payload);
    const response = await this.reach(
      () => (options.image ? this.client.postMultipart(url, fields, {field: options.imageField ?? 'thumb', bytes: options.image, filename: 'cover.jpg', type: 'image/jpeg'}) : this.client.postForm(url, fields)),
      label,
    );
    if (!response.failed) return response;
    if (options.transientFailsForNow === true && isTransientFailure(response)) {
      throw new PlatformUnavailableError(`Facebook ${label} failed for now: ${redactSecrets(response.body)}`, {httpStatus: response.status, retryDelaySeconds: coverDelayUntil(networkLimitReset(response))});
    }
    if (options.reportFailure !== false) this.log.error(`Facebook ${label} failed`, {status: response.status, body: redactSecrets(response.body)});
    throw facebookErrorFor(response);
  }

  /**
   * A connection that never completes says nothing about the post or the token, so it is rescheduled instead of reported as an
   * unexpected failure. The message is redacted before it reaches the error context or the logs.
   */
  private async reach(request: () => Promise<GraphResponse>, label: string): Promise<GraphResponse> {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof GraphConnectionError)) throw error;
      throw new PlatformUnavailableError(`Facebook ${label} unreachable: ${redactSecrets(error.message)}`, {retryDelaySeconds: UNREACHABLE_RETRY_DELAY_SECONDS});
    }
  }
}

/**
 * The user-facing reason the upload failed, or null while it is still healthy. Meta reports a processing failure as an `error` object
 * on the phase, not always as `status: error`, so the message is checked first.
 */
function videoUploadFailure(status: Json): string | null {
  const phase = (name: string): Json => (isRecord(status[name]) ? (status[name] as Json) : {});
  const detail = [phase('processing_phase'), phase('uploading_phase')].map(entry => (isRecord(entry.error) ? entry.error.message : undefined)).find(message => typeof message === 'string' && message !== '');
  if (typeof detail === 'string') return detail;
  if (status.video_status === 'error' || status.video_status === 'expired') return VIDEO_PROCESSING_FAILED;
  if (phase('uploading_phase').status === 'error' || phase('processing_phase').status === 'error') return VIDEO_PROCESSING_FAILED;
  return null;
}

function videoUploadComplete(status: Json): boolean {
  const uploading = isRecord(status.uploading_phase) ? status.uploading_phase : {};
  return uploading.status === 'complete' || status.video_status === 'upload_complete' || status.video_status === 'ready';
}
