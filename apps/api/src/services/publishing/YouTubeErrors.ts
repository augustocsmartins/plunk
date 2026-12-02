/**
 * YouTube publish failures, ported from TryPost `YouTubePublishException` (`fromGoogleException` for the resumable upload,
 * `fromApiResponse` for every other call). A Google error is told by the `reason` of its first entry; 401 and the auth reasons are an
 * expired token, a 5xx the resumable upload guide lists as retryable is an upload the user must check on the channel.
 */
import type {GraphResponse} from './GraphResponse.js';
import {networkLimitReset} from './NetworkLimitReset.js';
import {type ErrorCategory, NetworkPublishError, type SocialPublishErrorInit, TokenExpiredError} from './PublishErrors.js';

export const UPLOAD_UNCONFIRMED_MESSAGE = 'YouTube failed while finishing the upload. Check your channel before trying again: the video may already be there.';
export const UNRECOGNIZED_MESSAGE = 'YouTube returned an error we could not identify. Please try again.';

/** The statuses the resumable upload guide says to retry; a 501 or any other 5xx is permanent, so retrying it only uploads the video again. */
const RETRYABLE_SERVER_STATUSES = [500, 502, 503, 504];
const SERVER_ERROR_REASONS = ['backendError', 'internalError'];
const TOKEN_REASONS = ['authError', 'unauthorized'];

/** Reasons YouTube documents as caused by the user's title, description or channel limits; the rest stay reported. */
const USER_REJECTION_REASONS = ['invalidTitle', 'invalidDescription', 'uploadLimitExceeded', 'uploadRateLimitExceeded'];

/** A refusal of YouTube's API. */
export class YouTubePublishError extends NetworkPublishError {
  /** The HTTP status Google answered with (0 or null when there was none); the cover jobs tell a server error from a refusal by it. */
  readonly httpStatus: number | null;

  constructor(init: SocialPublishErrorInit & {httpStatus?: number | null}) {
    super(init, 'youtube');
    this.httpStatus = init.httpStatus ?? null;
  }
}

type Documented = [message: string, category: ErrorCategory];

const BY_REASON: Record<string, Documented> = {
  invalidTitle: ['Video title is invalid or empty.', 'content_policy'],
  invalidDescription: ['Video description is invalid.', 'content_policy'],
  invalidTags: ['Video tags are invalid.', 'content_policy'],
  invalidCategoryId: ['Video category is invalid.', 'content_policy'],
  invalidVideoMetadata: ['Video metadata is invalid. Title and category are required.', 'content_policy'],
  invalidPublishAt: ['Scheduled publishing time is invalid.', 'content_policy'],
  invalidRecordingDetails: ['Recording details are invalid.', 'content_policy'],
  invalidVideoGameRating: ['Video game rating is invalid.', 'content_policy'],
  invalidFilename: ['Video filename is invalid.', 'media_format'],
  mediaBodyRequired: ['Video file is missing from the request.', 'media_format'],
  failedPrecondition: ['Thumbnail too large or account not verified.', 'media_format'],
  uploadLimitExceeded: ['Daily upload limit reached. Try again tomorrow.', 'rate_limit'],
  quotaExceeded: ['YouTube API quota exceeded. Try again later.', 'rate_limit'],
  rateLimitExceeded: ['YouTube rate limit exceeded. Try again later.', 'rate_limit'],
  userRateLimitExceeded: ['YouTube rate limit exceeded. Try again later.', 'rate_limit'],
  uploadRateLimitExceeded: ['YouTube rate limit exceeded. Try again later.', 'rate_limit'],
  forbidden: ["You don't have permission to upload to this channel.", 'permission'],
  forbiddenLicenseSetting: ['Invalid video license setting.', 'permission'],
  forbiddenPrivacySetting: ['Invalid video privacy setting.', 'permission'],
};

const filled = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** `data_get($body, 'error.errors.0.reason')`, and the message of that entry and of the error itself. */
function googleError(response: GraphResponse): {reason: string | null; entryMessage: string | null; message: string | null} {
  const errors = response.get('error.errors');
  const first = Array.isArray(errors) && errors[0] !== null && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>) : null;
  return {reason: filled(first?.reason), entryMessage: filled(first?.message), message: filled(response.get('error.message'))};
}

/** `YouTubePublishException::isServerError`: a status the upload guide lists as retryable, or a reason Google gives for its own failure. */
export function isServerFailure(response: Pick<GraphResponse, 'status' | 'get'>): boolean {
  const errors = response.get('error.errors');
  const first = Array.isArray(errors) && errors[0] !== null && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>) : null;
  return RETRYABLE_SERVER_STATUSES.includes(response.status) || SERVER_ERROR_REASONS.includes(String(first?.reason ?? ''));
}

function mapped(response: GraphResponse, reason: string | null, providerMessage: string | null): YouTubePublishError {
  const [message, category] = (reason === null ? undefined : BY_REASON[reason]) ?? [providerMessage ?? UNRECOGNIZED_MESSAGE, 'unknown' as ErrorCategory];
  return new YouTubePublishError({userMessage: message, category, platformErrorCode: reason, rawResponse: response.body, httpStatus: response.status}).asNetworkRejectionIf(reason !== null && USER_REJECTION_REASONS.includes(reason));
}

/** The error a failed resumable upload call stands for (`fromGoogleException`). */
export function youtubeUploadErrorFor(response: GraphResponse): YouTubePublishError | TokenExpiredError {
  const {reason, entryMessage, message} = googleError(response);
  if (response.status === 401 || (reason !== null && TOKEN_REASONS.includes(reason))) return new TokenExpiredError(entryMessage ?? message ?? response.body, reason);
  if (isServerFailure(response)) {
    return new YouTubePublishError({userMessage: UPLOAD_UNCONFIRMED_MESSAGE, category: 'server_error', platformErrorCode: reason ?? String(response.status), rawResponse: response.body, httpStatus: response.status});
  }
  return mapped(response, reason, entryMessage);
}

/** The error any other failed YouTube call stands for (`fromApiResponse`): the provider's own message is never shown for a 5xx. */
export function youtubeErrorFor(response: GraphResponse): YouTubePublishError | TokenExpiredError {
  const {reason, message} = googleError(response);
  if (response.status === 401) return new TokenExpiredError(message ?? 'An unknown YouTube error occurred.', reason);
  const error = mapped(response, reason, response.serverError ? null : message);
  if (error.isLimit()) error.retryAt = networkLimitReset(response);
  return error;
}
