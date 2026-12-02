/**
 * Publishes one pin to a Pinterest board: an image pin, a video pin or a carousel. A port of TryPost `PinterestPublisher`.
 *
 * On purpose different from TryPost:
 * - Decision D9: an image pin goes as base64 (the JPEG Cloudflare Images answers, at most 20 MB), as TryPost does; a carousel sends the
 *   image addresses, a video pin uploads the video.
 * - Decision D2: the video never touches the disk. It streams from R2 (`relayReadable`) as the `file` part of the multipart upload to the
 *   address Pinterest registered, whose length is known beforehand (`Content-Length`), one block of 10 MB in memory at a time.
 * - Decision D5: every step that creates something is stored before anything else happens (`ctx.once`): `media` (the registration),
 *   `upload` (the bytes are with Pinterest) and `pin` (the id). A retry after the media poll timed out, after Pinterest refused the pin
 *   (code 1) or after a crash neither registers nor uploads nor creates a second pin; TryPost redoes the uploads on every retry.
 * - A connection that drops while the pin is created fails with "check your board": the pin may already exist.
 * - The token travels in the `Authorization` header to the Pinterest API only, never to the upload address (which must be on Amazon).
 */
import {basename} from 'node:path';
import type {Readable} from 'node:stream';
import {Readable as ReadableStream} from 'node:stream';

import {altTextMaxLength, classifyMedia, contentTypeNetwork, isContentType, plainText} from '@plunk/shared';

import {IMAGE_LIMITS, type MediaFile, MediaTransforms} from '../media/MediaTransforms.js';
import {ChannelPermissions} from '../social/ChannelPermissions.js';
import {GraphClient, GraphConnectionError} from './GraphClient.js';
import type {GraphResponse} from './GraphResponse.js';
import {PINTEREST_CREDENTIALS} from './NetworkCredentials.js';
import type {NetworkPublisher, NetworkPublisherFactory, PublishablePost, PublishContext, PublishResult} from './NetworkPublisher.js';
import {isRefusedPin, mediaUploadStatusOf, pinterestErrorFor, PinterestPublishError, refusedPinError} from './PinterestErrors.js';
import {type PostContext, PUBLISH_STEPS, publishSteps} from './PublishCheckpoint.js';
import {createPublishContext} from './PublishContext.js';
import {MissingPermissionError, PlatformUnavailableError} from './PublishErrors.js';
import {skeletonFactory} from './SkeletonFactory.js';
import {redactSecrets} from './TokenRedactor.js';

/** Pinterest sometimes refuses a pin with code 1 and takes the same pin minutes later. */
export const REFUSED_PIN_RETRY_DELAY_SECONDS = 120;
export const REFUSED_PIN_MAX_RETRIES = 5;
/** The media status is read every 5 seconds, up to 60 times: 5 minutes of the 15 the job has. */
export const POLL_ATTEMPTS = 60;
export const POLL_SECONDS = 5;
const DESCRIPTION_MAX = 800;
const TITLE_MAX = 100;
const UPLOAD_TIMEOUT_MS = 600_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
/** Where Pinterest's registered upload lives (an S3 form post); anything else would receive the user's video. */
const UPLOAD_HOSTS = ['amazonaws.com'];

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const itemsOf = (media: unknown): MediaFile[] => (Array.isArray(media) ? (media.filter(isRecord) as MediaFile[]) : []);
const filled = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);
const cut = (text: string, max: number): string => Array.from(text).slice(0, max).join('');
const isImage = (item: MediaFile): boolean => {
  const type = (item as Json).type;
  return type === 'image' || (type !== 'video' && classifyMedia(item.mime_type, item.path) === 'image');
};

export interface PinterestPublisherOptions {
  accessToken: string;
  /** `https://api.pinterest.com/v5`. */
  baseUrl: string;
  /** Paths of the videos stored for this post: the only bytes the worker may relay to Pinterest. */
  ownedPaths?: readonly string[];
  /** The stored video as a byte stream (D2); defaults to the R2 range relay. */
  relay?: {size(key: string): Promise<number | null>; stream(key: string): Readable};
  /** Image addresses; defaults to the Cloudflare Images variants of the install. */
  transforms?: MediaTransforms;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  /** What Pinterest takes of an image pin, in bytes. */
  maxImageBytes?: number;
  /** Hosts (a suffix each) the video upload may go to; Amazon's by default. */
  uploadHosts?: readonly string[];
  log?: {warn: (message: string, data?: unknown) => void; error: (message: string, data?: unknown) => void};
}

type Relay = NonNullable<PinterestPublisherOptions['relay']>;
interface Registration {
  mediaId: string;
  uploadUrl: string;
  parameters: Record<string, string>;
}

export class PinterestPublisher implements NetworkPublisher {
  private post!: PublishablePost;
  private ctx!: PublishContext;
  private readonly client: GraphClient;

  constructor(private readonly options: PinterestPublisherOptions) {
    this.client = new GraphClient(options.accessToken, {fetch: options.fetch, sleep: options.sleep, attempts: 3});
  }

  private get log(): NonNullable<PinterestPublisherOptions['log']> {
    return this.options.log ?? {warn: () => undefined, error: () => undefined};
  }

  private get http(): typeof globalThis.fetch {
    return this.options.fetch ?? globalThis.fetch;
  }

  private get transforms(): MediaTransforms {
    return this.options.transforms ?? new MediaTransforms();
  }

  private get meta(): Json {
    return isRecord(this.post.meta) ? this.post.meta : {};
  }

  private wait(ms: number): Promise<void> {
    return (this.options.sleep ?? ((delay: number) => new Promise<void>(resolve => setTimeout(resolve, delay))))(ms);
  }

  /** `PublishContentValidator::validate`: nothing is sent when the channel may not publish. */
  validate(post: PublishablePost): void {
    const type = post.contentType;
    if (!isContentType(type) || contentTypeNetwork(type) !== 'PINTEREST') return;
    const subject = {platform: post.account.platform, metaLogin: post.account.metaLogin, scopes: post.account.scopes};
    const blocked = ChannelPermissions.blockingFeature(subject, ['publish']);
    if (blocked) throw new MissingPermissionError(ChannelPermissions.reconnectMessage('Pinterest', blocked), blocked, 'pinterest');
  }

  async publish(post: PublishablePost, ctx?: PublishContext): Promise<PublishResult> {
    this.post = post;
    this.ctx = ctx ?? createPublishContext(post, async () => undefined);
    this.validate(post);

    const description = post.content === null || post.content === '' ? '' : plainText(post.content);
    let prepare: () => Promise<Json>;
    switch (post.contentType) {
      case 'pinterest_pin':
        prepare = () => this.imagePin();
        break;
      case 'pinterest_video_pin':
        prepare = () => this.videoPin();
        break;
      case 'pinterest_carousel':
        prepare = () => this.carousel();
        break;
      default:
        throw new PinterestPublishError({userMessage: `Unsupported content type: ${post.contentType ?? ''}`, category: 'content_policy'});
    }

    // D5: a pin already created is never created again.
    const stored = this.ctx.done<{id: string}>('pin');
    if (stored !== undefined) return this.resultOf(stored.id);
    const payload = this.withTextFields(await prepare(), description);
    const pin = await this.ctx.once('pin', async () => ({id: await this.createPin(payload)}));
    return this.resultOf(pin.id);
  }

  private resultOf(id: string): PublishResult {
    return {id, url: `https://pinterest.com/pin/${id}`};
  }

  /** The description is the post text; the title and the link come from the settings of the channel (TryPost `applyPinTextFields`). */
  private withTextFields(payload: Json, description: string): Json {
    if (description.trim() !== '') payload.description = cut(description, DESCRIPTION_MAX);
    const title = filled(this.meta.title);
    if (title !== null) payload.title = cut(title, TITLE_MAX);
    const link = filled(this.meta.link);
    if (link !== null) payload.link = link;
    return payload;
  }

  private boardId(): string {
    const accountMeta = isRecord(this.post.account.meta) ? this.post.account.meta : {};
    const board = filled(this.meta.board_id) ?? filled(accountMeta.default_board_id);
    if (board === null) throw new PinterestPublishError({userMessage: 'Pinterest board_id is required', category: 'content_policy'});
    return board;
  }

  // Pins ------------------------------------------------------------------------------------------------------------------------

  /** `POST /pins`: the id of the pin. A refused pin (code 1) is retried later by the job; the pin was not created, so nothing is stored. */
  private async createPin(payload: Json): Promise<string> {
    let response: GraphResponse;
    try {
      response = await this.client.postJson(`${this.options.baseUrl}/pins`, payload);
    } catch (error) {
      if (!(error instanceof GraphConnectionError)) throw error;
      throw new PinterestPublishError({userMessage: 'Pinterest did not answer while the pin was created. Check your board before trying again: the pin may already exist.', category: 'server_error'});
    }
    if (isRefusedPin(response)) {
      throw new PlatformUnavailableError(`Pinterest refused the pin for now: ${redactSecrets(response.body)}`, {
        httpStatus: response.status,
        retryDelaySeconds: REFUSED_PIN_RETRY_DELAY_SECONDS,
        maxRetries: REFUSED_PIN_MAX_RETRIES,
        failure: refusedPinError(response),
      });
    }
    if (response.failed) {
      this.log.error('Pinterest pin creation failed', {status: response.status, body: redactSecrets(response.body)});
      throw pinterestErrorFor(response);
    }
    const id = response.get('id');
    if ((typeof id !== 'string' && typeof id !== 'number') || String(id) === '') {
      throw new PinterestPublishError({userMessage: 'Pinterest did not return a pin id.', category: 'server_error', rawResponse: response.body});
    }
    return String(id);
  }

  private async imagePin(): Promise<Json> {
    const media = itemsOf(this.post.media)[0];
    if (media === undefined) throw new PinterestPublishError({userMessage: 'Pinterest requires at least one image', category: 'media_format'});
    const board = this.boardId();
    const payload: Json = {board_id: board, media_source: {source_type: 'image_base64', content_type: 'image/jpeg', data: await this.imageBase64(media)}};
    const alt = this.altTextOf(itemsOf(this.post.media).find(isImage));
    if (alt !== null) payload.alt_text = alt;
    return payload;
  }

  private altTextOf(item: MediaFile | undefined): string | null {
    const alt = isRecord(item?.meta) ? item.meta.alt_text : undefined;
    const max = altTextMaxLength('PINTEREST');
    if (typeof alt !== 'string' || alt.trim() === '' || max === null) return null;
    return cut(alt.trim(), max);
  }

  /** The JPEG Cloudflare Images answers for the image (D9), as base64. */
  private async imageBase64(item: MediaFile): Promise<string> {
    const url = this.transforms.imageFor('PINTEREST', item).url;
    const failure = (message: string) => new PinterestPublishError({userMessage: message, category: 'server_error'});
    let response: Response;
    try {
      response = await this.http(url, {signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), redirect: 'error'});
    } catch {
      throw failure('Failed to download media');
    }
    if (!response.ok) throw failure(`Failed to download media: HTTP ${response.status}`);
    let bytes: Buffer;
    try {
      bytes = Buffer.from(await response.arrayBuffer());
    } catch {
      throw failure('Failed to download media');
    }
    if (bytes.length > (this.options.maxImageBytes ?? IMAGE_LIMITS.PINTEREST.bytes)) throw new PinterestPublishError({userMessage: 'The image is too large for Pinterest.', category: 'media_format'});
    return bytes.toString('base64');
  }

  private carousel(): Promise<Json> {
    const medias = itemsOf(this.post.media);
    if (medias.length < 2 || medias.length > 5) throw new PinterestPublishError({userMessage: 'Pinterest carousel requires 2-5 images', category: 'media_format'});
    const board = this.boardId();
    return Promise.resolve({board_id: board, media_source: {source_type: 'multiple_image_urls', items: medias.map(item => ({url: this.transforms.feedImage(item).url}))}});
  }

  // Video -----------------------------------------------------------------------------------------------------------------------

  private async videoPin(): Promise<Json> {
    const media = itemsOf(this.post.media)[0];
    if (media === undefined) throw new PinterestPublishError({userMessage: 'Pinterest requires a video', category: 'media_format'});
    const board = this.boardId();
    this.assertOwned(media);

    const registration = await this.registration();
    await this.ctx.once('upload', async () => {
      try {
        await this.upload(registration, media);
      } catch (error) {
        // A refused upload leaves nothing to resume (the address may have expired): the next try registers again.
        if (!(error instanceof PlatformUnavailableError)) await this.forget('media');
        throw error;
      }
      return {done: true};
    });
    await this.waitForProcessing(registration.mediaId);

    const frame = Number((isRecord(media.meta) ? media.meta.cover_offset_ms : 0) ?? 0);
    return {board_id: board, media_source: {source_type: 'video_id', media_id: registration.mediaId, cover_image_key_frame_time: Math.round((Number.isFinite(frame) ? frame : 0) / 1000)}};
  }

  /** Step 1: `POST /media` registers the upload; its answer is stored so a retry sends the bytes to the same address. */
  private async registration(): Promise<Registration> {
    return this.ctx.once('media', async () => {
      let response: GraphResponse;
      try {
        response = await this.client.postJson(`${this.options.baseUrl}/media`, {media_type: 'video'});
      } catch (error) {
        if (!(error instanceof GraphConnectionError)) throw error;
        throw new PlatformUnavailableError(`Pinterest media registration connection failed: ${error.message}`);
      }
      if (response.failed) {
        this.log.error('Pinterest media registration failed', {status: response.status, body: redactSecrets(response.body)});
        throw pinterestErrorFor(response);
      }
      const mediaId = response.get('media_id');
      if (mediaId === undefined || mediaId === null || String(mediaId) === '') throw new PinterestPublishError({userMessage: 'Pinterest media registration failed: no media ID returned', category: 'server_error'});
      const uploadUrl = filled(response.get('upload_url'));
      if (uploadUrl === null) throw new PinterestPublishError({userMessage: 'Pinterest did not return upload URL', category: 'server_error'});
      const raw = response.get('upload_parameters');
      const parameters = Object.fromEntries(Object.entries(isRecord(raw) ? raw : {}).map(([key, value]) => [key, String(value)]));
      return {mediaId: String(mediaId), uploadUrl, parameters};
    });
  }

  /** The stored path of a video that belongs to this post: nothing else is ever relayed. */
  private assertOwned(item: MediaFile): string {
    const key = item.path;
    if (typeof key !== 'string' || key === '' || !(this.options.ownedPaths ?? [key]).includes(key)) {
      throw new PinterestPublishError({userMessage: 'The video of this post could not be found. Please upload it again.', category: 'media_format'});
    }
    return key;
  }

  private async forget(step: string): Promise<void> {
    const {[step]: _removed, ...rest} = publishSteps(this.post.errorContext);
    await this.ctx.remember({[PUBLISH_STEPS]: rest} as PostContext);
  }

  private checkedUploadUrl(value: string): URL {
    const hosts = this.options.uploadHosts ?? UPLOAD_HOSTS;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new PinterestPublishError({userMessage: 'Pinterest returned an invalid upload address.', category: 'server_error'});
    }
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || !hosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) {
      throw new PinterestPublishError({userMessage: 'Pinterest returned an invalid upload address.', category: 'server_error'});
    }
    return url;
  }

  private async relay(): Promise<Relay> {
    if (this.options.relay !== undefined) return this.options.relay;
    // Loaded only here: nothing but a video pin reads R2, so a post that never gets this far never touches the storage module.
    const {r2Reader, relayReadable} = await import('../media/MediaRelay.js');
    return {size: key => r2Reader.size(key), stream: key => relayReadable(key)};
  }

  /** Step 2: the video as the `file` part of a multipart form to the registered address (the form fields first, as S3 wants). */
  private async upload(registration: Registration, item: MediaFile): Promise<void> {
    const url = this.checkedUploadUrl(registration.uploadUrl);
    const key = this.assertOwned(item);
    const relay = await this.relay();
    let size: number | null;
    try {
      size = await relay.size(key);
    } catch {
      size = null;
    }
    if (size === null) throw new PinterestPublishError({userMessage: 'The video of this post could not be found. Please upload it again.', category: 'media_format'});

    const boundary = `----plunk${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
    const quote = (value: string) => value.replace(/["\r\n]/g, '_');
    const head = Buffer.from(
      Object.entries(registration.parameters).map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${quote(name)}"\r\n\r\n${value}\r\n`).join('') +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${quote(basename(key))}"\r\nContent-Type: ${item.mime_type ?? 'video/mp4'}\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const video = relay.stream(key);
    const body = ReadableStream.from(
      (async function* () {
        yield head;
        for await (const chunk of video) yield chunk as Buffer;
        yield tail;
      })(),
    );
    let response: Response;
    try {
      response = await this.http(url.toString(), {
        method: 'POST',
        headers: {'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': String(head.length + size + tail.length)},
        body: body as unknown as BodyInit,
        duplex: 'half',
        redirect: 'error',
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      } as RequestInit);
    } catch (error) {
      throw new PlatformUnavailableError(`Pinterest video upload connection failed: ${error instanceof Error ? error.message : 'unreachable'}`);
    } finally {
      video.destroy();
      body.destroy();
    }
    if (response.status >= 400) {
      const text = await response.text().catch(() => '');
      this.log.error('Pinterest video upload failed', {status: response.status, body: redactSecrets(text)});
      throw pinterestUploadError(response.status, text);
    }
  }

  /** Step 3: the media status every 5 seconds until Pinterest has processed the video (`waitForMediaProcessing`). */
  private async waitForProcessing(mediaId: string): Promise<void> {
    let last: string | null = null;
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
      if (attempt > 0) await this.wait(POLL_SECONDS * 1000);
      let response: GraphResponse;
      try {
        response = await this.client.get(`${this.options.baseUrl}/media/${encodeURIComponent(mediaId)}`, {});
      } catch (error) {
        if (!(error instanceof GraphConnectionError)) throw error;
        throw new PlatformUnavailableError(`Pinterest media status check connection failed (media_id=${mediaId}): ${error.message}`);
      }
      if (response.failed) {
        if (response.status === 401) throw pinterestErrorFor(response);
        this.log.warn('Pinterest media status check failed', {media_id: mediaId, attempt: attempt + 1, status_code: response.status, body: redactSecrets(response.body)});
        continue;
      }
      last = mediaUploadStatusOf(response.get('status'));
      if (last === 'succeeded') return;
      if (last === 'failed') {
        const code = String(response.get('failure_code') ?? 'unknown');
        throw new PinterestPublishError({userMessage: `Pinterest media processing failed: ${code}`, category: 'server_error', platformErrorCode: code, rawResponse: response.body});
      }
    }
    this.log.warn('Pinterest media processing timeout', {media_id: mediaId, attempts: POLL_ATTEMPTS, last_status: last, poll_seconds: POLL_SECONDS});
    throw new PlatformUnavailableError(`Pinterest media processing timeout after ${POLL_ATTEMPTS} attempts (media_id=${mediaId}, last_status=${last ?? 'unknown'})`);
  }
}

/** A refusal of the upload host (an S3 answer, not Pinterest's JSON): Amazon's own failure is a server error, the rest is the file's. */
function pinterestUploadError(status: number, body: string): PinterestPublishError {
  if (status >= 500) return new PinterestPublishError({userMessage: 'Pinterest server error. Please try again.', category: 'server_error', platformErrorCode: String(status), rawResponse: body});
  return new PinterestPublishError({userMessage: 'Pinterest did not accept the video upload. Please try again.', category: 'server_error', platformErrorCode: String(status), rawResponse: body});
}

const base = skeletonFactory('PINTEREST', 'Pinterest', PINTEREST_CREDENTIALS) as unknown as NetworkPublisherFactory;

/** Pinterest's row of `PublisherRegistry`: the channel's token publishes (renewed only once expired, `NetworkCredentials.ts`). */
export const PINTEREST_FACTORY: NetworkPublisherFactory = {
  ...base,
  implemented: true,
  createPublisher: (credentials, post) => new PinterestPublisher({accessToken: credentials.accessToken, baseUrl: credentials.baseUrl, ownedPaths: post.medias.map(media => media.path)}),
};
