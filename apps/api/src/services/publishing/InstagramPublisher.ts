/**
 * Publishes one post to Instagram through the Graph API: feed (image, carousel), Reel, Story and the first comment.
 * A port of TryPost `InstagramPublisher` (lines 62-870), same call sequence, same checkpoints, same error mapping.
 *
 * Differences that are on purpose: the server never processes media (the Story background and the Reel cover are URLs
 * built by `MediaTransforms`), and the token travels in the `Authorization` header. Both Instagram Login
 * (`graph.instagram.com`) and Facebook Login (`graph.facebook.com`, the Page token) publish through the same code; the
 * caller picks `baseUrl` and the client's token.
 */
import {
  altTextMaxLength,
  classifyMedia,
  contentTypeNetwork,
  displayLength,
  instagramCollaborators,
  isContentType,
  maxContentLength,
  plainText,
  preferredImageDimensions,
  supportsCustomVideoCover,
  threadRepliesOf,
  threadReplyViolations,
} from '@plunk/shared';

import {messageFor} from '../posts/PostErrors.js';
import {ChannelPermissions} from '../social/ChannelPermissions.js';
import {GraphConnectionError, type GraphClient} from './GraphClient.js';
import type {GraphResponse} from './GraphResponse.js';
import {
  COMMENT_UNCONFIRMED_MESSAGE,
  containerStatusError,
  instagramErrorFor,
  isDocumentedRejection,
  isMediaNotReady,
  isRateLimit,
  isTransientFailure,
} from './InstagramErrors.js';
import {
  ContentLimitError,
  InstagramCommentSkipped,
  InstagramPublishError,
  MissingPermissionError,
  PlatformUnavailableError,
} from './PublishErrors.js';
import {
  INSTAGRAM_COMMENT_PENDING,
  INSTAGRAM_STATUS,
  INSTAGRAM_WORKFLOW,
  instagramCommentIsUnconfirmed,
  instagramWorkflow,
  type PostContext,
  resumableSegments,
  segmentHash,
  THREAD_PROGRESS,
  type ThreadSegment,
} from './PublishCheckpoint.js';
import {currentUrl, type MediaFile, type MediaTransforms} from '../media/MediaTransforms.js';

export const STATUS_RETRY_DELAY_SECONDS = 60;
/** Two hours of delayed retries for processing and transient Graph failures. */
export const STATUS_MAX_RETRIES = 120;
export const COMMENT_SKIPPED = 'instagram_comment_skipped';
export const MEDIA_WARNINGS_RESULT = 'media_warnings';

const WORKFLOW_CAROUSEL_CHILDREN = 'carousel_children';
const WORKFLOW_FINAL_CONTAINER = 'final_container';

type Json = Record<string, unknown>;
type Params = Record<string, unknown>;

export interface InstagramPost {
  id: string;
  content: string | null;
  contentType: string | null;
  meta: unknown;
  media: unknown;
  errorContext: PostContext | null;
  account: {platformUserId: string; platform: string; metaLogin: 'INSTAGRAM' | 'UNIFIED'; scopes: unknown};
}

export interface PublishResult {
  id: string;
  url: string | null;
  container_id_only?: true;
  thread_reply_ids?: string[];
  [COMMENT_SKIPPED]?: true;
  [MEDIA_WARNINGS_RESULT]?: string[];
}

export interface InstagramPublisherOptions {
  client: GraphClient;
  /** `https://graph.instagram.com/vNN.N` or `https://graph.facebook.com/vNN.N`. */
  baseUrl: string;
  transforms: MediaTransforms;
  /** Persists `post.errorContext` (TryPost `writePublication`), so a crash resumes from it. */
  writeContext: (postId: string, context: PostContext) => Promise<void>;
  log?: {warn: (message: string, data?: unknown) => void; error: (message: string, data?: unknown) => void};
}

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const stringId = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const stringList = (values: unknown): string[] | null => (Array.isArray(values) ? values.filter(value => stringId(value) !== null) as string[] : null);

/** The post's media as items; a row with no usable kind is not an item. */
const itemsOf = (media: unknown): MediaFile[] => (Array.isArray(media) ? media.filter(isRecord) as MediaFile[] : []);
const metaOf = (item: MediaFile): Json => (isRecord(item.meta) ? item.meta : {});
const isVideo = (item: MediaFile): boolean => {
  const type = (item as Json).type;
  return type === 'video' || (type !== 'image' && classifyMedia(item.mime_type, item.path) === 'video');
};

function altTextFor(item: MediaFile): string | null {
  const alt = metaOf(item).alt_text;
  const max = altTextMaxLength('INSTAGRAM');
  if (typeof alt !== 'string' || alt.trim() === '' || max === null) return null;
  return Array.from(alt.trim()).slice(0, max).join('');
}

function userTagsOf(item: MediaFile): Array<{username: string; x: number; y: number}> {
  const tags = metaOf(item).user_tags;
  if (!Array.isArray(tags)) return [];
  return tags
    .filter((tag): tag is Json => isRecord(tag) && typeof tag.username === 'string' && Number.isFinite(Number(tag.x)) && Number.isFinite(Number(tag.y)) && tag.x !== '' && tag.y !== '')
    .map(tag => ({username: (tag.username as string).replace(/^@+/, ''), x: Math.min(1, Math.max(0, Number(tag.x))), y: Math.min(1, Math.max(0, Number(tag.y)))}));
}

const coverOffsetMs = (item: MediaFile): number | null => {
  const offset = metaOf(item).cover_offset_ms;
  return typeof offset === 'number' && Number.isFinite(offset) && offset >= 0 ? Math.trunc(offset) : null;
};

const coverOf = (item: MediaFile): MediaFile | null => {
  const cover = metaOf(item).cover;
  return isRecord(cover) && (stringId(cover.url) !== null || stringId(cover.path) !== null) ? (cover as MediaFile) : null;
};

const coverSourceOf = (item: MediaFile): 'frame' | 'image' => {
  const source = metaOf(item).cover_source;
  if (source === 'frame' || source === 'image') return source;
  return coverOf(item) !== null ? 'image' : 'frame';
};

const jsonList = (name: string, values: unknown[]): Params => (values.length === 0 ? {} : {[name]: JSON.stringify(values)});

export class InstagramPublisher {
  private post!: InstagramPost;
  private warnings: string[] = [];

  constructor(private readonly options: InstagramPublisherOptions) {}

  private get client(): GraphClient {
    return this.options.client;
  }

  private get log(): NonNullable<InstagramPublisherOptions['log']> {
    return this.options.log ?? {warn: () => undefined, error: () => undefined};
  }

  private get meta(): Json {
    return isRecord(this.post.meta) ? this.post.meta : {};
  }

  /** `PublishContentValidator::validate`: nothing is sent when the post cannot go out as it stands. */
  validate(post: InstagramPost): void {
    const type = post.contentType;
    if (!isContentType(type) || contentTypeNetwork(type) !== 'INSTAGRAM') return;
    const subject = {platform: post.account.platform, metaLogin: post.account.metaLogin, scopes: post.account.scopes};
    const replies = threadRepliesOf(isRecord(post.meta) ? post.meta : {});
    const uses: Array<'publish' | 'thread_replies'> = replies.length > 0 ? ['publish', 'thread_replies'] : ['publish'];
    const blocked = ChannelPermissions.blockingFeature(subject, uses);
    if (blocked) throw new MissingPermissionError(ChannelPermissions.reconnectMessage('Instagram', blocked), blocked);

    const violation = threadReplyViolations(type, isRecord(post.meta) ? post.meta : {})[0];
    if (violation) throw new ContentLimitError(messageFor(violation.code));

    if (type === 'instagram_story') return;
    const text = this.caption(post);
    if (text !== null && displayLength(text) > maxContentLength('INSTAGRAM')) throw new ContentLimitError('The caption is too long for Instagram.');
  }

  private caption(post: InstagramPost): string | null {
    if (post.content === null || post.content === '') return null;
    const text = plainText(post.content);
    return text.trim() === '' ? null : text;
  }

  async publish(post: InstagramPost): Promise<PublishResult> {
    this.post = post;
    this.warnings = [];
    this.validate(post);

    const instagramId = post.account.platformUserId;
    const content = this.caption(post);
    const mediaIds = itemsOf(post.media).map(item => String((item as Json).id ?? ''));
    const rootHash = segmentHash(content ?? '', mediaIds);

    try {
      const result = await this.publishThread(rootHash, () => this.publishMedia(instagramId, content), (text, root) => this.publishFirstComment(root, text));
      return this.withWarnings(result);
    } catch (error) {
      if (error instanceof InstagramCommentSkipped) {
        return this.withWarnings({id: error.root.id, url: error.root.url ?? null, [COMMENT_SKIPPED]: true});
      }
      throw error;
    }
  }

  private withWarnings(result: PublishResult): PublishResult {
    return this.warnings.length === 0 ? result : {...result, [MEDIA_WARNINGS_RESULT]: [...new Set(this.warnings)]};
  }

  /** `PublishesThreads::publishThread` for Instagram's single first comment. */
  private async publishThread(
    rootHash: string,
    postRoot: () => Promise<PublishResult>,
    postReply: (text: string, root: PublishResult) => Promise<{id: string}>,
  ): Promise<PublishResult> {
    const replies = threadRepliesOf(this.meta).map(reply => ({text: plainText(reply.text)}));
    const replyHashes = replies.map(reply => segmentHash(reply.text, []));
    let posted: Array<ThreadSegment & Json> = resumableSegments(this.post.errorContext, replyHashes) as Array<ThreadSegment & Json>;

    if (posted.length === 0) {
      const root = await postRoot();
      posted = [{hash: rootHash, ...root, id: String(root.id)} as ThreadSegment & Json];
      if (replies.length > 0) await this.remember(posted);
    }

    for (const [index, reply] of replies.entries()) {
      const position = index + 1;
      if (posted[position] !== undefined) continue;
      const result = await postReply(reply.text, posted[0] as unknown as PublishResult);
      posted.push({hash: replyHashes[index]!, ...result, id: String(result.id)} as ThreadSegment & Json);
      await this.remember(posted);
    }

    const root: PublishResult = {id: String(posted[0]!.id), url: (posted[0]!.url as string | null | undefined) ?? null};
    return replies.length === 0 ? root : {...root, thread_reply_ids: posted.slice(1).map(segment => segment.id)};
  }

  private async remember(posted: ThreadSegment[]): Promise<void> {
    await this.writeContext({...(this.post.errorContext ?? {}), [THREAD_PROGRESS]: posted});
  }

  private async writeContext(context: PostContext): Promise<void> {
    this.post.errorContext = context;
    await this.options.writeContext(this.post.id, context);
  }

  private async publishMedia(instagramId: string, content: string | null): Promise<PublishResult> {
    const pending = instagramWorkflow(this.post.errorContext);
    if (pending !== null) return this.resumeWorkflow(instagramId, content, pending);

    const media = itemsOf(this.post.media);
    if (media.length === 0) throw new InstagramPublishError({userMessage: 'Instagram requires at least one image or video.', category: 'media_format'});

    const first = media[0]!;
    switch (this.post.contentType) {
      case 'instagram_reel': return this.publishReel(instagramId, content, first);
      case 'instagram_story': return this.publishStory(instagramId, first);
      case 'instagram_feed': return this.publishFeed(instagramId, content, media);
      default: throw new InstagramPublishError({userMessage: `Unsupported Instagram content type: ${this.post.contentType ?? ''}`, category: 'content_policy'});
    }
  }

  private async publishFirstComment(root: PublishResult, text: string): Promise<{id: string}> {
    if (root.container_id_only === true) throw new InstagramCommentSkipped(root);

    const context = this.post.errorContext ?? {};
    if (instagramCommentIsUnconfirmed(context)) throw this.unconfirmedComment();

    // A redelivered job must treat a comment in flight as unconfirmed.
    await this.writeContext({...context, [INSTAGRAM_COMMENT_PENDING]: true});

    let response: GraphResponse;
    try {
      response = await this.client.postForm(`${this.options.baseUrl}/${root.id}/comments`, {message: text}, 1);
    } catch (error) {
      if (error instanceof GraphConnectionError) throw this.unconfirmedComment();
      throw error;
    }

    if (this.commentResponseIsUnconfirmed(response)) throw this.unconfirmedComment(response);
    if (response.failed) {
      await this.writeContext(context);
      throw instagramErrorFor(response);
    }
    const commentId = stringId(response.get('id'));
    if (commentId === null) throw this.unconfirmedComment(response);
    return {id: commentId};
  }

  private commentResponseIsUnconfirmed(response: GraphResponse): boolean {
    if (response.serverError || response.requestTimeout) return true;
    if (!response.failed) return false;
    if (isRateLimit(response) || isDocumentedRejection(response)) return false;
    return isTransientFailure(response);
  }

  private unconfirmedComment(response?: GraphResponse): InstagramPublishError {
    return new InstagramPublishError({userMessage: COMMENT_UNCONFIRMED_MESSAGE, category: 'server_error', rawResponse: response?.body ?? null});
  }

  private publishFeed(instagramId: string, content: string | null, media: MediaFile[]): Promise<PublishResult> {
    if (media.length > 1) return this.publishCarousel(instagramId, content, media);
    const first = media[0]!;
    if (isVideo(first)) return this.publishReel(instagramId, content, first);
    return this.publishSingleImage(instagramId, content, first);
  }

  private async publishSingleImage(instagramId: string, content: string | null, media: MediaFile): Promise<PublishResult> {
    const params: Params = {image_url: this.imageUrl(media), caption: content};
    const alt = altTextFor(media);
    if (alt !== null) params.alt_text = alt;
    Object.assign(params, jsonList('user_tags', userTagsOf(media)), this.sharedOptions(), this.collaboratorsParam());
    const containerId = await this.createContainer(instagramId, params, 'container');
    return this.finishContainer(instagramId, containerId);
  }

  private async publishReel(instagramId: string, content: string | null, media: MediaFile): Promise<PublishResult> {
    const containerId = await this.createContainer(
      instagramId,
      {video_url: currentUrl(media), caption: content, media_type: 'REELS', ...this.reelCoverParam(media), ...this.sharedOptions(), ...this.collaboratorsParam(), ...this.reelOptions()},
      'reel container',
    );
    return this.finishContainer(instagramId, containerId);
  }

  private async publishStory(instagramId: string, media: MediaFile): Promise<PublishResult> {
    const params: Params = {media_type: 'STORIES', ...this.sharedOptions()};
    if (isVideo(media)) {
      params.video_url = currentUrl(media);
    } else {
      const variant = this.options.transforms.storyImage(media, preferredImageDimensions('instagram_story'));
      if (variant.warning) this.warn(variant.warning);
      params.image_url = variant.url;
      Object.assign(params, jsonList('user_tags', userTagsOf(media).map(tag => ({username: tag.username}))));
    }
    const containerId = await this.createContainer(instagramId, params, 'story container');
    return this.finishContainer(instagramId, containerId);
  }

  private async publishCarousel(instagramId: string, content: string | null, items: MediaFile[]): Promise<PublishResult> {
    const children: string[] = [];
    const processing: string[] = [];

    for (const media of items) {
      const video = isVideo(media);
      const params: Params = {is_carousel_item: 'true'};
      if (video) {
        Object.assign(params, {video_url: currentUrl(media), media_type: 'VIDEO'}, this.thumbOffsetParam(media));
      } else {
        params.image_url = this.imageUrl(media);
        const alt = altTextFor(media);
        if (alt !== null) params.alt_text = alt;
        Object.assign(params, jsonList('user_tags', userTagsOf(media)));
      }

      const response = await this.send(() => this.client.postJson(`${this.options.baseUrl}/${instagramId}/media`, params));
      if (response.failed) {
        this.log.error('Instagram carousel item creation failed', {body: response.body});
        continue;
      }
      const childId = stringId(response.get('id'));
      if (childId === null) {
        this.log.error('Instagram carousel item creation returned no ID', {body: response.body});
        continue;
      }
      children.push(childId);
      if (video) processing.push(childId);
    }

    if (children.length === 0) throw new InstagramPublishError({userMessage: 'Failed to create any carousel items', category: 'server_error'});
    return this.finishCarousel(instagramId, content, children, processing);
  }

  /** Options Instagram accepts on every container except carousel children, which never get the AI label. */
  private sharedOptions(): Params {
    return this.meta.is_ai_generated === true ? {is_ai_generated: 'true'} : {};
  }

  /** Reel-only options: a feed video is also sent as REELS, so they apply only when the user picked the Reel type. */
  private reelOptions(): Params {
    if (this.post.contentType !== 'instagram_reel') return {};
    const options: Params = {share_to_feed: (this.meta.share_to_feed ?? true) ? 'true' : 'false'};
    const trial = this.trialParams();
    if (trial !== null) options.trial_params = trial;
    const audio = this.audioConfiguration();
    if (audio !== null) options.audio_configuration = audio;
    return options;
  }

  private trialParams(): string | null {
    const graduation = this.meta.trial_graduation;
    return graduation === 'MANUAL' || graduation === 'SS_PERFORMANCE' ? JSON.stringify({graduation_strategy: graduation}) : null;
  }

  /** The picked music, which the Audio API only takes from an account connected through Facebook. */
  private audioConfiguration(): string | null {
    const audio = isRecord(this.meta.audio) ? this.meta.audio : {};
    const audioId = audio.id;
    if (audioId === undefined || audioId === null || audioId === '') return null;
    if (this.post.account.metaLogin !== 'UNIFIED') {
      throw new InstagramPublishError({userMessage: 'Music needs the Instagram account connected through Facebook.', category: 'content_policy'});
    }
    const volume = (key: string): number | undefined => (audio[key] === undefined || audio[key] === null ? undefined : Math.trunc(Number(audio[key])));
    const config: Json = {audio_id: String(audioId)};
    if (volume('audio_volume') !== undefined) config.audio_volume = volume('audio_volume');
    if (volume('video_volume') !== undefined) config.video_volume = volume('video_volume');
    return JSON.stringify(config);
  }

  /** Instagram reads `collaborators` as a JSON array of usernames. Stories and carousel children take none. */
  private collaboratorsParam(): Params {
    return jsonList('collaborators', instagramCollaborators(Array.isArray(this.meta.collaborators) ? this.meta.collaborators : []));
  }

  /**
   * A Reel's cover: the uploaded image when the Reel type is picked (Instagram takes `cover_url` on Reels only and prefers
   * it over `thumb_offset`), else the picked frame as its time. An image that cannot be made a JPEG falls back to the
   * frame rather than failing.
   */
  private reelCoverParam(media: MediaFile): Params {
    const cover = coverOf(media);
    if (cover === null || coverSourceOf(media) === 'frame' || !(isContentType(this.post.contentType) && supportsCustomVideoCover(this.post.contentType))) {
      return this.thumbOffsetParam(media);
    }
    const variant = this.options.transforms.reelCover(cover);
    if (variant === null) {
      this.warn('cover_not_converted');
      this.log.warn('Instagram Reel cover could not be prepared; publishing with the picked frame', {post_id: this.post.id});
      return this.thumbOffsetParam(media);
    }
    return {cover_url: variant.url};
  }

  private thumbOffsetParam(media: MediaFile): Params {
    const offset = coverOffsetMs(media);
    return offset === null ? {} : {thumb_offset: offset};
  }

  /** The URL an image goes out with: HEIC is published as the JPEG Cloudflare answers (the server never converts). */
  private imageUrl(media: MediaFile): string {
    const variant = this.options.transforms.feedImage(media);
    if (variant.warning) this.warn(variant.warning);
    return variant.url;
  }

  private warn(code: string): void {
    this.warnings.push(code);
  }

  private async finishCarousel(instagramId: string, content: string | null, children: string[], processing: string[]): Promise<PublishResult> {
    const workflow = {stage: WORKFLOW_CAROUSEL_CHILDREN, child_container_ids: children, processing_child_container_ids: processing};
    for (const childId of processing) await this.waitForMediaProcessing(childId, workflow);

    const carouselId = await this.createContainer(
      instagramId,
      {media_type: 'CAROUSEL', caption: content, children: children.join(','), ...this.sharedOptions(), ...this.collaboratorsParam()},
      'carousel container',
    );
    return this.finishContainer(instagramId, carouselId);
  }

  private async resumeWorkflow(instagramId: string, content: string | null, workflow: Json): Promise<PublishResult> {
    const mediaId = stringId(workflow.media_id);
    if (mediaId !== null) return this.publishedMedia(mediaId);

    if (workflow.stage === WORKFLOW_FINAL_CONTAINER) {
      const containerId = stringId(workflow.container_id);
      if (containerId !== null) return this.finishContainer(instagramId, containerId);
    }

    if (workflow.stage === WORKFLOW_CAROUSEL_CHILDREN) {
      const children = stringList(workflow.child_container_ids);
      const processing = stringList(workflow.processing_child_container_ids ?? []);
      if (children !== null && children.length > 0 && processing !== null) return this.finishCarousel(instagramId, content, children, processing);
    }

    throw new InstagramPublishError({userMessage: 'Instagram publish state is invalid and cannot be resumed.', category: 'server_error'});
  }

  private async finishContainer(instagramId: string, containerId: string): Promise<PublishResult> {
    const status = await this.waitForMediaProcessing(containerId, {stage: WORKFLOW_FINAL_CONTAINER, container_id: containerId});
    if (status === 'PUBLISHED') return this.alreadyPublishedContainer(containerId);
    return this.publishContainer(instagramId, containerId);
  }

  private async publishContainer(instagramId: string, containerId: string): Promise<PublishResult> {
    const workflow = {stage: WORKFLOW_FINAL_CONTAINER, container_id: containerId};
    const response = await this.send(() => this.client.postJson(`${this.options.baseUrl}/${instagramId}/media_publish`, {creation_id: containerId}), containerId, workflow);

    if (response.failed) {
      this.log.error('Instagram publish failed', {status: response.status, body: response.body});
      if (!isDocumentedRejection(response) && (isTransientFailure(response) || isMediaNotReady(response))) {
        throw this.pendingContainer(containerId, workflow, response.status);
      }
      throw instagramErrorFor(response);
    }

    const mediaId = stringId(response.get('id'));
    if (mediaId === null) throw this.pendingContainer(containerId, workflow, response.status);

    await this.rememberPublishedMedia(containerId, mediaId);
    return this.publishedMedia(mediaId);
  }

  /** One status query per run (a delayed retry re-asks), not a loop in the worker. */
  private async waitForMediaProcessing(containerId: string, workflow: Json): Promise<'FINISHED' | 'PUBLISHED'> {
    const response = await this.send(
      () => this.client.get(`${this.options.baseUrl}/${containerId}`, {fields: 'status_code,status'}),
      containerId,
      workflow,
    );

    if (response.failed) {
      if (!isTransientFailure(response)) throw instagramErrorFor(response);
      throw this.pendingContainer(containerId, workflow, response.status);
    }

    const rawCode = response.get('status_code');
    const statusCode = typeof rawCode === 'string' ? rawCode : rawCode === undefined || rawCode === null ? '' : String(rawCode);
    switch (statusCode) {
      case 'FINISHED':
      case 'PUBLISHED':
        return statusCode;
      case 'ERROR': {
        const status = response.get('status');
        this.log.error('Instagram media processing failed', {status_code: statusCode, status, body: response.body});
        throw containerStatusError(status, response.body);
      }
      case 'EXPIRED':
        throw new InstagramPublishError({userMessage: 'Media container expired. Please try again in a few minutes.', category: 'server_error', rawResponse: response.body});
      default:
        throw this.pendingContainer(containerId, workflow, null, statusCode !== '' ? statusCode : null);
    }
  }

  /** Persist the media id before the permalink fetch so a crash after `media_publish` resumes with the real id. */
  private async rememberPublishedMedia(containerId: string, mediaId: string): Promise<void> {
    await this.writeContext({
      ...(this.post.errorContext ?? {}),
      [INSTAGRAM_WORKFLOW]: {stage: WORKFLOW_FINAL_CONTAINER, container_id: containerId, media_id: mediaId},
    });
  }

  private async publishedMedia(mediaId: string): Promise<PublishResult> {
    try {
      const response = await this.client.get(`${this.options.baseUrl}/${mediaId}`, {fields: 'permalink'});
      return {id: mediaId, url: stringId(response.get('permalink'))};
    } catch (error) {
      if (error instanceof GraphConnectionError) return {id: mediaId, url: null};
      throw error;
    }
  }

  /**
   * The container node has no published media id. Listing /media and taking the first can bind a different post of the
   * same account, so the container id is kept until `media_publish` has checkpointed a media id.
   */
  private alreadyPublishedContainer(containerId: string): PublishResult {
    return {id: containerId, url: null, container_id_only: true};
  }

  /** A dropped connection on a container request is an outage with the checkpoint (when a container is known). */
  private async send(request: () => Promise<GraphResponse>, containerId?: string, workflow?: Json): Promise<GraphResponse> {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof GraphConnectionError)) throw error;
      if (containerId !== undefined && workflow !== undefined) throw this.pendingContainer(containerId, workflow);
      throw new PlatformUnavailableError(`Instagram API unreachable: ${error.message}`, {retryDelaySeconds: STATUS_RETRY_DELAY_SECONDS, maxRetries: STATUS_MAX_RETRIES});
    }
  }

  private pendingContainer(containerId: string, workflow: Json, httpStatus: number | null = null, statusCode: string | null = null): PlatformUnavailableError {
    const context: PostContext = {[INSTAGRAM_WORKFLOW]: workflow};
    if (statusCode !== null && statusCode !== '') context[INSTAGRAM_STATUS] = statusCode;
    return new PlatformUnavailableError(`Instagram is still processing container ${containerId}`, {
      httpStatus,
      context,
      retryDelaySeconds: STATUS_RETRY_DELAY_SECONDS,
      maxRetries: STATUS_MAX_RETRIES,
    });
  }

  private async createContainer(instagramId: string, parameters: Params, label: string): Promise<string> {
    const response = await this.send(() => this.client.postJson(`${this.options.baseUrl}/${instagramId}/media`, parameters));

    if (response.failed) {
      this.log.error(`Instagram ${label} creation failed`, {status: response.status, body: response.body});
      if (!isDocumentedRejection(response) && isTransientFailure(response)) {
        throw new PlatformUnavailableError(`Instagram ${label} creation failed transiently`, {
          httpStatus: response.status,
          retryDelaySeconds: STATUS_RETRY_DELAY_SECONDS,
          maxRetries: STATUS_MAX_RETRIES,
        });
      }
      throw instagramErrorFor(response);
    }

    const id = stringId(response.get('id'));
    if (id === null) throw new InstagramPublishError({userMessage: `Instagram ${label} creation failed: No container ID returned`, category: 'server_error'});
    return id;
  }
}
