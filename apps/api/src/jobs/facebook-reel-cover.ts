/**
 * The cover of a Facebook Reel (TryPost `SetFacebookReelCover` and `ApplyFacebookReelCover`): a Reel takes a cover only once Facebook has
 * processed it (`/{video-id}/thumbnails`). The check waits for that (every minute, thirty times), the apply sends the cover (five tries,
 * 1, 2, 5 and 10 minutes apart). The Reel is already live: a Reel Facebook could not process, or a channel without the cover's
 * permission, leaves a warning on the post, never a failure.
 *
 * Both run on the Facebook queue (`social-facebook`) as named jobs. A "release" is the job moved to delayed with the next attempt
 * number, so the tries survive a restart.
 */
import type {SocialAccount} from '@plunk/db';
import {type Job, DelayedError} from 'bullmq';
import signale from 'signale';

import {prisma} from '../database/prisma.js';
import type {MediaFile} from '../services/media/MediaTransforms.js';
import {MediaTransforms} from '../services/media/MediaTransforms.js';
import {
  COVER_CHECK_EVERY_SECONDS,
  COVER_CHECK_TRIES,
  COVER_TRIES,
  coverDelayAfter,
  coverDelayUntil,
  coverFailure,
  coverOfFirstMedia,
  coverRetried,
  coverUnavailable,
  isAwaitingCover,
  withCoverGaveUp,
  withCoverLastError,
  withCoverWarning,
  withoutCoverFailure,
  type CoverFailureReason,
  type CoverFailureRecord,
} from '../services/publishing/FacebookCover.js';
import {FacebookPublishError} from '../services/publishing/FacebookErrors.js';
import {FacebookPublisher} from '../services/publishing/FacebookPublisher.js';
import {GraphClient} from '../services/publishing/GraphClient.js';
import {FACEBOOK_CREDENTIALS} from '../services/publishing/NetworkCredentials.js';
import {writePublication} from '../services/publishing/PublicationState.js';
import {contextOf, type PostContext} from '../services/publishing/PublishCheckpoint.js';
import {PlatformUnavailableError, TokenExpiredError} from '../services/publishing/PublishErrors.js';
import {sharedPostPublishQueue} from '../services/publishing/PostPublishQueue.js';
import {ChannelPermissions} from '../services/social/ChannelPermissions.js';

export const FACEBOOK_COVER_CHECK_JOB = 'facebook-reel-cover-check';
export const FACEBOOK_COVER_APPLY_JOB = 'facebook-reel-cover-apply';
/** A cover job is unique per post for an hour (`$uniqueFor = 3600`). */
const UNIQUE_FOR_SECONDS = 3600;

export interface CoverJobData {
  postId: string;
  /** The try this run is (starts at 1). */
  attempt: number;
}

export interface CoverPost {
  id: string;
  publishStatus: string;
  platformPostId: string | null;
  contentType: string | null;
  media: unknown;
  errorContext: unknown;
  socialAccount: {status: string; metaLogin: 'INSTAGRAM' | 'UNIFIED'; scopes: unknown} | null;
}

/** What the jobs ask of Facebook: the two Reel calls of `FacebookPublisher`. */
export interface FacebookCoverApi {
  reelIsProcessing(videoId: string): Promise<boolean>;
  setReelCover(videoId: string, cover: MediaFile): Promise<void>;
}

export interface CoverJobDeps {
  loadPost(postId: string): Promise<CoverPost | null>;
  writeContext(postId: string, context: PostContext | null): Promise<void>;
  /** The Facebook calls for the post's channel; throws what resolving its credentials throws (`TokenExpiredError`, `PlatformUnavailableError`). */
  api(post: CoverPost): Promise<FacebookCoverApi>;
  enqueueApply(postId: string): Promise<void>;
  /** Whether the install asks for the Reel cover scopes; an install that turned it off sets no cover and warns about none. */
  coverEnabled(): boolean;
}

/** `{release}`: run again after that many seconds; `done`: nothing left to do. */
export type CoverOutcome = {release: number} | 'done';

const contextOfPost = (post: CoverPost): PostContext | null => {
  const context = contextOf(post.errorContext);
  return Object.keys(context).length === 0 ? null : context;
};

/** Why the post's channel cannot take the Reel's cover now, if it cannot: it is no longer connected, or it lacks the cover's permission. */
function channelFailure(post: CoverPost): CoverFailureReason | null {
  if (post.socialAccount === null || post.socialAccount.status !== 'CONNECTED') return 'not_connected';
  const subject = {platform: 'FACEBOOK', metaLogin: post.socialAccount.metaLogin, scopes: post.socialAccount.scopes};
  return ChannelPermissions.permits(subject, 'facebook_reel_cover') ? null : 'no_permission';
}

class CoverRun {
  constructor(private post: CoverPost, private readonly deps: CoverJobDeps) {}

  private get videoId(): string {
    return this.post.platformPostId!;
  }

  private async mutate(change: (context: PostContext | null) => PostContext | null): Promise<void> {
    const next = change(contextOfPost(this.post));
    this.post.errorContext = next;
    await this.deps.writeContext(this.post.id, next);
  }

  warn(failure: CoverFailureRecord): Promise<void> {
    return this.mutate(context => withCoverWarning(context, failure));
  }

  lastError(failure: CoverFailureRecord): Promise<void> {
    return this.mutate(context => withCoverLastError(context, failure));
  }

  forgetLastError(): Promise<void> {
    return this.mutate(context => withoutCoverFailure(context));
  }

  gaveUp(reason: CoverFailureReason): Promise<void> {
    return this.mutate(context => withCoverGaveUp(context, reason));
  }

  awaited(): boolean {
    return isAwaitingCover(this.post, this.deps.coverEnabled());
  }

  /** `SetFacebookReelCover::handle`. */
  async check(attempt: number): Promise<CoverOutcome> {
    if (!this.awaited()) return 'done';
    const channel = channelFailure(this.post);
    if (channel !== null) return this.settle(() => this.warn(coverFailure(channel)));

    let processing: boolean;
    try {
      processing = await (await this.deps.api(this.post)).reelIsProcessing(this.videoId);
    } catch (error) {
      if (error instanceof PlatformUnavailableError) {
        await this.lastError(coverUnavailable(error));
        return this.checkAgain(attempt);
      }
      if (error instanceof TokenExpiredError) return this.settle(() => this.warn(coverFailure('token_expired')));
      if (error instanceof FacebookPublishError) return this.settle(() => this.warn(coverFailure(error.category === 'media_format' ? 'processing_failed' : 'refused', error)));
      throw error;
    }
    if (processing) return this.checkAgain(attempt);
    await this.forgetLastError();
    await this.deps.enqueueApply(this.post.id);
    return 'done';
  }

  /** `ApplyFacebookReelCover::handle`. */
  async apply(attempt: number): Promise<CoverOutcome> {
    if (!this.awaited()) return 'done';
    const channel = channelFailure(this.post);
    if (channel !== null) return this.settle(() => this.warn(coverFailure(channel)));
    const cover = coverOfFirstMedia(this.post.media);
    if (cover === null) return 'done';

    try {
      await (await this.deps.api(this.post)).setReelCover(this.videoId, cover as MediaFile);
    } catch (error) {
      if (error instanceof PlatformUnavailableError) return this.tryAgain(attempt, coverUnavailable(error), error.retryDelaySeconds);
      if (error instanceof TokenExpiredError) return this.settle(() => this.warn(coverFailure('token_expired')));
      if (error instanceof FacebookPublishError) return this.settleRefusal(attempt, error);
      throw error;
    }
    await this.forgetLastError();
    return 'done';
  }

  /**
   * A rate limit waits for its reset, and a server error or a cover that could not be downloaded is tried again; a cover that cannot be
   * made a JPEG, or that Facebook refuses, never will be. A Reel Graph cannot load (code 100, subcode 33) gets the warning too: Graph
   * answers the same for a lost permission as for a deleted video.
   */
  private async settleRefusal(attempt: number, error: FacebookPublishError): Promise<CoverOutcome> {
    if (error.isLimit()) return this.tryAgain(attempt, coverRetried(error), coverDelayUntil(error.retryAt));
    if (error.category === 'server_error') return this.tryAgain(attempt, coverRetried(error));
    if (error.category === 'media_format') return this.settle(() => this.warn(coverFailure('invalid_image', error)));
    return this.settle(() => this.warn(coverFailure('refused', error)));
  }

  /** A reel Facebook was still processing keeps checking; the last check gives up at once instead of waiting for one that never comes. */
  private async checkAgain(attempt: number): Promise<CoverOutcome> {
    if (attempt >= COVER_CHECK_TRIES) return this.settle(() => this.gaveUp('still_processing'));
    return {release: COVER_CHECK_EVERY_SECONDS};
  }

  /** Keeps what failed, so the warning left when the tries run out says it, and tries again after the next wait. */
  private async tryAgain(attempt: number, failure: CoverFailureRecord, networkDelaySeconds: number | null = null): Promise<CoverOutcome> {
    await this.lastError(failure);
    if (attempt >= COVER_TRIES) return this.settle(() => this.gaveUp('gave_up'));
    return {release: coverDelayAfter(attempt, networkDelaySeconds)};
  }

  private async settle(write: () => Promise<void>): Promise<CoverOutcome> {
    await write();
    return 'done';
  }
}

async function runWith(postId: string, deps: CoverJobDeps, run: (run: CoverRun) => Promise<CoverOutcome>): Promise<CoverOutcome> {
  const post = await deps.loadPost(postId);
  // `deleteWhenMissingModels`: a post deleted while its cover was waiting lets the job end quietly.
  if (post === null) return 'done';
  return run(new CoverRun(post, deps));
}

export const checkReelCover = (postId: string, attempt: number, deps: CoverJobDeps): Promise<CoverOutcome> => runWith(postId, deps, run => run.check(attempt));
export const applyReelCover = (postId: string, attempt: number, deps: CoverJobDeps): Promise<CoverOutcome> => runWith(postId, deps, run => run.apply(attempt));

/** The job died for good (an error nobody expected): the Reel keeps Facebook's own cover, and says why (`failed()` of both TryPost jobs). */
export async function giveUpReelCover(postId: string, reason: 'still_processing' | 'gave_up', deps: CoverJobDeps): Promise<void> {
  await runWith(postId, deps, async run => {
    if (run.awaited()) await run.gaveUp(reason);
    return 'done';
  });
}

// Queue ----------------------------------------------------------------------------------------------------------------------------

export function defaultCoverDeps(): CoverJobDeps {
  return {
    loadPost: postId => prisma.post.findUnique({where: {id: postId}, include: {socialAccount: true}}) as Promise<CoverPost | null>,
    writeContext: (postId, context) => writePublication(postId, {errorContext: context}),
    async api(post) {
      const config = FACEBOOK_CREDENTIALS.config();
      if (config === null) throw new PlatformUnavailableError('Facebook is not configured');
      if (post.socialAccount === null) throw new PlatformUnavailableError('The channel of the post is gone');
      const credentials = await FACEBOOK_CREDENTIALS.resolve(post.socialAccount as unknown as SocialAccount, config);
      return new FacebookPublisher({client: new GraphClient(credentials.accessToken), baseUrl: credentials.baseUrl, transforms: new MediaTransforms()});
    },
    enqueueApply: postId => enqueueFacebookReelCover(FACEBOOK_COVER_APPLY_JOB, postId),
    coverEnabled: () => ChannelPermissions.enabled('facebook', 'facebook_reel_cover'),
  };
}

/** Hands a cover job to the Facebook queue: unique per post for an hour, the same job id while it waits to run again. */
export async function enqueueFacebookReelCover(name: typeof FACEBOOK_COVER_CHECK_JOB | typeof FACEBOOK_COVER_APPLY_JOB, postId: string, delayMs = 0): Promise<void> {
  await sharedPostPublishQueue('FACEBOOK').add(name, {postId, attempt: 1} satisfies CoverJobData, {
    jobId: `${name}.${postId}`,
    delay: delayMs,
    attempts: 1,
    removeOnComplete: {age: UNIQUE_FOR_SECONDS},
    removeOnFail: {age: UNIQUE_FOR_SECONDS},
  });
}

type Runner = (postId: string, attempt: number, deps: CoverJobDeps) => Promise<CoverOutcome>;

async function processCoverJob(job: Job, token: string | undefined, run: Runner, exhausted: 'still_processing' | 'gave_up', deps: CoverJobDeps): Promise<void> {
  const {postId, attempt = 1} = job.data as CoverJobData;
  let outcome: CoverOutcome;
  try {
    outcome = await run(postId, attempt, deps);
  } catch (error) {
    signale.error(`[FACEBOOK-COVER] ${job.name} failed for post`, postId, error instanceof Error ? error.name : 'error');
    await giveUpReelCover(postId, exhausted, deps).catch(() => undefined);
    throw error;
  }
  if (outcome === 'done') return;
  await job.updateData({postId, attempt: attempt + 1} satisfies CoverJobData);
  await job.moveToDelayed(Date.now() + outcome.release * 1000, token);
  throw new DelayedError();
}

/** The named jobs of the Facebook queue's worker (`NetworkPublisherFactory.jobs`). */
export const facebookCoverJobs = (deps: () => CoverJobDeps = defaultCoverDeps): Record<string, (job: Job, token?: string) => Promise<void>> => ({
  [FACEBOOK_COVER_CHECK_JOB]: (job, token) => processCoverJob(job, token, checkReelCover, 'still_processing', deps()),
  [FACEBOOK_COVER_APPLY_JOB]: (job, token) => processCoverJob(job, token, applyReelCover, 'gave_up', deps()),
});

/** After a Reel went out with a cover: the first check runs a minute later. */
export const scheduleReelCoverCheck = (postId: string): Promise<void> => enqueueFacebookReelCover(FACEBOOK_COVER_CHECK_JOB, postId, COVER_CHECK_EVERY_SECONDS * 1000);
