/**
 * The contract every network's publisher implements (stage 5, task A2). The publish job (`jobs/post-publish-processor.ts`) knows
 * nothing about a network: it asks the {@link PublisherRegistry} for the network's factory, resolves the credentials the factory
 * describes, builds the publisher and calls `publish(post, ctx)`. A network block (Facebook, Threads, TikTok, YouTube, Pinterest,
 * Telegram) only fills in its own factory and publisher file.
 *
 * What a publisher may throw (all from `PublishErrors.ts`, the job maps each one):
 * - `TokenExpiredError`: the credential was refused; the job verifies/refreshes once, then retries, else expires the channel.
 * - `PlatformUnavailableError`: the network could not take the call now; retried later. It may carry a checkpoint to resume from
 *   (`context`), its own policy (`maxRetries`, `retryDelaySeconds`) and the failure to end with once the retries are spent.
 * - `NetworkPublishError` subclass (a `SocialPublishError`): a refusal with the vetted message, its category and the code. A
 *   `rate_limit` category waits (1 h, 2 h, 4 h, or the reset the network gave, at most 24 h) before failing.
 * - `MissingPermissionError`, `ContentLimitError`: refusals the job reports without calling the network again.
 * - anything else is an unexpected error: reported, and shown to the user as a generic message.
 *
 * The hardening contract (decision D5, a deliberate step beyond TryPost): a retry must never publish twice. A publisher stores
 * what the network answered BEFORE it waits or makes a second call, through `ctx.once` (or `ctx.remember` for a checkpoint of
 * its own); on a retry `once` returns the stored answer instead of calling again.
 */
import type {Post, SocialAccount} from '@plunk/db';
import type {Job} from 'bullmq';
import type {SocialNetwork} from '@plunk/shared';

import type {PostContext} from './PublishCheckpoint.js';

/** The post as a publisher reads it: its own copy of the content, settings and media plus the channel it goes to. */
export interface PublishablePost {
  id: string;
  content: string | null;
  contentType: string | null;
  meta: unknown;
  media: unknown;
  /** The checkpoints of the previous attempts; `ctx.remember`/`ctx.once` keep it current within a run. */
  errorContext: PostContext | null;
  account: {
    id?: string;
    platformUserId: string;
    /** Instagram's lower-case-free platform as stored (`INSTAGRAM`, `THREADS`, ...). */
    platform: string;
    username?: string | null;
    metaLogin: 'INSTAGRAM' | 'UNIFIED';
    scopes: unknown;
    meta?: unknown;
  };
}

export const COMMENT_SKIPPED = 'instagram_comment_skipped';
export const MEDIA_WARNINGS_RESULT = 'media_warnings';

/** What a publisher returns once the network has the post (TryPost `publish()` result). */
export interface PublishResult {
  /** The network's id for the post (stored as `platformPostId`). */
  id: string;
  /** Its public address when the network gives one. */
  url: string | null;
  container_id_only?: true;
  thread_reply_ids?: string[];
  [COMMENT_SKIPPED]?: true;
  [MEDIA_WARNINGS_RESULT]?: string[];
  /** Facebook: the feed video went out with the cover Facebook picked, and why (stored next to the publication, the post stays published). */
  facebook_cover_warning?: true;
  facebook_cover_failure?: Record<string, string>;
}

export type JsonValue = string | number | boolean | null | JsonValue[] | {[key: string]: JsonValue};

/** What the job hands a publisher so it can checkpoint (D5). */
export interface PublishContext {
  /** The stored answer of a step that already ran, or undefined. */
  done<T extends JsonValue = JsonValue>(step: string): T | undefined;
  /**
   * Runs `run` at most once for this post: the answer is stored in `errorContext.publish_steps` before it is returned, so a wait, a
   * second call, a crash or a retry that comes after it resumes from the stored answer and never repeats the call. `run` must return
   * what is needed to continue (the network's id, a URL), not the whole response.
   */
  once<T extends JsonValue>(step: string, run: () => Promise<T>): Promise<T>;
  /** Stores checkpoint keys of the network's own (TikTok `tiktok_publish_id`, the thread progress) right now. */
  remember(patch: PostContext): Promise<void>;
}

export interface NetworkPublisher {
  publish(post: PublishablePost, ctx?: PublishContext): Promise<PublishResult>;
}

/** The token and base URL a publisher calls the network with. `extra` carries what a network needs besides (an upload host, a bot id). */
export interface PublishCredentials {
  accessToken: string;
  baseUrl: string;
  extra?: Record<string, string>;
}

export type PublishPostRow = Post & {socialAccount: SocialAccount | null; medias: Array<{path: string}>};

/**
 * What the registry knows about one network. The job reads only this: how to tell the network is configured, its credentials, how
 * to verify them again, how to build its publisher, and the two checkpoint lists that change how the job treats a retry.
 */
export interface NetworkPublisherFactory<Config = unknown> {
  network: SocialNetwork;
  /** The label in messages ("Instagram"). */
  label: string;
  /** False for a skeleton: the job fails the post with "Publishing to this network is not available yet." */
  implemented: boolean;
  /** The install's configuration for the network, or null when it is not configured (the worker for it does not start). */
  config(): Config | null;
  resolveCredentials(account: SocialAccount, config: Config): Promise<PublishCredentials>;
  verifyCredentials(account: SocialAccount, config: Config): Promise<void>;
  createPublisher(credentials: PublishCredentials, post: PublishPostRow, ctx: PublishContext): NetworkPublisher;
  /** Checkpoints that say the network already accepted the post, so the job does not recheck media on a resume (Instagram workflow, TikTok publish id). */
  resumeCheckpoints: readonly string[];
  /** Checkpoints a wait for a network limit drops besides the common ones (see `withoutLimitWaitCheckpoints`). */
  discardOnLimitWait: readonly string[];
  /**
   * Work that follows a publication that went out (a cover set once the video is processed, a warning kept next to the result). It
   * never fails the publication: the job logs what it throws.
   */
  afterPublish?(post: PublishPostRow, result: PublishResult): Promise<void>;
  /** Jobs the network's queue runs besides the publish job (by job name); the worker of the network's queue dispatches to them. */
  jobs?: Readonly<Record<string, (job: Job, token?: string) => Promise<void>>>;
}
