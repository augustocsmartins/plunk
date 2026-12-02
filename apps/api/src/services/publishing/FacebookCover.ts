/**
 * The cover image of a Facebook video (TryPost `FacebookCover`, `CoverFailure`, `CoverRetry`): a Reel takes it once it is up
 * (`jobs/facebook-reel-cover.ts` waits for that, then sends it), a feed video with its upload. A cover Facebook did not take leaves a
 * warning in `Post.errorContext`; the post stays published.
 */
import {ChannelPermissions} from '../social/ChannelPermissions.js';
import type {PostContext} from './PublishCheckpoint.js';
import type {FacebookPublishError} from './FacebookErrors.js';
import type {PlatformUnavailableError} from './PublishErrors.js';

export const FACEBOOK_COVER_WARNING = 'facebook_cover_warning';
export const FACEBOOK_COVER_FAILURE = 'facebook_cover_failure';

export type CoverFailureReason =
  | 'not_connected'
  | 'no_permission'
  | 'token_expired'
  | 'processing_failed'
  | 'still_processing'
  | 'refused'
  | 'not_downloaded'
  | 'invalid_image'
  | 'gave_up';

export type CoverFailureRecord = Record<string, string | number>;

/** A try that failed for a reason a later one may fix is tried again after 1, 2, 5 and 10 minutes; a reset time the network sent wins, up to an hour. */
export const COVER_BACKOFF_SECONDS = [60, 120, 300, 600] as const;
export const COVER_TRIES = COVER_BACKOFF_SECONDS.length + 1;
export const COVER_MAX_DELAY_SECONDS = 3600;
/** Facebook usually has the Reel processed within a minute; until then the check runs again every minute, for thirty minutes. */
export const COVER_CHECK_EVERY_SECONDS = 60;
export const COVER_CHECK_TRIES = 30;

/** The wait after the given try (counted from 1), or until the network's own reset when it is later (`CoverRetry::delayAfter`). */
export function coverDelayAfter(attempt: number, networkDelaySeconds: number | null = null): number {
  const backoff = COVER_BACKOFF_SECONDS[Math.min(Math.max(attempt, 1), COVER_BACKOFF_SECONDS.length) - 1]!;
  if (networkDelaySeconds === null || networkDelaySeconds === 0) return backoff;
  return Math.min(Math.max(networkDelaySeconds, backoff), COVER_MAX_DELAY_SECONDS);
}

/** The seconds until a reset time the network sent, if it sent one (`CoverRetry::delayUntil`). */
export const coverDelayUntil = (resetAt: Date | null, now = Date.now()): number | null => (resetAt === null ? null : Math.ceil((resetAt.getTime() - now) / 1000));

/** The reason a cover image file could not be sent: it did not convert (media format) or it did not download. */
export const coverFileReason = (error: Pick<FacebookPublishError, 'category'>): CoverFailureReason => (error.category === 'media_format' ? 'invalid_image' : 'not_downloaded');

/** Why the cover did not go on, with Facebook's answer when it gave one (`FacebookCover::failure`). */
export function coverFailure(reason: CoverFailureReason, error?: FacebookPublishError | null): CoverFailureRecord {
  if (error === undefined || error === null) return {reason};
  const context = error.context();
  return {
    reason,
    category: error.category,
    ...(error.platformErrorCode === null ? {} : {platform_error_code: error.platformErrorCode}),
    ...(typeof context.raw_response === 'string' ? {raw_response: context.raw_response} : {}),
  };
}

/** A refusal a later try may fix (a rate limit, a server error, a cover that did not download), kept without a warning (`FacebookCover::retried`). */
export function coverRetried(error: FacebookPublishError): CoverFailureRecord {
  const {reason: _reason, ...rest} = coverFailure('gave_up', error);
  return rest;
}

/** A failure a later try may fix: Facebook down or limiting, or unreachable (`FacebookCover::unavailable`). */
export const coverUnavailable = (error: PlatformUnavailableError): CoverFailureRecord => ({
  ...(error.httpStatus === null ? {} : {http_status: error.httpStatus}),
  detail: error.message,
});

/** Whether Facebook kept its own cover instead of the image picked for the video. */
export const hasCoverWarning = (context: PostContext | null | undefined): boolean => context?.[FACEBOOK_COVER_WARNING] === true;

export const withCoverWarning = (context: PostContext | null, failure: CoverFailureRecord): PostContext => ({...(context ?? {}), [FACEBOOK_COVER_WARNING]: true, [FACEBOOK_COVER_FAILURE]: failure});
export const withCoverLastError = (context: PostContext | null, failure: CoverFailureRecord): PostContext => ({...(context ?? {}), [FACEBOOK_COVER_FAILURE]: failure});

/** The warning for tries or checks that ran out, with what kept failing as the last one recorded it (`recordGaveUp`). */
export function withCoverGaveUp(context: PostContext | null, reason: CoverFailureReason): PostContext {
  const last = context?.[FACEBOOK_COVER_FAILURE];
  return withCoverWarning(context, {...(last !== null && typeof last === 'object' && !Array.isArray(last) ? (last as CoverFailureRecord) : {}), reason});
}

/** A cover that went on after a failed try keeps no failure; null when nothing was left (`forgetLastError`). */
export function withoutCoverFailure(context: PostContext | null): PostContext | null {
  if (context === null || context[FACEBOOK_COVER_FAILURE] === undefined) return context;
  const {[FACEBOOK_COVER_FAILURE]: _failure, ...rest} = context;
  return Object.keys(rest).length === 0 ? null : rest;
}

type CoverMedia = {meta?: unknown};

/** The cover image saved on the Reel's video (`media.0.meta.cover`), or null. */
export function coverOfFirstMedia(media: unknown): Record<string, unknown> | null {
  const first = Array.isArray(media) ? (media[0] as CoverMedia | undefined) : undefined;
  const meta = first !== undefined && first !== null && typeof first.meta === 'object' && first.meta !== null ? (first.meta as Record<string, unknown>) : null;
  const cover = meta?.cover;
  return cover !== null && typeof cover === 'object' && !Array.isArray(cover) && (typeof (cover as Record<string, unknown>).url === 'string' || typeof (cover as Record<string, unknown>).path === 'string') ? (cover as Record<string, unknown>) : null;
}

export interface CoverAwaitingPost {
  publishStatus: string;
  platformPostId: string | null;
  contentType: string | null;
  media: unknown;
}

/**
 * A Facebook Reel Plunk published with a cover image, waiting for its cover. An install that turned the Reel cover off (its scopes left
 * out) sets none and warns about none, even for a cover saved before.
 */
export const isAwaitingCover = (post: CoverAwaitingPost, enabled = ChannelPermissions.enabled('facebook', 'facebook_reel_cover')): boolean =>
  post.publishStatus === 'published' && post.platformPostId !== null && post.platformPostId !== '' && post.contentType === 'facebook_reel' && coverOfFirstMedia(post.media) !== null && enabled;
