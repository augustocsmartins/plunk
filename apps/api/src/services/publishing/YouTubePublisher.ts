/**
 * Publishes one video to a YouTube channel: a Short or a normal video, through the resumable upload of the Data API. A port of TryPost
 * `YouTubePublisher` (the Google client it uses is replaced by the protocol itself, `uploadType=resumable`).
 *
 * On purpose different from TryPost:
 * - The video never touches the disk (decision D2): it streams from R2 in blocks of at most 10 MB (`MediaRelay`), one block in memory,
 *   each sent with its own `Content-Range`. A video is as long as the job lets it be (900 s).
 * - Decision D5: the upload session is stored when it opens and the video id when the upload ends (`ctx.once`), so a retry resumes the
 *   session (asking YouTube what it already holds) or, with the id stored, never uploads again. TryPost starts over on every retry.
 * - A normal video (`youtube_video`, decision D1) goes the same way and answers with its watch address; TryPost has only Shorts.
 * - The token travels in the `Authorization` header, never in a URL or body, and the session address must be one of Google's hosts.
 * - TryPost sets no tags and neither do we. A 5xx (or a dropped connection) on the LAST block is not retried: the video may already
 *   exist, so it fails with "check your channel" (as TryPost); a manual retry then asks the stored session before sending anything.
 */
import {
  classifyMedia,
  contentTypeNetwork,
  displayLength,
  isContentType,
  maxContentLength,
  plainText,
  youtubeCategoryId,
  youtubeDescription,
  youtubeDescriptionViolation,
  youtubeMissingTitleViolation,
  youtubeTitle,
  youtubeTitleViolation,
  YOUTUBE_LICENSES,
  YOUTUBE_PRIVACY_STATUSES,
} from '@plunk/shared';

import {type MediaFile, MediaTransforms} from '../media/MediaTransforms.js';
import type {MediaRelayErrorCode, RelayBlock} from '../media/MediaRelay.js';
import {ChannelPermissions} from '../social/ChannelPermissions.js';
import {GraphResponse} from './GraphResponse.js';
import type {NetworkPublisher, PublishablePost, PublishContext, PublishResult} from './NetworkPublisher.js';
import {type PostContext, PUBLISH_STEPS, publishSteps} from './PublishCheckpoint.js';
import {createPublishContext} from './PublishContext.js';
import {ContentLimitError, MissingPermissionError, PlatformUnavailableError} from './PublishErrors.js';
import {isServerFailure, UPLOAD_UNCONFIRMED_MESSAGE, youtubeErrorFor, YouTubePublishError, youtubeUploadErrorFor} from './YouTubeErrors.js';
import {redactSecrets} from './TokenRedactor.js';

/** Under this many bytes the file cannot be a video (TryPost aborts the upload). */
export const MIN_VIDEO_BYTES = 1024;
/** `thumbnails.set` takes an image of up to 50 MB. */
export const COVER_MAX_BYTES = 50 * 1024 * 1024;
/** A block of up to 10 MB must reach YouTube within this time; the job as a whole stops at 900 s. */
const BLOCK_TIMEOUT_MS = 240_000;
/** Any single call other than a block of the video: the cover jobs make two or three of them, so they stay under the job's 900 s. */
export const CALL_TIMEOUT_MS = 120_000;
/** How many times one block is sent again when YouTube keeps only part of it. */
const MAX_BLOCK_RESENDS = 5;
const GOOGLE_HOSTS = ['googleapis.com', 'google.com', 'googleusercontent.com', 'youtube.com'];

export const DESCRIPTION_MESSAGES: Record<string, string> = {
  'posts.form.youtube.description_max': 'The YouTube description must not exceed 5,000 bytes.',
  'posts.form.youtube.description_invalid': 'The YouTube description must be valid text.',
  'posts.form.youtube.title_invalid': 'The YouTube title cannot contain < or >.',
  'posts.form.youtube.title_required': 'Add a title for the video, or write the post text.',
};

export type ProcessingStatus = 'processing' | 'succeeded' | 'failed' | 'terminated';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const itemsOf = (media: unknown): MediaFile[] => (Array.isArray(media) ? (media.filter(isRecord) as MediaFile[]) : []);
const isVideo = (item: MediaFile): boolean => {
  const type = (item as Json).type;
  return type === 'video' || (type !== 'image' && classifyMedia(item.mime_type, item.path) === 'video');
};

export interface YouTubePublisherOptions {
  accessToken: string;
  /** `https://www.googleapis.com/youtube/v3`. */
  baseUrl: string;
  /** Paths of the videos stored for this post: the only bytes the worker may relay to YouTube. */
  ownedPaths?: readonly string[];
  /** The stored video (D2); defaults to the R2 range relay. */
  relay?: {size(key: string): Promise<number | null>; blocks(key: string, from?: number): AsyncIterable<RelayBlock>};
  /** Cover images; defaults to the Cloudflare Images variants of the install. */
  transforms?: MediaTransforms;
  fetch?: typeof globalThis.fetch;
  /** Hosts an upload session may live on (a suffix each); Google's by default. */
  uploadHosts?: readonly string[];
  log?: {warn: (message: string, data?: unknown) => void; error: (message: string, data?: unknown) => void};
}

type Relay = NonNullable<YouTubePublisherOptions['relay']>;

export class YouTubePublisher implements NetworkPublisher {
  private post!: PublishablePost;
  private ctx!: PublishContext;

  constructor(private readonly options: YouTubePublisherOptions) {}

  private get log(): NonNullable<YouTubePublisherOptions['log']> {
    return this.options.log ?? {warn: () => undefined, error: () => undefined};
  }

  private get http(): typeof globalThis.fetch {
    return this.options.fetch ?? globalThis.fetch;
  }

  private get uploadBase(): string {
    return this.options.baseUrl.replace('/youtube/v3', '/upload/youtube/v3');
  }

  private get meta(): Json {
    return isRecord(this.post.meta) ? this.post.meta : {};
  }

  private get authorization(): string {
    return `Bearer ${this.options.accessToken}`;
  }

  /** `PublishContentValidator::validate`: nothing is sent when the post cannot go out as it stands. */
  validate(post: PublishablePost): void {
    const type = post.contentType;
    if (!isContentType(type) || contentTypeNetwork(type) !== 'YOUTUBE') return;
    const subject = {platform: post.account.platform, metaLogin: post.account.metaLogin, scopes: post.account.scopes};
    const blocked = ChannelPermissions.blockingFeature(subject, ['publish']);
    if (blocked) throw new MissingPermissionError(ChannelPermissions.reconnectMessage('YouTube', blocked), blocked, 'youtube');
    const text = this.caption(post);
    if (displayLength(text) > maxContentLength('YOUTUBE')) throw new ContentLimitError('The caption is too long for YouTube.', 'youtube');
  }

  private caption(post: PublishablePost): string {
    return post.content === null || post.content === '' ? '' : plainText(post.content);
  }

  async publish(post: PublishablePost, ctx?: PublishContext): Promise<PublishResult> {
    this.post = post;
    this.ctx = ctx ?? createPublishContext(post, async () => undefined);
    this.validate(post);

    const type = post.contentType;
    if (type !== 'youtube_short' && type !== 'youtube_video') {
      throw new YouTubePublishError({userMessage: `Unsupported YouTube content type: ${type ?? ''}`, category: 'media_format'});
    }
    const isShort = type === 'youtube_short';
    const content = this.caption(post);
    const description = this.descriptionOf(content);

    const first = itemsOf(post.media)[0];
    if (first === undefined) throw new YouTubePublishError({userMessage: isShort ? 'YouTube Shorts requires a video to publish.' : 'YouTube requires a video to publish.', category: 'media_format'});
    if (!isVideo(first)) throw new YouTubePublishError({userMessage: isShort ? 'YouTube Shorts only supports video content.' : 'YouTube only supports video content.', category: 'media_format'});

    const missingTitle = youtubeMissingTitleViolation(this.meta, content);
    if (missingTitle !== null) throw new YouTubePublishError({userMessage: DESCRIPTION_MESSAGES[missingTitle.code]!, category: 'content_policy'});

    // D5: the id YouTube answers is stored before anything else happens, so a retry never uploads the same video twice.
    const stored = await this.ctx.once('upload', async () => ({id: await this.upload(first, content, description)}));
    return {id: stored.id, url: isShort ? `https://www.youtube.com/shorts/${stored.id}` : `https://www.youtube.com/watch?v=${stored.id}`};
  }

  private descriptionOf(content: string): string {
    const violation = youtubeTitleViolation(this.meta) ?? youtubeDescriptionViolation(this.meta.description);
    if (violation !== null) throw new YouTubePublishError({userMessage: DESCRIPTION_MESSAGES[violation.code]!, category: 'content_policy'});
    const description = youtubeDescription(this.meta, content);
    const resolved = youtubeDescriptionViolation(description);
    if (resolved !== null) throw new YouTubePublishError({userMessage: DESCRIPTION_MESSAGES[resolved.code]!, category: 'content_policy'});
    return description;
  }

  // Upload ----------------------------------------------------------------------------------------------------------------------

  private async relay(): Promise<Relay> {
    if (this.options.relay !== undefined) return this.options.relay;
    // Loaded only here: nothing but an upload reads R2, so a post that never gets this far never touches the storage module.
    const {r2Reader, streamObjectBlocks} = await import('../media/MediaRelay.js');
    return {size: key => r2Reader.size(key), blocks: (key, from) => streamObjectBlocks(key, {from})};
  }

  private async upload(item: MediaFile, content: string, description: string): Promise<string> {
    const key = item.path;
    if (typeof key !== 'string' || key === '' || !(this.options.ownedPaths ?? [key]).includes(key)) {
      throw new YouTubePublishError({userMessage: 'The video of this post could not be found. Please upload it again.', category: 'media_format'});
    }
    const relay = await this.relay();
    const size = await this.sizeOf(relay, key);
    if (size < MIN_VIDEO_BYTES) {
      throw new YouTubePublishError({userMessage: `Downloaded video is too small or empty (${size} bytes), aborting upload`, category: 'media_format'});
    }
    const mime = typeof item.mime_type === 'string' && item.mime_type !== '' ? item.mime_type : 'video/mp4';

    let offset = 0;
    const stored = this.ctx.done<{uri: string}>('upload_session');
    if (stored !== undefined) {
      const state = await this.askSession(stored.uri, size);
      if (state.kind === 'done') return state.id;
      if (state.kind === 'gone') await this.forgetSession();
      else offset = state.offset;
    }
    const session = await this.ctx.once('upload_session', async () => ({uri: await this.startSession(content, description, size, mime)}));
    return this.sendBlocks(relay, key, session.uri, size, offset);
  }

  private async sizeOf(relay: Relay, key: string): Promise<number> {
    let size: number | null;
    try {
      size = await relay.size(key);
    } catch {
      throw new YouTubePublishError({userMessage: 'We could not read the video to send to YouTube. Please try again.', category: 'server_error'});
    }
    if (size === null) throw new YouTubePublishError({userMessage: 'The video of this post could not be found. Please upload it again.', category: 'media_format'});
    return size;
  }

  private async forgetSession(): Promise<void> {
    const {upload_session: _session, ...kept} = publishSteps(this.post.errorContext);
    await this.ctx.remember({[PUBLISH_STEPS]: kept} as PostContext);
  }

  /** `videos.insert` with `uploadType=resumable`: the address the bytes go to comes back in `Location`. */
  private async startSession(content: string, description: string, size: number, mime: string): Promise<string> {
    const query = new URLSearchParams({uploadType: 'resumable', part: 'snippet,status'});
    if (this.meta.notify_subscribers === false) query.set('notifySubscribers', 'false');
    const response = await this.send(`${this.uploadBase}/videos?${query}`, {
      method: 'POST',
      headers: {Authorization: this.authorization, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Length': String(size), 'X-Upload-Content-Type': mime},
      body: JSON.stringify(this.video(content, description)),
    }, CALL_TIMEOUT_MS);
    if (response === null) throw new PlatformUnavailableError('YouTube could not be reached to start the upload');
    if (response.failed) throw this.unavailableOr(response, 'upload');
    const location = response.header('Location');
    if (location === '') throw new YouTubePublishError({userMessage: 'YouTube did not start the upload. Please try again.', category: 'server_error', rawResponse: response.body});
    this.assertUploadHost(location);
    return location;
  }

  private video(content: string, description: string) {
    const meta = this.meta;
    const text = (value: unknown, allowed: readonly string[], fallback: string): string => (typeof value === 'string' && allowed.includes(value) ? value : fallback);
    return {
      snippet: {title: youtubeTitle(meta, content), description, categoryId: youtubeCategoryId(meta)},
      status: {
        privacyStatus: text(meta.privacy_status, YOUTUBE_PRIVACY_STATUSES, 'public'),
        license: text(meta.license, YOUTUBE_LICENSES, 'youtube'),
        embeddable: meta.embeddable === undefined || meta.embeddable === null ? true : Boolean(meta.embeddable),
        selfDeclaredMadeForKids: meta.made_for_kids === true,
        containsSyntheticMedia: meta.is_ai_generated === true,
      },
    };
  }

  /** The session address must be one of Google's hosts: anything else would send the token and the whole video to a third party. */
  private assertUploadHost(address: string): void {
    const hosts = this.options.uploadHosts ?? GOOGLE_HOSTS;
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      throw new YouTubePublishError({userMessage: 'YouTube returned an invalid upload address.', category: 'server_error', rawResponse: address});
    }
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || !hosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`))) {
      throw new YouTubePublishError({userMessage: 'YouTube returned an invalid upload address.', category: 'server_error', rawResponse: address});
    }
  }

  /** "How much do you hold?" for a session a previous run opened: a PUT with no body whose range says only the total size. */
  private async askSession(uri: string, size: number): Promise<{kind: 'done'; id: string} | {kind: 'gone'} | {kind: 'resume'; offset: number}> {
    this.assertUploadHost(uri);
    const response = await this.send(uri, {method: 'PUT', headers: {Authorization: this.authorization, 'Content-Length': '0', 'Content-Range': `bytes */${size}`}}, CALL_TIMEOUT_MS);
    if (response === null) throw new PlatformUnavailableError('YouTube could not be reached to resume the upload');
    if (response.status === 308) return {kind: 'resume', offset: receivedOf(response) + 1};
    if (response.status === 200 || response.status === 201) {
      const id = videoIdOf(response);
      if (id !== null) return {kind: 'done', id};
      return {kind: 'gone'};
    }
    if (response.status === 401) throw youtubeUploadErrorFor(response);
    if (response.status === 404 || response.status === 410 || (response.status >= 400 && response.status < 500 && !isServerFailure(response))) return {kind: 'gone'};
    throw this.unavailableOr(response, 'upload');
  }

  /** Sends the video from `offset`, a block at a time; the answer to the last block is the video. */
  private async sendBlocks(relay: Relay, key: string, uri: string, size: number, offset: number): Promise<string> {
    const stream = relay.blocks(key, offset)[Symbol.asyncIterator]();
    try {
      for (;;) {
        let next: IteratorResult<RelayBlock>;
        try {
          next = await stream.next();
        } catch (error) {
          throw this.relayFailure(error);
        }
        if (next.done) break;
        const id = await this.sendBlock(uri, next.value);
        if (id !== null) return id;
      }
    } finally {
      await stream.return?.();
    }
    throw new YouTubePublishError({userMessage: 'YouTube upload failed: no video object returned', category: 'server_error'});
  }

  private relayFailure(error: unknown): Error {
    // Told by name, not instanceof: the relay module (and with it the storage client) is loaded only when a video is really sent.
    const relay = error instanceof Error && error.name === 'MediaRelayError' ? (error as Error & {code: MediaRelayErrorCode}) : null;
    if (relay?.code === 'media_read_failed') return new PlatformUnavailableError('The stored video could not be read');
    if (relay !== null) {
      return new YouTubePublishError({userMessage: relay.code === 'media_missing' ? 'The video of this post could not be found. Please upload it again.' : 'The video changed while it was being sent to YouTube. Please try again.', category: relay.code === 'media_missing' ? 'media_format' : 'server_error'});
    }
    return error instanceof Error ? error : new Error(String(error));
  }

  /** One block. Null while YouTube waits for more; the id of the video once it answers 200 or 201. */
  private async sendBlock(uri: string, block: RelayBlock): Promise<string | null> {
    const isFinal = block.end + 1 >= block.total;
    let from = block.start;
    for (let attempt = 0; attempt <= MAX_BLOCK_RESENDS; attempt++) {
      const data = from === block.start ? block.data : block.data.subarray(from - block.start);
      const response = await this.send(uri, {method: 'PUT', headers: {Authorization: this.authorization, 'Content-Range': `bytes ${from}-${block.end}/${block.total}`}, body: data as unknown as BodyInit}, BLOCK_TIMEOUT_MS);
      if (response === null) throw this.lostConnection(isFinal);
      if (response.status === 200 || response.status === 201) {
        const id = videoIdOf(response);
        if (id === null) throw new YouTubePublishError({userMessage: 'YouTube upload failed: no video object returned', category: 'server_error', rawResponse: response.body});
        return id;
      }
      if (response.status === 308) {
        const received = receivedOf(response);
        if (received >= block.end && !isFinal) return null;
        if (received >= block.end) throw new YouTubePublishError({userMessage: 'YouTube upload failed: no video object returned', category: 'server_error'});
        // YouTube kept only part of the block: what it holds ends at `received`, so the block goes on from there.
        from = Math.max(received + 1, block.start);
        continue;
      }
      if (!isFinal && isServerFailure(response)) throw this.unavailableOr(response, 'upload');
      this.log.error('YouTube upload failed', {status: response.status, body: redactSecrets(response.body).replaceAll(this.options.accessToken, '[redacted]')});
      throw youtubeUploadErrorFor(response);
    }
    throw new PlatformUnavailableError('YouTube kept only part of a block of the video');
  }

  /** A connection that dropped: before the last block the upload is tried again; on the last one the video may exist, so it is not. */
  private lostConnection(isFinal: boolean): Error {
    if (!isFinal) return new PlatformUnavailableError('YouTube upload connection failed');
    return new YouTubePublishError({userMessage: UPLOAD_UNCONFIRMED_MESSAGE, category: 'server_error'});
  }

  /** A 5xx YouTube lists as retryable is an outage to try again; any other answer is mapped (401 is an expired token). */
  private unavailableOr(response: GraphResponse, label: string): Error {
    if (isServerFailure(response)) return new PlatformUnavailableError(`YouTube returned ${response.status} during ${label}`, {httpStatus: response.status >= 500 ? response.status : null});
    return youtubeUploadErrorFor(response);
  }

  /** A request whose answer is read as it is; null when the connection dropped or the time ran out. */
  private async send(url: string, init: RequestInit, timeoutMs: number): Promise<GraphResponse | null> {
    try {
      const response = await this.http(url, {...init, signal: AbortSignal.timeout(timeoutMs)});
      return new GraphResponse(response.status, await response.text(), response.headers);
    } catch {
      return null;
    }
  }

  // After the video is up (the cover jobs) --------------------------------------------------------------------------------------

  /**
   * Where YouTube is with a video it already has, or null when it no longer lists the video.
   * @throws YouTubePublishError, TokenExpiredError, PlatformUnavailableError
   */
  async processingStatus(videoId: string): Promise<ProcessingStatus | null> {
    const query = new URLSearchParams({part: 'processingDetails', id: videoId});
    const response = await this.send(`${this.options.baseUrl}/videos?${query}`, {method: 'GET', headers: {Authorization: this.authorization}}, CALL_TIMEOUT_MS);
    if (response === null) throw new PlatformUnavailableError('YouTube could not be reached');
    if (response.failed) throw youtubeErrorFor(response);
    const items = response.get('items');
    const status = Array.isArray(items) && isRecord(items[0]) && isRecord(items[0].processingDetails) ? items[0].processingDetails.processingStatus : undefined;
    return status === 'processing' || status === 'succeeded' || status === 'failed' || status === 'terminated' ? status : null;
  }

  /**
   * Sets the cover image as the thumbnail of the video, which YouTube takes as a JPEG or a PNG: those as they are, any other image as the
   * JPEG Cloudflare Images answers. Nothing is decoded here.
   * @see https://developers.google.com/youtube/v3/docs/thumbnails/set
   */
  async setCover(videoId: string, cover: MediaFile): Promise<void> {
    const transforms = this.options.transforms ?? new MediaTransforms();
    const variant = transforms.cover('YOUTUBE', cover) ?? null;
    if (variant === null) throw new YouTubePublishError({userMessage: 'The cover image could not be made a JPEG for YouTube', category: 'media_format'});
    const image = await this.download(variant.url);
    const type = imageTypeOf(image);
    if (type === null) throw new YouTubePublishError({userMessage: 'The cover image could not be made a JPEG for YouTube', category: 'media_format'});
    const query = new URLSearchParams({videoId, uploadType: 'media'});
    const response = await this.send(`${this.uploadBase}/thumbnails/set?${query}`, {method: 'POST', headers: {Authorization: this.authorization, 'Content-Type': type}, body: image as unknown as BodyInit}, CALL_TIMEOUT_MS);
    if (response === null) throw new PlatformUnavailableError('YouTube could not be reached to set the cover');
    if (response.failed) throw youtubeErrorFor(response);
  }

  private async download(url: string): Promise<Uint8Array> {
    const failure = () => new YouTubePublishError({userMessage: 'Failed to download the cover image for YouTube', category: 'server_error'});
    let response: Response;
    try {
      response = await this.http(url, {signal: AbortSignal.timeout(CALL_TIMEOUT_MS)});
    } catch {
      throw failure();
    }
    if (!response.ok) throw failure();
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw failure();
    }
    if (bytes.length > COVER_MAX_BYTES) throw new YouTubePublishError({userMessage: 'The cover image is too large for YouTube.', category: 'media_format'});
    return bytes;
  }
}

/** The last byte YouTube holds, from the `Range` of a 308 (`bytes=0-N`); -1 when it holds none. */
function receivedOf(response: GraphResponse): number {
  const match = /bytes=\d+-(\d+)/.exec(response.header('Range'));
  return match === null ? -1 : Number(match[1]);
}

const videoIdOf = (response: GraphResponse): string | null => {
  const id = response.get('id');
  return typeof id === 'string' && id !== '' ? id : null;
};

/** JPEG and PNG are told by their first bytes: YouTube takes nothing else, and the edge answers JPEG for what it converts. */
function imageTypeOf(bytes: Uint8Array): 'image/jpeg' | 'image/png' | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  return null;
}
