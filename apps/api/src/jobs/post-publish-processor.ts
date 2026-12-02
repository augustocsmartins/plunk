/**
 * The publish job (TryPost `PublishToSocialPlatform`): claims nothing itself, but runs one post's publication under a
 * per-post lock, checkpoints for crash resume, and maps what the publisher throws to retry, wait or fail.
 */
import {type Job, Worker} from 'bullmq';
import {DelayedError} from 'bullmq';
import type {RedisOptions} from 'ioredis';
import {randomUUID} from 'node:crypto';
import signale from 'signale';

import {mediaViolation, type MediaItemInput, isContentType, threadRepliesOf, type PostMeta, type SocialNetwork} from '@plunk/shared';
import type {SocialAccount} from '@plunk/db';

import {REDIS_URL} from '../app/constants.js';
import {type InstagramConfig, loadInstagramConfig} from '../app/instagramConfig.js';
import {prisma} from '../database/prisma.js';
import {redis} from '../database/redis.js';
import {MediaTransforms} from '../services/media/MediaTransforms.js';
import {assertStoredMediaPublic, MediaNotPublicError} from '../services/media/MediaPublicUrlGuard.js';
import {messageFor} from '../services/posts/PostErrors.js';
import {GraphClient, type GraphClientOptions} from '../services/publishing/GraphClient.js';
import {InstagramPublisher} from '../services/publishing/InstagramPublisher.js';
import {
  COMMENT_SKIPPED,
  MEDIA_WARNINGS_RESULT,
  type NetworkPublisher,
  type NetworkPublisherFactory,
  type PublishablePost,
  type PublishContext,
  type PublishPostRow,
  type PublishResult,
} from '../services/publishing/NetworkPublisher.js';
import {createPublishContext} from '../services/publishing/PublishContext.js';
import {defaultPublisherRegistry, networkOf, type PublisherRegistry} from '../services/publishing/PublisherRegistry.js';
import {COMMENT_UNCONFIRMED_MESSAGE} from '../services/publishing/InstagramErrors.js';
import {
  DEFAULT_RETRY_DELAY_SECONDS,
  JOB_TIMEOUT_MS,
  MAX_PLATFORM_UNAVAILABLE_RETRIES,
  type PostPublishJobData,
  enqueuePostPublishFor,
  POST_CONTROL_QUEUE,
  postPublishQueueName,
} from '../services/publishing/PostPublishQueue.js';
import {
  finalizePublication,
  isClosed,
  isWaitingForLimitRetry,
  markPublicationFailed,
  markPublicationPublished,
  markPublicationPublishing,
  markPublicationWaitingForLimitRetry,
  writePublication,
} from '../services/publishing/PublicationState.js';
import {bindPublishedReel, type PublishedReel, publishesAsReel} from '../services/social/InstagramNextReelService.js';
import {
  type PublishCredentials,
  markAccountTokenExpired,
  resolvePublishCredentials,
  verifyPublishCredentials,
} from '../services/publishing/PublishCredentials.js';
import {
  type PostContext,
  contextOf,
  hasCheckpoint,
  instagramCommentIsUnconfirmed,
  INSTAGRAM_WORKFLOW,
  limitRetriesSoFar,
  LIMIT_RETRIES,
  MEDIA_WARNINGS,
  nextLimitAttemptAt,
  PUBLISH_STEPS,
  threadFailureMessage,
  withoutLimitWaitCheckpoints,
} from '../services/publishing/PublishCheckpoint.js';
import {
  MissingPermissionError,
  PlatformUnavailableError,
  SocialPublishError,
  TokenExpiredError,
} from '../services/publishing/PublishErrors.js';
import {ChannelPermissions} from '../services/social/ChannelPermissions.js';
import {parseRedisUrl} from '../utils/redis.js';
import {processPostPublishSchedule} from './post-publish-scheduler.js';

export const ACCOUNT_DISCONNECTED_MESSAGE = 'Social account is disconnected';
export const ACCOUNT_TOKEN_EXPIRED_MESSAGE = 'Social account session expired — please reconnect';
export const PLATFORM_UNAVAILABLE_MESSAGE = "The platform is temporarily unavailable. We'll retry shortly.";
export const PLATFORM_UNAVAILABLE_EXHAUSTED_MESSAGE = 'The platform stayed unavailable after several retries. Please try again later.';
export const NETWORK_NOT_AVAILABLE_MESSAGE = 'Publishing to this network is not available yet.';
export const UNEXPECTED_ERROR_MESSAGE = 'An unexpected error occurred while publishing. Please try again.';

type PostRow = PublishPostRow;

/** What the job calls: the one method every network's publisher has (the second argument is the D5 checkpoint context). */
export interface PublisherLike {
  publish(post: PublishablePost, ctx?: PublishContext): Promise<PublishResult>;
}

/**
 * The job's dependencies. The first four members are Instagram's own and stay as they were (the one-network composition the stage 4
 * tests use); every other network comes from `registry`, a {@link PublisherRegistry} (the six stage 5 rows by default).
 */
export interface PublishProcessorDeps {
  config: () => InstagramConfig | null;
  /** Builds Instagram's publisher for a post once its credentials are known. */
  createPublisher: (credentials: PublishCredentials, post: PostRow, ctx: PublishContext) => PublisherLike;
  resolveCredentials: (account: SocialAccount, config: InstagramConfig) => Promise<PublishCredentials>;
  verifyCredentials: (account: SocialAccount, config: InstagramConfig) => Promise<void>;
  /** Every network but Instagram; a missing registry means the stage 5 skeletons. */
  registry?: PublisherRegistry;
  /** Queues the next attempt (a delayed retry or a released limit wait) on the post's network queue. */
  enqueue: (postId: string, uniqueAttempt: number, delayMs: number) => Promise<void>;
  /** Hands a failure that can be ours to the error tracker; documented rejections and expired tokens are not reported. */
  report: (error: unknown, context: Record<string, unknown>) => void;
  now: () => Date;
  /** Hands a Reel that just went out to the "next Reel" automations (B4b); defaults to {@link bindPublishedReel}. */
  bindReel?: (reel: PublishedReel) => Promise<unknown>;
  log: {warn: (message: string, data?: unknown) => void; error: (message: string, data?: unknown) => void};
}

export function defaultPublishDeps(graph: GraphClientOptions = {}): PublishProcessorDeps {
  const transforms = new MediaTransforms();
  return {
    config: () => loadInstagramConfig(),
    createPublisher: credentials =>
      new InstagramPublisher({
        client: new GraphClient(credentials.accessToken, graph),
        baseUrl: credentials.baseUrl,
        transforms,
        writeContext: (postId, context) => writePublication(postId, {errorContext: context}),
        log: {warn: (m, d) => signale.warn(m, d), error: (m, d) => signale.error(m, d)},
      }),
    resolveCredentials: (account, config) => resolvePublishCredentials(account, config, graph.fetch ? {fetch: graph.fetch} : {}),
    verifyCredentials: (account, config) => verifyPublishCredentials(account, config, graph.fetch ? {fetch: graph.fetch} : {}),
    enqueue: (postId, uniqueAttempt, delayMs) => enqueuePostPublishFor(postId, uniqueAttempt, delayMs),
    report: (error, context) => signale.error('[POST-PUBLISH] Unreported failure', error instanceof Error ? error.name : 'error', context),
    now: () => new Date(),
    log: {warn: (m, d) => signale.warn(m, d), error: (m, d) => signale.error(m, d)},
  };
}

/** Instagram's factory over the legacy dependencies: what the job knows about Instagram is only what it knows about any network. */
const instagramFactory = (deps: PublishProcessorDeps): NetworkPublisherFactory<InstagramConfig> => ({
  network: 'INSTAGRAM',
  label: 'Instagram',
  implemented: true,
  config: () => deps.config(),
  resolveCredentials: (account, config) => deps.resolveCredentials(account, config),
  verifyCredentials: (account, config) => deps.verifyCredentials(account, config),
  createPublisher: (credentials, post, ctx) => deps.createPublisher(credentials, post, ctx),
  resumeCheckpoints: [INSTAGRAM_WORKFLOW],
  discardOnLimitWait: [],
});

let stageRegistry: PublisherRegistry | undefined;

/** The factory the job publishes a network with; null when none is registered (the post is refused as not available yet). */
function factoryFor(deps: PublishProcessorDeps, network: SocialNetwork): NetworkPublisherFactory | null {
  if (network === 'INSTAGRAM') return (deps.registry?.get('INSTAGRAM') ?? instagramFactory(deps)) as NetworkPublisherFactory;
  return (deps.registry ?? (stageRegistry ??= defaultPublisherRegistry())).get(network);
}

const postFor = (postId: string): Promise<PostRow | null> =>
  prisma.post.findUnique({where: {id: postId}, include: {socialAccount: true, medias: {select: {path: true}}}});

/** The post as the publisher reads it, whatever the network. */
function toPublishablePost(post: PostRow, account: SocialAccount, network: SocialNetwork, context: PostContext | null): PublishablePost {
  return {
    id: post.id,
    content: post.content,
    contentType: post.contentType,
    meta: post.meta,
    media: post.media,
    errorContext: context,
    account: {id: account.id, platformUserId: account.platformUserId, platform: network, username: account.username, metaLogin: account.metaLogin, scopes: account.scopes, meta: account.meta},
  };
}

class PublishRun {
  private context: PostContext;
  /** The channel's network, or null when none claims its platform (the post is then refused as not available yet). */
  private readonly network: SocialNetwork | null;
  private readonly factory: NetworkPublisherFactory | null;

  constructor(private post: PostRow, private readonly deps: PublishProcessorDeps) {
    this.context = contextOf(post.errorContext);
    this.network = post.socialAccount === null ? null : networkOf(post.socialAccount.platform);
    this.factory = this.network === null ? null : factoryFor(deps, this.network);
  }

  private get account(): SocialAccount {
    return this.post.socialAccount!;
  }

  async handle(): Promise<void> {
    if (isClosed(this.post.publishStatus) || isWaitingForLimitRetry(this.post, this.deps.now())) return;

    if (this.post.socialAccount !== null && (this.factory === null || !this.factory.implemented)) {
      await this.failAndFinalize(NETWORK_NOT_AVAILABLE_MESSAGE, {category: 'refused', failed_at: this.stamp()});
      return;
    }
    if (this.post.socialAccount === null || this.account.status === 'DISCONNECTED') {
      await this.failAndFinalize(ACCOUNT_DISCONNECTED_MESSAGE);
      return;
    }
    if (this.account.status === 'TOKEN_EXPIRED') {
      await this.failAndFinalize(ACCOUNT_TOKEN_EXPIRED_MESSAGE, {category: 'token_expired', failed_at: this.stamp()});
      return;
    }
    if (await this.failForMissingScopes()) return;
    if (await this.failForInvalidMedia()) return;

    await markPublicationPublishing(this.post.id);

    // The publisher checkpoints through this object, so a retry in the same run sees what the first attempt saved.
    const publishable = toPublishablePost(this.post, this.account, this.network!, this.context);
    const ctx = createPublishContext(publishable);
    const maxAttempts = 2; // the original attempt and one more after a token refresh
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const credentials = await this.credentials();
        const publisher: NetworkPublisher = this.factory!.createPublisher(credentials, this.post, ctx);
        const result = await publisher.publish(publishable, ctx);
        await this.recordPublishResult(result);
        break;
      } catch (error) {
        this.context = publishable.errorContext ?? this.context;
        if (error instanceof PlatformUnavailableError) {
          await this.rescheduleForRetry(error);
          break;
        }
        if (error instanceof TokenExpiredError) {
          if (attempt < maxAttempts) {
            try {
              await this.verifyAccount();
              continue;
            } catch (refreshError) {
              if (refreshError instanceof PlatformUnavailableError) {
                await this.rescheduleForRetry(refreshError);
                break;
              }
              this.reportCaught(refreshError, {phase: 'token_refresh'});
              await this.failWithExpiredToken(error);
              break;
            }
          }
          this.reportCaught(error);
          await this.failWithExpiredToken(error);
          break;
        }
        if (error instanceof SocialPublishError) {
          if (error.isLimit() && (await this.waitForLimitRetry(error))) break;
          await this.failWithPublishError(error);
          break;
        }
        this.reportCaught(error);
        await this.markFailed(UNEXPECTED_ERROR_MESSAGE, this.failureContext({category: 'unknown'}));
        break;
      }
    }

    await finalizePublication(this.post.id);
  }

  private stamp(): string {
    return this.deps.now().toISOString();
  }

  private async credentials(): Promise<PublishCredentials> {
    const config = this.factory!.config();
    if (config === null) throw new Error(`${this.factory!.label} is not configured`);
    return this.factory!.resolveCredentials(this.account, config);
  }

  private async verifyAccount(): Promise<void> {
    const config = this.factory!.config();
    if (config === null) throw new Error(`${this.factory!.label} is not configured`);
    this.post.socialAccount = (await prisma.socialAccount.findUnique({where: {id: this.account.id}})) ?? this.account;
    await this.factory!.verifyCredentials(this.account, config);
  }

  private async recordPublishResult(result: PublishResult): Promise<void> {
    const threadReplyIds = result.thread_reply_ids;
    await markPublicationPublished(this.post, String(result.id), result.url ?? null, threadReplyIds);
    await this.bindNextReel(String(result.id));

    const warnings = result[MEDIA_WARNINGS_RESULT];
    if (result[COMMENT_SKIPPED] === true || (warnings && warnings.length > 0)) {
      await writePublication(this.post.id, {
        errorContext: {...(result[COMMENT_SKIPPED] === true ? {[COMMENT_SKIPPED]: true} : {}), ...(warnings && warnings.length > 0 ? {[MEDIA_WARNINGS]: warnings} : {})},
      });
    }
    await this.afterPublish(result);
  }

  /** What the network does once its post is out (a Facebook Reel's cover); a failure here never fails the publication. */
  private async afterPublish(result: PublishResult): Promise<void> {
    if (this.factory?.afterPublish === undefined) return;
    try {
      await this.factory.afterPublish(this.post, result);
    } catch (error) {
      this.deps.log.warn('[POST-PUBLISH] Could not run what follows the publication', {postId: this.post.id, error: error instanceof Error ? error.name : 'unknown'});
    }
  }

  /** A Reel Plunk just published is the next Reel of the automations armed before it; a failure here never fails the publication. */
  private async bindNextReel(mediaId: string): Promise<void> {
    if (!publishesAsReel(this.post)) return;
    try {
      await (this.deps.bindReel ?? bindPublishedReel)({workspaceId: this.post.workspaceId, socialAccountId: this.account.id, mediaId, publishedAt: this.deps.now()});
    } catch (error) {
      this.deps.log.warn('[POST-PUBLISH] Could not bind the published Reel to its automations', {postId: this.post.id, error: error instanceof Error ? error.name : 'unknown'});
    }
  }

  private async failForMissingScopes(): Promise<boolean> {
    const variant = ChannelPermissions.variantOf({platform: this.network!, metaLogin: this.account.metaLogin});
    if (variant === null) return false;
    const granted = Array.isArray(this.account.scopes) ? this.account.scopes.filter((scope): scope is string => typeof scope === 'string') : [];
    const missing = ChannelPermissions.missingFrom(granted, variant, 'publish');
    if (missing.length === 0) return false;
    await this.failAndFinalize(ChannelPermissions.reconnectMessage(this.factory!.label, 'publish'), {category: 'permission', missing_scopes: missing, failed_at: this.stamp()});
    return true;
  }

  /**
   * Media can become invalid after scheduling (a rule changed, `S3_PUBLIC_URL` moved): recheck it against the rules
   * every save runs and fail without calling the network. A resume of a publish the network already accepted (a checkpoint
   * the network's factory lists, or any D5 step) is not rechecked, nor is a target scheduled before the media checks existed.
   */
  private async failForInvalidMedia(): Promise<boolean> {
    if (this.post.scheduledBeforeMediaChecks || this.resumesAcceptedPublish()) return false;

    const items = (Array.isArray(this.post.media) ? this.post.media : []) as MediaItemInput[];
    const violation = isContentType(this.post.contentType) ? mediaViolation(this.post.contentType, items) : null;
    let message = violation === null ? null : messageFor(violation.code);
    if (message === null) {
      try {
        assertStoredMediaPublic(this.post.medias);
      } catch (error) {
        if (!(error instanceof MediaNotPublicError)) throw error;
        message = messageFor('posts.errors.media_not_public');
      }
    }
    if (message === null) return false;
    await this.failAndFinalize(message, this.failureContext({reason: 'media_invalid', category: 'media_format'}));
    return true;
  }

  /** The network already holds this post (its container, its publish id, a step of the D5 contract): its media is on the network. */
  private resumesAcceptedPublish(): boolean {
    return [...this.factory!.resumeCheckpoints, PUBLISH_STEPS].some(key => hasCheckpoint(this.context, key));
  }

  private async failWithPublishError(error: SocialPublishError): Promise<void> {
    this.reportCaught(error);
    await this.markFailed(error.userMessage, this.failureContext({category: error.category, platform_error_code: error.platformErrorCode, raw_response: error.context().raw_response}));
  }

  private async rescheduleForRetry(error: PlatformUnavailableError): Promise<void> {
    const previous = this.withSeparateRetryCounters(this.context);
    const hasOwnPolicy = error.maxRetries !== null || error.retryDelaySeconds !== null;
    const counterKey = hasOwnPolicy ? 'processing_retry_count' : 'retry_count';
    const retryCount = Number(previous[counterKey] ?? 0) + 1;
    const maxRetries = error.maxRetries ?? MAX_PLATFORM_UNAVAILABLE_RETRIES;
    const retryDelaySeconds = error.retryDelaySeconds ?? DEFAULT_RETRY_DELAY_SECONDS;
    const {max_retries: _a, retry_delay_seconds: _b, ...kept} = previous;
    const context: PostContext = {
      ...kept,
      ...error.context,
      category: 'platform_unavailable',
      http_status: error.httpStatus,
      [counterKey]: retryCount,
      ...(hasOwnPolicy ? {max_retries: maxRetries, retry_delay_seconds: retryDelaySeconds} : {}),
      detail: error.message,
    };

    if (retryCount > maxRetries && error.failure !== null) {
      await this.failWithPublishError(error.failure);
      return;
    }
    if (retryCount > maxRetries) {
      this.reportCaught(error, {retry_count: retryCount, max_retries: maxRetries});
      await this.markFailed(PLATFORM_UNAVAILABLE_EXHAUSTED_MESSAGE, {...context, failed_at: this.stamp()});
      return;
    }

    const nextAttemptAt = new Date(this.deps.now().getTime() + retryDelaySeconds * 1000);
    this.deps.log.warn('Publish rescheduled: platform unavailable', {post_id: this.post.id, next_attempt_at: nextAttemptAt.toISOString(), ...context});
    const stored: PostContext = {...context, last_attempt_at: this.stamp(), next_attempt_at: nextAttemptAt.toISOString()};
    await writePublication(this.post.id, {publishStatus: 'retrying', errorMessage: PLATFORM_UNAVAILABLE_MESSAGE, errorContext: stored});
    this.context = stored;
    await this.deps.enqueue(this.post.id, Number(context.retry_count ?? 0) + Number(context.processing_retry_count ?? 0), retryDelaySeconds * 1000);
  }

  /**
   * Before the processing budget had its own counter a status poll counted on `retry_count` and stored `max_retries`.
   * That count belongs to the poll budget, so the outage count of such a row starts over.
   */
  private withSeparateRetryCounters(context: PostContext): PostContext {
    if (!('max_retries' in context) || 'processing_retry_count' in context) return context;
    return {...context, processing_retry_count: Number(context.retry_count ?? 0), retry_count: 0};
  }

  /**
   * A limit refusal (rate limit, posting quota, daily cap) is not a failure yet: the post waits in `retrying` until
   * `retry_at`, when the sweep dispatches it again. Thread checkpoints stay so the retry resumes. False once spent.
   */
  private async waitForLimitRetry(error: SocialPublishError): Promise<boolean> {
    const retries = limitRetriesSoFar(this.context);
    const retryAt = nextLimitAttemptAt(retries, error.retryAt, this.deps.now());
    if (retryAt === null) return false;

    const context: PostContext = {
      ...withoutLimitWaitCheckpoints(this.context, this.factory?.discardOnLimitWait),
      category: 'rate_limit',
      platform_error_code: error.platformErrorCode,
      raw_response: error.context().raw_response ?? null,
      [LIMIT_RETRIES]: retries + 1,
      last_attempt_at: this.stamp(),
    };
    this.deps.log.warn('Publish waiting for a network limit', {post_id: this.post.id, platform_error_code: error.platformErrorCode, limit_retries: retries + 1, retry_at: retryAt.toISOString()});
    await markPublicationWaitingForLimitRetry(this.post.id, retryAt, error.userMessage, context);
    this.context = context;
    return true;
  }

  private reportCaught(error: unknown, extra: Record<string, unknown> = {}): void {
    this.deps.log.error('Social publish failed', {
      ...(error instanceof SocialPublishError ? error.context() : {}),
      post_id: this.post.id,
      platform: this.network?.toLowerCase() ?? this.post.socialAccount?.platform.toLowerCase() ?? null,
      content_type: this.post.contentType,
      exception: error instanceof Error ? error.constructor.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
      ...extra,
      media: this.mediaSnapshot(),
    });
    // An expired token and a documented rejection the user must act on are not ours to fix.
    if (error instanceof TokenExpiredError || (error instanceof SocialPublishError && error.isNetworkRejection())) return;
    this.deps.report(error, {post_id: this.post.id, ...extra});
  }

  /** The media the network tried to pull, so a CDN miss can be told from an API rejection. */
  private mediaSnapshot(): Array<{url: string | null; mime_type: string | null; size: number | null; type: string | null}> {
    if (!Array.isArray(this.post.media)) return [];
    return (this.post.media as unknown[]).map(raw => {
      const item = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      return {
        url: typeof item.url === 'string' ? item.url : null,
        mime_type: typeof item.mime_type === 'string' ? item.mime_type : null,
        size: typeof item.size === 'number' ? item.size : null,
        type: typeof item.type === 'string' ? item.type : null,
      };
    });
  }

  private async failWithExpiredToken(error: TokenExpiredError): Promise<void> {
    await this.markFailed(error.message, {category: 'token_expired', platform_error_code: error.platformErrorCode, failed_at: this.stamp()});
    await markAccountTokenExpired(this.account.id, error.message);
  }

  async markFailed(message: string, context: PostContext | null = null): Promise<void> {
    const failureContext = {...this.context, ...(context ?? {})};
    const text = instagramCommentIsUnconfirmed(failureContext) ? COMMENT_UNCONFIRMED_MESSAGE : message;
    const total = 1 + threadRepliesOf(isRecordMeta(this.post.meta) ? this.post.meta : {}).length;
    await markPublicationFailed(this.post.id, threadFailureMessage(text, failureContext, total), Object.keys(failureContext).length === 0 ? null : failureContext);
  }

  private failureContext(extra: PostContext): PostContext {
    return {
      ...extra,
      failed_at: this.stamp(),
      content_length: Array.from(this.post.content ?? '').length,
      media_count: Array.isArray(this.post.media) ? this.post.media.length : 0,
    };
  }

  private async failAndFinalize(message: string, context: PostContext | null = null): Promise<void> {
    await this.markFailed(message, context);
    await finalizePublication(this.post.id);
  }
}

const isRecordMeta = (value: unknown): value is PostMeta => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Runs the publication of one post. Safe to call twice: a closed post or one waiting for a limit does nothing. */
export async function runPostPublish(postId: string, deps: PublishProcessorDeps = defaultPublishDeps()): Promise<void> {
  const post = await postFor(postId);
  if (!post) return;
  await new PublishRun(post, deps).handle();
}

/** `failed()`: the job died for good. A post already closed or waiting for a limit is left alone. */
export async function failPublishJob(postId: string, error: unknown, now = new Date()): Promise<void> {
  signale.error('[POST-PUBLISH] Publish job failed permanently', postId, error instanceof Error ? error.message : error);
  const post = await postFor(postId);
  if (!post || isClosed(post.publishStatus) || isWaitingForLimitRetry(post, now)) return;
  const message = error instanceof SocialPublishError ? error.userMessage : error instanceof Error ? UNEXPECTED_ERROR_MESSAGE : 'Unknown error';
  const context = {...contextOf(post.errorContext), category: 'job_failed', failed_at: now.toISOString()};
  await markPublicationFailed(post.id, message, context);
  await finalizePublication(post.id);
}

const LOCK_PREFIX = 'social-publish:';
const LOCK_TTL_MS = JOB_TIMEOUT_MS + 60_000;
const RELEASE_LOCK = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;
export const OVERLAP_RELEASE_AFTER_MS = 60_000;

/** `WithoutOverlapping("social-publish:<post>")`: one publish of a post at a time, whatever its attempt. */
export async function acquirePostLock(postId: string): Promise<string | null> {
  const token = randomUUID();
  const ok = await redis.set(`${LOCK_PREFIX}${postId}`, token, 'PX', LOCK_TTL_MS, 'NX');
  return ok === 'OK' ? token : null;
}

export async function releasePostLock(postId: string, token: string): Promise<void> {
  await redis.eval(RELEASE_LOCK, 1, `${LOCK_PREFIX}${postId}`, token);
}

export async function processPostPublishJob(job: Job<PostPublishJobData>, token?: string, deps?: PublishProcessorDeps): Promise<void> {
  const {postId} = job.data;
  const lock = await acquirePostLock(postId);
  if (lock === null) {
    // Another attempt of the same post is running: look again in a minute (`releaseAfter(60)`).
    await job.moveToDelayed(Date.now() + OVERLAP_RELEASE_AFTER_MS, token);
    throw new DelayedError();
  }
  try {
    await runPostPublish(postId, deps);
  } finally {
    await releasePostLock(postId, lock);
  }
}

/** The extra jobs a network's queue runs (the Facebook Reel cover), by job name. */
const networkJobs = (network: SocialNetwork | undefined, deps?: PublishProcessorDeps) =>
  network === undefined ? undefined : (deps?.registry ?? (stageRegistry ??= defaultPublisherRegistry())).get(network)?.jobs;

function createWorker(queueName: string, label: string, deps?: PublishProcessorDeps, network?: SocialNetwork): Worker {
  const connection: RedisOptions = {maxRetriesPerRequest: null, enableReadyCheck: false, ...parseRedisUrl(REDIS_URL)};
  const worker = new Worker(
    queueName,
    async (job, token) => {
      if (job.name === 'publish') return processPostPublishJob(job as Job<PostPublishJobData>, token, deps);
      const own = networkJobs(network, deps)?.[job.name];
      if (own !== undefined) return own(job, token);
      return processPostPublishSchedule(job);
    },
    {connection, concurrency: 5, lockDuration: JOB_TIMEOUT_MS},
  );
  worker.on('failed', (job, err) => {
    signale.error(`[POST-PUBLISH] ${label} job ${job?.id} failed:`, err.name);
    if (job?.name === 'publish' && !(err instanceof DelayedError)) void failPublishJob((job.data as PostPublishJobData).postId, err);
  });
  worker.on('error', err => signale.error(`[POST-PUBLISH] ${label} worker error:`, err.name));
  return worker;
}

/** One worker per network queue (`social-<network>`): the same job for every network, the network only picks the registry row. */
export const createPostPublishWorker = (deps?: PublishProcessorDeps, network: SocialNetwork = 'INSTAGRAM'): Worker => createWorker(postPublishQueueName(network), network, deps, network);

/** The worker of the control queue: the minute sweep, the stuck-post recovery and the upcoming-connection checks. */
export const createPostControlWorker = (): Worker => createWorker(POST_CONTROL_QUEUE, 'control');
