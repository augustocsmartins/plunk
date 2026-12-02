/**
 * The cover of a YouTube video (TryPost `SetYouTubeCover` and `ApplyYouTubeCover`): YouTube takes a thumbnail only once the video is
 * processed. The check waits for that (every minute, thirty times), the apply sends the cover (five tries, 1, 2, 5 and 10 minutes
 * apart). The video is already live: a video YouTube could not process, or a cover it refuses, leaves a warning on the post, never a
 * failure (`youtube_thumbnail_warning`).
 *
 * Both run on the YouTube queue (`social-youtube`) as named jobs. A "release" is the job moved to delayed with the next attempt number,
 * so the tries survive a restart.
 */
import type {SocialAccount} from '@plunk/db';
import {type Job, DelayedError} from 'bullmq';
import signale from 'signale';

import {prisma} from '../database/prisma.js';
import type {MediaFile} from '../services/media/MediaTransforms.js';
import {MediaTransforms} from '../services/media/MediaTransforms.js';
import {COVER_CHECK_EVERY_SECONDS, COVER_CHECK_TRIES, COVER_TRIES, coverDelayAfter, coverOfFirstMedia} from '../services/publishing/FacebookCover.js';
import {YOUTUBE_CREDENTIALS} from '../services/publishing/NetworkCredentials.js';
import {writePublication} from '../services/publishing/PublicationState.js';
import {contextOf, type PostContext} from '../services/publishing/PublishCheckpoint.js';
import {PlatformUnavailableError, TokenExpiredError} from '../services/publishing/PublishErrors.js';
import {sharedPostPublishQueue} from '../services/publishing/PostPublishQueue.js';
import {isAwaitingCover, type ThumbnailWarning, warningFor, withThumbnailWarning} from '../services/publishing/YouTubeCover.js';
import {YouTubePublishError} from '../services/publishing/YouTubeErrors.js';
import {type ProcessingStatus, YouTubePublisher} from '../services/publishing/YouTubePublisher.js';

export const YOUTUBE_COVER_CHECK_JOB = 'youtube-cover-check';
export const YOUTUBE_COVER_APPLY_JOB = 'youtube-cover-apply';
/** A cover job is unique per post for an hour (`$uniqueFor = 3600`). */
const UNIQUE_FOR_SECONDS = 3600;

export interface CoverJobData {
  postId: string;
  /** The try this run is (starts at 1). */
  attempt: number;
}

export interface CoverPost {
  id: string;
  origin: string;
  publishStatus: string;
  platformPostId: string | null;
  media: unknown;
  errorContext: unknown;
  socialAccount: {status: string} | null;
}

/** What the jobs ask of YouTube: the two calls of `YouTubePublisher`. */
export interface YouTubeCoverApi {
  processingStatus(videoId: string): Promise<ProcessingStatus | null>;
  setCover(videoId: string, cover: MediaFile): Promise<void>;
}

export interface CoverJobDeps {
  loadPost(postId: string): Promise<CoverPost | null>;
  writeContext(postId: string, context: PostContext | null): Promise<void>;
  /** The YouTube calls for the post's channel; throws what resolving its credentials throws (`TokenExpiredError`, `PlatformUnavailableError`). */
  api(post: CoverPost): Promise<YouTubeCoverApi>;
  enqueueApply(postId: string): Promise<void>;
}

/** `{release}`: run again after that many seconds; `done`: nothing left to do. */
export type CoverOutcome = {release: number} | 'done';

const contextOfPost = (post: CoverPost): PostContext | null => {
  const context = contextOf(post.errorContext);
  return Object.keys(context).length === 0 ? null : context;
};

class CoverRun {
  constructor(private post: CoverPost, private readonly deps: CoverJobDeps) {}

  private get videoId(): string {
    return this.post.platformPostId!;
  }

  async warn(warning: ThumbnailWarning): Promise<CoverOutcome> {
    const next = withThumbnailWarning(contextOfPost(this.post), warning);
    this.post.errorContext = next;
    await this.deps.writeContext(this.post.id, next);
    return 'done';
  }

  awaited(): boolean {
    return isAwaitingCover(this.post);
  }

  /** `SetYouTubeCover::handle`. */
  async check(attempt: number): Promise<CoverOutcome> {
    if (!this.awaited()) return 'done';
    if (this.post.socialAccount === null || this.post.socialAccount.status !== 'CONNECTED') return this.warn('failed');

    let status: ProcessingStatus | null;
    try {
      status = await (await this.deps.api(this.post)).processingStatus(this.videoId);
    } catch (error) {
      if (error instanceof PlatformUnavailableError) return this.checkAgain(attempt);
      if (error instanceof TokenExpiredError) return this.warn('failed');
      if (error instanceof YouTubePublishError) return this.settleStatus(attempt, error);
      throw error;
    }
    // A video YouTube no longer lists was removed: there is nothing to warn about.
    if (status === null) return 'done';
    if (status === 'processing') return this.checkAgain(attempt);
    if (status !== 'succeeded') return this.warn('failed');
    await this.deps.enqueueApply(this.post.id);
    return 'done';
  }

  /** `ApplyYouTubeCover::handle`. */
  async apply(attempt: number): Promise<CoverOutcome> {
    if (!this.awaited()) return 'done';
    if (this.post.socialAccount === null || this.post.socialAccount.status !== 'CONNECTED') return this.warn('failed');
    const cover = coverOfFirstMedia(this.post.media);
    if (cover === null) return 'done';

    try {
      await (await this.deps.api(this.post)).setCover(this.videoId, cover as MediaFile);
    } catch (error) {
      if (error instanceof PlatformUnavailableError) return this.tryAgain(attempt);
      if (error instanceof TokenExpiredError) return this.warn('failed');
      if (error instanceof YouTubePublishError) return this.settleCover(attempt, error);
      throw error;
    }
    return 'done';
  }

  /** A server error checks again, a video removed meanwhile (404) leaves nothing to warn about; any other refusal stays on the post. */
  private settleStatus(attempt: number, error: YouTubePublishError): Promise<CoverOutcome> | CoverOutcome {
    const status = error.httpStatus ?? 0;
    if (status >= 500) return this.checkAgain(attempt);
    if (status === 404) return 'done';
    return this.warn(warningFor(status));
  }

  /**
   * A server error, or a cover that could not be downloaded, is tried again (the limit's own reset wins when it is later); a video
   * removed meanwhile (404) leaves no warning; a cover that cannot be made a JPEG, or that YouTube refuses, never will be.
   */
  private settleCover(attempt: number, error: YouTubePublishError): Promise<CoverOutcome> | CoverOutcome {
    const status = error.httpStatus;
    if (status === null) return error.category === 'media_format' ? this.warn('invalid_image') : this.tryAgain(attempt);
    if (status >= 500) return this.tryAgain(attempt);
    if (status === 404) return 'done';
    return this.warn(warningFor(status));
  }

  /** A video YouTube was still processing keeps checking; the last check gives up at once instead of waiting for one that never comes. */
  private checkAgain(attempt: number): Promise<CoverOutcome> | CoverOutcome {
    if (attempt >= COVER_CHECK_TRIES) return this.warn('failed');
    return {release: COVER_CHECK_EVERY_SECONDS};
  }

  /** Tries again after the next wait; the last try gives up at once instead of waiting for a try that never comes. */
  private tryAgain(attempt: number): Promise<CoverOutcome> | CoverOutcome {
    if (attempt >= COVER_TRIES) return this.warn('failed');
    return {release: coverDelayAfter(attempt)};
  }
}

async function runWith(postId: string, deps: CoverJobDeps, run: (run: CoverRun) => Promise<CoverOutcome>): Promise<CoverOutcome> {
  const post = await deps.loadPost(postId);
  // `deleteWhenMissingModels`: a post deleted while its cover was waiting lets the job end quietly.
  if (post === null) return 'done';
  return run(new CoverRun(post, deps));
}

export const checkCover = (postId: string, attempt: number, deps: CoverJobDeps): Promise<CoverOutcome> => runWith(postId, deps, run => run.check(attempt));
export const applyCover = (postId: string, attempt: number, deps: CoverJobDeps): Promise<CoverOutcome> => runWith(postId, deps, run => run.apply(attempt));

/** The job died for good (an error nobody expected): the video keeps YouTube's own thumbnail, and says so (`failed()` of both TryPost jobs). */
export async function giveUpCover(postId: string, deps: CoverJobDeps): Promise<void> {
  await runWith(postId, deps, async run => (run.awaited() ? run.warn('failed') : 'done'));
}

// Queue ----------------------------------------------------------------------------------------------------------------------------

export function defaultCoverDeps(): CoverJobDeps {
  return {
    loadPost: postId => prisma.post.findUnique({where: {id: postId}, include: {socialAccount: true}}) as Promise<CoverPost | null>,
    writeContext: (postId, context) => writePublication(postId, {errorContext: context}),
    async api(post) {
      const config = YOUTUBE_CREDENTIALS.config();
      if (config === null) throw new PlatformUnavailableError('YouTube is not configured');
      if (post.socialAccount === null) throw new PlatformUnavailableError('The channel of the post is gone');
      const credentials = await YOUTUBE_CREDENTIALS.resolve(post.socialAccount as unknown as SocialAccount, config);
      return new YouTubePublisher({accessToken: credentials.accessToken, baseUrl: credentials.baseUrl, transforms: new MediaTransforms()});
    },
    enqueueApply: postId => enqueueYouTubeCover(YOUTUBE_COVER_APPLY_JOB, postId),
  };
}

/** Hands a cover job to the YouTube queue: unique per post for an hour, the same job id while it waits to run again. */
export async function enqueueYouTubeCover(name: typeof YOUTUBE_COVER_CHECK_JOB | typeof YOUTUBE_COVER_APPLY_JOB, postId: string, delayMs = 0): Promise<void> {
  await sharedPostPublishQueue('YOUTUBE').add(name, {postId, attempt: 1} satisfies CoverJobData, {
    jobId: `${name}.${postId}`,
    delay: delayMs,
    attempts: 1,
    removeOnComplete: {age: UNIQUE_FOR_SECONDS},
    removeOnFail: {age: UNIQUE_FOR_SECONDS},
  });
}

type Runner = (postId: string, attempt: number, deps: CoverJobDeps) => Promise<CoverOutcome>;

async function processCoverJob(job: Job, token: string | undefined, run: Runner, deps: CoverJobDeps): Promise<void> {
  const {postId, attempt = 1} = job.data as CoverJobData;
  let outcome: CoverOutcome;
  try {
    outcome = await run(postId, attempt, deps);
  } catch (error) {
    signale.error(`[YOUTUBE-COVER] ${job.name} failed for post`, postId, error instanceof Error ? error.name : 'error');
    await giveUpCover(postId, deps).catch(() => undefined);
    throw error;
  }
  if (outcome === 'done') return;
  await job.updateData({postId, attempt: attempt + 1} satisfies CoverJobData);
  await job.moveToDelayed(Date.now() + outcome.release * 1000, token);
  throw new DelayedError();
}

/** The named jobs of the YouTube queue's worker (`NetworkPublisherFactory.jobs`). */
export const youtubeCoverJobs = (deps: () => CoverJobDeps = defaultCoverDeps): Record<string, (job: Job, token?: string) => Promise<void>> => ({
  [YOUTUBE_COVER_CHECK_JOB]: (job, token) => processCoverJob(job, token, checkCover, deps()),
  [YOUTUBE_COVER_APPLY_JOB]: (job, token) => processCoverJob(job, token, applyCover, deps()),
});

/** After a video went out with a cover: the first check runs a minute later. */
export const scheduleCoverCheck = (postId: string): Promise<void> => enqueueYouTubeCover(YOUTUBE_COVER_CHECK_JOB, postId, COVER_CHECK_EVERY_SECONDS * 1000);
