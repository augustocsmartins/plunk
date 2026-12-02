/**
 * Publishes one post to Threads through its Graph API: text, image, video, carousel, ghost post, poll, topic and the thread of
 * replies. A port of TryPost `ThreadsPublisher` and `PublishesThreads`: the same call sequence (a container, a wait for it to be
 * `FINISHED`, `threads_publish`, a permalink read), the same retry of a lost container, the same checkpoints and error mapping.
 *
 * Differences that are on purpose: the server never processes media (an image is the URL Cloudflare Images answers, a video goes by its
 * own URL), the token travels in the `Authorization` header, and (decision D5) the id `threads_publish` returned is stored through
 * `ctx.once` before the permalink read, so a crash between the two never publishes the segment again.
 */
import {
  altTextMaxLength,
  classifyMedia,
  contentTypeNetwork,
  displayLength,
  displayTextFor,
  isContentType,
  maxContentLength,
  maxThreadReplies,
  pollPublishViolation,
  sanitizeContent,
  threadReplyViolations,
  threadRepliesOf,
  threadsPollPayload,
  threadsTopicTag,
} from '@plunk/shared';
import type {ContentType} from '@plunk/shared';
import signale from 'signale';

import {messageFor} from '../posts/PostErrors.js';
import {ChannelPermissions} from '../social/ChannelPermissions.js';
import {currentUrl, type MediaFile, MediaTransforms} from '../media/MediaTransforms.js';
import {GraphClient, GraphConnectionError} from './GraphClient.js';
import type {GraphResponse} from './GraphResponse.js';
import {THREADS_CREDENTIALS} from './NetworkCredentials.js';
import {MEDIA_WARNINGS_RESULT, type NetworkPublisher, type PublishablePost, type PublishContext, type PublishPostRow, type PublishResult} from './NetworkPublisher.js';
import {publishThread, type ThreadReplySegment} from './PublishesThreads.js';
import {ContentLimitError, MissingPermissionError, PlatformUnavailableError} from './PublishErrors.js';
import {segmentHash} from './PublishCheckpoint.js';
import {createPublishContext} from './PublishContext.js';
import {skeletonFactory} from './SkeletonFactory.js';
import {
  THREADS_MEDIA_FAILED_MESSAGE,
  THREADS_MEDIA_TIMEOUT_MESSAGE,
  THREADS_TEXT_REQUIRED_MESSAGE,
  ThreadsMediaContainerNotFoundError,
  ThreadsPublishError,
  threadsErrorFor,
} from './ThreadsErrors.js';
import type {NetworkPublisherFactory} from './NetworkPublisher.js';

/** A lost container rebuilds the whole publication flow up to this many times (TryPost `MEDIA_PUBLICATION_MAX_ATTEMPTS`). */
export const MEDIA_PUBLICATION_MAX_ATTEMPTS = 3;
/** A container is asked for every 3 s, up to 30 times; a `FINISHED` one is given 2 s more before it is published. */
export const MEDIA_PROCESSING_POLL_MS = 3000;
export const MEDIA_PROCESSING_MAX_POLLS = 30;
export const MEDIA_READY_GRACE_MS = 2000;
/** A container request that never got an answer is tried again later (nothing has been published yet). */
export const CONNECTION_RETRY_DELAY_SECONDS = 60;
export const CONNECTION_MAX_RETRIES = 120;

type Json = Record<string, unknown>;
type Params = Record<string, string>;

/** The messages of the Threads rules, as the composer shows them (the codes are TryPost translation keys). */
const MESSAGES: Record<string, string> = {
  'posts.form.thread.ghost_post': "A ghost post can't have replies. Remove the replies or switch the post type to Thread.",
  'posts.form.thread.too_many': 'Up to {max} replies can follow this post.',
  'posts.form.thread.reply_empty': 'A reply in the thread is empty.',
  'posts.form.thread.reply_too_long': 'A reply exceeds the {limit}-character limit by {over}.',
  'posts.form.warnings.text_only': 'This post type is text only. Remove media and links to publish it.',
  'posts.form.warnings.max_files_exceeded': 'Too many files: up to {max} are allowed, {current} were added.',
  'posts.errors.media_not_accepted': "This post type can't include media. Change the post type to add media.",
  'posts.form.poll.options_required': 'Add at least {min} choices to your poll.',
  'posts.form.poll.options_distinct': 'Each poll choice must be different. Change the repeated one.',
  'posts.form.poll.options_max': 'A poll can have up to {max} choices. Remove the extra ones.',
  'posts.form.poll.choice_max': 'Each poll choice can have up to {max} characters. Shorten the longer one.',
  'posts.form.poll.question_required': 'Write your poll question in the post text.',
};

export function threadsMessage(code: string, params: Record<string, unknown> = {}): string {
  const template = MESSAGES[code] ?? messageFor(code);
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in params ? String(params[key]) : whole));
}

export interface ThreadsPublisherOptions {
  client: GraphClient;
  /** `https://graph.threads.net/v1.0`. */
  baseUrl: string;
  transforms: MediaTransforms;
  /** Waits between status checks (tests pass a spy; the default is a timer). */
  sleep?: (ms: number) => Promise<void>;
  log?: {warn: (message: string, data?: unknown) => void; error: (message: string, data?: unknown) => void};
}

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const stringId = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : value !== null && value !== undefined && typeof value === 'number' ? String(value) : null);
const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const itemsOf = (media: unknown): MediaFile[] => (Array.isArray(media) ? (media.filter(isRecord) as MediaFile[]) : []);
const idOf = (item: MediaFile): string => String((item as Json).id ?? '');
const isVideo = (item: MediaFile): boolean => {
  const type = (item as Json).type;
  return type === 'video' || (type !== 'image' && classifyMedia(item.mime_type, item.path) === 'video');
};

function altTextFor(item: MediaFile): string | null {
  const alt = isRecord(item.meta) ? item.meta.alt_text : undefined;
  const max = altTextMaxLength('THREADS');
  if (typeof alt !== 'string' || alt.trim() === '' || max === null) return null;
  return Array.from(alt.trim()).slice(0, max).join('');
}

const blankText = (text: string | null): boolean => text === null || text.trim() === '';

export class ThreadsPublisher implements NetworkPublisher {
  private post!: PublishablePost;
  private ctx!: PublishContext;
  private warnings: string[] = [];
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: NonNullable<ThreadsPublisherOptions['log']>;

  constructor(private readonly options: ThreadsPublisherOptions) {
    this.sleep = options.sleep ?? defaultSleep;
    this.log = options.log ?? {warn: (message, data) => signale.warn(message, data), error: (message, data) => signale.error(message, data)};
  }

  private get meta(): Json {
    return isRecord(this.post.meta) ? this.post.meta : {};
  }

  private get type(): ContentType {
    const type = this.post.contentType;
    return isContentType(type) && contentTypeNetwork(type) === 'THREADS' ? type : 'threads_post';
  }

  /** `PublishContentValidator::validate` for Threads: nothing is sent when the post cannot go out as it stands. */
  validate(post: PublishablePost): void {
    const type = this.type;
    const meta = isRecord(post.meta) ? post.meta : {};
    const replies = threadRepliesOf(meta);
    const subject = {platform: 'THREADS', scopes: post.account.scopes};
    const blocked = ChannelPermissions.blockingFeature(subject, replies.length > 0 ? ['publish', 'thread_replies'] : ['publish']);
    if (blocked) throw new MissingPermissionError(ChannelPermissions.reconnectMessage('Threads', blocked), blocked, 'threads');

    if (replies.length > 0 && !ChannelPermissions.enabled('threads', 'thread_replies')) throw new ContentLimitError(threadsMessage('posts.form.thread.unsupported'), 'threads');
    const violation = threadReplyViolations(type, meta)[0];
    if (violation) throw new ContentLimitError(threadsMessage(violation.code, violation.params), 'threads');
    if (replies.some(reply => reply.poll !== undefined && reply.media.length > 0)) throw new ContentLimitError(threadsMessage('posts.errors.media_not_accepted'), 'threads');

    const text = displayTextFor(post.content ?? '', 'THREADS');
    const limit = maxContentLength('THREADS');
    if (displayLength(text) > limit) throw new ContentLimitError(`The text is too long for Threads (limit ${limit} characters).`, 'threads');
  }

  async publish(post: PublishablePost, ctx: PublishContext = createPublishContext(post, async () => undefined)): Promise<PublishResult> {
    this.post = post;
    this.ctx = ctx;
    this.warnings = [];
    this.validate(post);

    const media = itemsOf(post.media);
    if (this.type === 'threads_ghost_post' && media.length > 0) {
      throw new ThreadsPublishError({userMessage: threadsMessage('posts.form.warnings.text_only'), category: 'media_format'});
    }

    const content = sanitizeContent(post.content ?? '', 'THREADS');
    const replies: Array<ThreadReplySegment<MediaFile>> = (maxThreadReplies(this.type) > 0 ? threadRepliesOf(this.meta) : []).map(reply => {
      const text = sanitizeContent(reply.text, 'THREADS');
      const items = itemsOf(reply.media);
      const poll = reply.poll === undefined ? null : (reply.poll as Json);
      return {text, media: items, poll, hash: segmentHash(text, items.map(idOf), poll)};
    });
    const rootHash = segmentHash(content, media.map(idOf));
    const options = this.containerOptions(content, media);

    const result = await publishThread<MediaFile, {id: string; url: string | null}>({
      post,
      ctx,
      rootHash,
      replies,
      postRoot: () => this.publishSegment(content, media, options, `threads:0:${rootHash.slice(0, 12)}`),
      postReply: (reply, parent, _root, position) => {
        const replyOptions: Params = {reply_to_id: parent.id};
        if (reply.poll !== null) replyOptions.poll_attachment = this.pollAttachment(reply.text, reply.media.length > 0, {poll: reply.poll});
        return this.publishSegment(reply.text, reply.media, replyOptions, `threads:${position}:${reply.hash.slice(0, 12)}`);
      },
    });
    return this.warnings.length === 0 ? result : {...result, [MEDIA_WARNINGS_RESULT]: [...new Set(this.warnings)]};
  }

  /** What the container takes besides the text and media: a ghost post is marked, a poll carries its choices, a post its topic. */
  private containerOptions(content: string, media: MediaFile[]): Params {
    if (this.type === 'threads_ghost_post') return {is_ghost_post: 'true'};
    const options = this.topicOptions();
    if (this.type === 'threads_poll') options.poll_attachment = this.pollAttachment(content, media.length > 0, this.meta);
    return options;
  }

  private topicOptions(): Params {
    const topic = threadsTopicTag(typeof this.meta.topic_tag === 'string' ? this.meta.topic_tag : '');
    return topic === '' ? {} : {topic_tag: topic};
  }

  /** A poll goes on a text post or reply only, sent as a JSON string like the Threads docs show it. */
  private pollAttachment(content: string, hasMedia: boolean, meta: Json): string {
    const violation = pollPublishViolation(content, hasMedia, meta);
    if (violation) throw new ThreadsPublishError({userMessage: threadsMessage(violation.code, violation.params), category: 'content_policy'});
    return JSON.stringify(threadsPollPayload(meta));
  }

  /** One post of the thread: text, a single image or video, or a carousel, with the options of its own container. */
  private async publishSegment(content: string, media: MediaFile[], options: Params, step: string): Promise<{id: string; url: string | null}> {
    const stored = this.ctx.done<{id: string}>(step);
    if (stored !== undefined) return this.withPermalink(stored.id);

    if (media.length === 0 && blankText(content)) {
      throw new ThreadsPublishError({userMessage: THREADS_TEXT_REQUIRED_MESSAGE, category: 'media_format'});
    }
    const run = media.length === 0 ? () => this.publishText(content, options, step) : media.length === 1 ? () => this.publishSingleMedia(content, media[0]!, options, step) : () => this.publishCarousel(content, media, options, step);
    return this.withPermalink(await this.withRetry(run));
  }

  private async publishText(content: string, options: Params, step: string): Promise<string> {
    const containerId = await this.createContainer({media_type: 'TEXT', text: content, ...options}, 'post');
    await this.waitForMediaProcessing(containerId);
    return this.publishContainer(containerId, step);
  }

  private async publishSingleMedia(content: string, item: MediaFile, options: Params, step: string): Promise<string> {
    const kind = isVideo(item) ? 'video' : 'image';
    const text: Params = blankText(content) ? {} : {text: content};
    const containerId = await this.createContainer({...this.mediaParams(item), ...text, ...options}, kind);
    await this.waitForMediaProcessing(containerId);
    return this.publishContainer(containerId, step);
  }

  private async publishCarousel(content: string, items: MediaFile[], options: Params, step: string): Promise<string> {
    const children: string[] = [];
    for (const item of items) {
      const childId = await this.createContainer({...this.mediaParams(item), is_carousel_item: 'true'}, 'carousel item');
      await this.waitForMediaProcessing(childId);
      children.push(childId);
    }
    const text: Params = blankText(content) ? {} : {text: content};
    const carouselId = await this.createContainer({media_type: 'CAROUSEL', ...text, children: children.join(','), ...options}, 'carousel');
    await this.waitForMediaProcessing(carouselId);
    return this.publishContainer(carouselId, step);
  }

  /** The container fields of one image or video: its type, its URL (Cloudflare serves the image) and its alt text. */
  private mediaParams(item: MediaFile): Params {
    let params: Params;
    if (isVideo(item)) {
      params = {media_type: 'VIDEO', video_url: currentUrl(item)};
    } else {
      const variant = this.options.transforms.imageFor('THREADS', item);
      if (variant.warning) this.warnings.push(variant.warning);
      params = {media_type: 'IMAGE', image_url: variant.url};
    }
    const alt = altTextFor(item);
    return alt === null ? params : {...params, alt_text: alt};
  }

  /** `publishMediaWithRetry`: a container Threads lost is built again, a third loss is the failure. */
  private async withRetry(run: () => Promise<string>): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await run();
      } catch (error) {
        if (!(error instanceof ThreadsMediaContainerNotFoundError) || attempt >= MEDIA_PUBLICATION_MAX_ATTEMPTS) throw error;
        this.log.warn('Threads media container was not found; recreating publication flow', {attempt, max_attempts: MEDIA_PUBLICATION_MAX_ATTEMPTS, ...error.context()});
      }
    }
  }

  /** Nothing is published before the container call answers, so a dropped request is an outage to retry later. */
  private async send(request: () => Promise<GraphResponse>): Promise<GraphResponse> {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof GraphConnectionError)) throw error;
      throw new PlatformUnavailableError(`Threads API unreachable: ${error.message}`, {retryDelaySeconds: CONNECTION_RETRY_DELAY_SECONDS, maxRetries: CONNECTION_MAX_RETRIES});
    }
  }

  private async createContainer(params: Params, label: string): Promise<string> {
    const response = await this.send(() => this.options.client.postJson(`${this.options.baseUrl}/${this.post.account.platformUserId}/threads`, params));
    if (response.failed) {
      this.log.error(`Threads ${label} container creation failed`, {status: response.status, body: response.body});
      throw threadsErrorFor(response);
    }
    const id = stringId(response.get('id'));
    if (id === null) throw new ThreadsPublishError({userMessage: `Threads did not accept the ${label}. Please try again.`, category: 'server_error', rawResponse: response.body});
    return id;
  }

  /** `threads_publish`, whose answer is stored (D5) before anything else is asked: the id is what keeps a retry from posting twice. */
  private async publishContainer(containerId: string, step: string): Promise<string> {
    const stored = await this.ctx.once(step, async () => {
      let response: GraphResponse;
      try {
        response = await this.options.client.postJson(`${this.options.baseUrl}/${this.post.account.platformUserId}/threads_publish`, {creation_id: containerId});
      } catch (error) {
        if (!(error instanceof GraphConnectionError)) throw error;
        // The call may have reached Threads: publishing again could post twice, so the user checks first.
        throw new ThreadsPublishError({userMessage: 'Threads did not confirm the post. Check Threads before trying again.', category: 'server_error'});
      }
      if (response.failed) {
        if (ThreadsMediaContainerNotFoundError.matches(response)) throw ThreadsMediaContainerNotFoundError.fromResponse(response);
        this.log.error('Threads publish failed', {status: response.status, body: response.body});
        throw threadsErrorFor(response);
      }
      const id = stringId(response.get('id'));
      if (id === null) throw new ThreadsPublishError({userMessage: 'Threads did not accept the post. Please publish again.', category: 'server_error', rawResponse: response.body});
      return {id};
    });
    return stored.id;
  }

  /** The permalink is nice to have: a failed read keeps the published id with no URL. */
  private async withPermalink(id: string): Promise<{id: string; url: string | null}> {
    try {
      const response = await this.options.client.get(`${this.options.baseUrl}/${id}`, {fields: 'permalink'});
      return {id, url: stringId(response.get('permalink'))};
    } catch (error) {
      if (error instanceof GraphConnectionError) return {id, url: null};
      throw error;
    }
  }

  /** Asks for the container every 3 s until it is `FINISHED` (then waits 2 s more), at most 30 times. */
  private async waitForMediaProcessing(containerId: string): Promise<void> {
    for (let attempt = 0; attempt < MEDIA_PROCESSING_MAX_POLLS; attempt++) {
      let response: GraphResponse | null = null;
      try {
        response = await this.options.client.get(`${this.options.baseUrl}/${containerId}`, {fields: 'status,error_message'});
      } catch (error) {
        if (!(error instanceof GraphConnectionError)) throw error;
      }
      if (response === null || response.failed) {
        this.log.warn('Threads status check failed', {container_id: containerId, attempt, body: response?.body ?? null});
        await this.sleep(MEDIA_PROCESSING_POLL_MS);
        continue;
      }
      const status = response.get('status');
      if (status === 'FINISHED') {
        await this.sleep(MEDIA_READY_GRACE_MS);
        return;
      }
      if (status === 'ERROR') {
        this.log.error('Threads media processing failed', {container_id: containerId, error_message: response.get('error_message')});
        throw new ThreadsPublishError({userMessage: THREADS_MEDIA_FAILED_MESSAGE, category: 'server_error', rawResponse: response.body});
      }
      await this.sleep(MEDIA_PROCESSING_POLL_MS);
    }
    this.log.warn('Threads media processing timeout', {container_id: containerId});
    throw new ThreadsPublishError({userMessage: THREADS_MEDIA_TIMEOUT_MESSAGE, category: 'server_error'});
  }
}

export const THREADS_FACTORY: NetworkPublisherFactory<NonNullable<ReturnType<typeof THREADS_CREDENTIALS.config>>> = {
  ...skeletonFactory('THREADS', 'Threads', THREADS_CREDENTIALS),
  implemented: true,
  createPublisher: (credentials, _post: PublishPostRow, _ctx: PublishContext) =>
    new ThreadsPublisher({client: new GraphClient(credentials.accessToken), baseUrl: credentials.baseUrl, transforms: new MediaTransforms()}),
};

