/**
 * Instagram publish failures, ported from TryPost `InstagramPublishException` and `Meta/GraphError`: a documented
 * subcode wins over the transient codes Instagram sends under code 1 and 4, code 190 is an expired token, the rest of
 * the rate-limit codes wait for the limit to lift.
 */
import {networkLimitReset} from './NetworkLimitReset.js';
import type {GraphResponse} from './GraphResponse.js';
import {type ErrorCategory, InstagramPublishError, TokenExpiredError} from './PublishErrors.js';

const TRANSIENT_CODES = [1, 2, 4, 17, 32, 80001, 80002];
export const RATE_LIMIT_CODES = [4, 17, 32, 341, 613, 80001, 80002];
export const ACCOUNT_RATE_LIMIT_CODES = [17, 80001, 80002];
export const MEDIA_NOT_READY_SUBCODE = 2207027;
const UNKNOWN_ERROR_MESSAGE = 'An unknown Instagram error occurred.';
const USER_REJECTION_SUBCODES = [2207026, 2207004, 2207009, 2207057, 2207010, 2207028, 2207051, 2207040, 2207042, 2207050];

export const PROCESSING_FAILED_MESSAGE = 'Instagram could not process this media. Try another file.';
export const COMMENT_UNCONFIRMED_MESSAGE = "Instagram didn't confirm the comment. Check the post on Instagram before trying again.";

type Documented = [message: string, category: ErrorCategory];

const SUBCODES: Record<number, Documented> = {
  2207026: ['Unsupported video format. Please upload MP4 or MOV.', 'media_format'],
  2207005: ['Unsupported image format.', 'media_format'],
  2207004: ['Image is too large (max 8MB).', 'media_format'],
  2207009: ['Aspect ratio not supported (must be between 4:5 and 1.91:1).', 'media_format'],
  2207057: ['Thumbnail offset is outside the video duration.', 'media_format'],
  2207023: ['Unknown media type.', 'media_format'],
  2207003: ['Media download timed out. Please try again.', 'server_error'],
  2207020: ['Media has expired. Please upload again.', 'server_error'],
  2207032: ['Failed to create media. Please try again.', 'server_error'],
  2207053: ['Unknown upload error. Please try again.', 'server_error'],
  2207052: ['Could not fetch media from URL. Please try again.', 'server_error'],
  2207006: ['Media not found. Please upload again.', 'server_error'],
  2207008: ['Media container expired. Please try again in a few minutes.', 'server_error'],
  [MEDIA_NOT_READY_SUBCODE]: ['Media is not ready for publishing. Please wait and try again.', 'server_error'],
  2207001: ['Instagram server error. Please try again.', 'server_error'],
  2207010: ['Caption is too long (max 2,200 characters, 30 hashtags, 20 @mentions).', 'content_policy'],
  2207028: ['Carousel needs between 2 and 10 photos/videos.', 'content_policy'],
  2207051: ['Instagram restricted this action to protect the community.', 'content_policy'],
  2207035: ['Product tag positions are not supported for videos.', 'content_policy'],
  2207036: ['Product tag positions are required for photos.', 'content_policy'],
  2207037: ['Invalid product tag. The product may be deleted or not permitted.', 'content_policy'],
  2207040: ['Too many tags (max 20).', 'content_policy'],
  2207042: ['Daily publishing limit reached. Please try again tomorrow.', 'rate_limit'],
  2207050: ['Instagram account is restricted or inactive. Please check the Instagram app.', 'permission'],
};

const numeric = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value)) ? Number(value) : null;
};

const forSubcode = (subcode: number | null): Documented | null => (subcode === null ? null : (SUBCODES[subcode] ?? null));

export function isTransientBody(body: unknown): boolean {
  if (body === null || typeof body !== 'object') return true;
  const code = ((body as Record<string, unknown>).error as Record<string, unknown> | undefined)?.code;
  return typeof code === 'number' && TRANSIENT_CODES.includes(code);
}

/** `GraphError::isTransientFailure`: a 5xx, a 429 or a body that is not JSON or carries a transient code. */
export function isTransientFailure(response: GraphResponse): boolean {
  return response.serverError || response.status === 429 || isTransientBody(response.json());
}

export function isMediaNotReady(response: GraphResponse): boolean {
  return numeric(response.get('error.error_subcode')) === MEDIA_NOT_READY_SUBCODE;
}

/** A subcode Instagram documents as a real refusal (any documented subcode that is not a server error). */
export function isDocumentedRejection(response: GraphResponse): boolean {
  const documented = forSubcode(numeric(response.get('error.error_subcode')));
  return documented !== null && documented[1] !== 'server_error';
}

export function isRateLimit(response: GraphResponse): boolean {
  const code = response.get('error.code');
  return response.tooManyRequests || (typeof code === 'number' && RATE_LIMIT_CODES.includes(code));
}

/** The error an unsuccessful Graph answer stands for. Code 190 is an expired token (a different class). */
export function instagramErrorFor(response: GraphResponse): InstagramPublishError | TokenExpiredError {
  const errorCode = response.get('error.code');
  if (errorCode === 190) {
    const message = response.get('error.message');
    return new TokenExpiredError(typeof message === 'string' ? message : UNKNOWN_ERROR_MESSAGE, '190');
  }

  const subcode = response.get('error.error_subcode');
  const numericSubcode = numeric(subcode);
  const documented = forSubcode(numericSubcode);
  let message: string;
  let category: ErrorCategory;
  let causedByUser: boolean;
  if (documented !== null) {
    [message, category] = documented;
    causedByUser = numericSubcode !== null && USER_REJECTION_SUBCODES.includes(numericSubcode);
  } else if (isRateLimit(response)) {
    message = 'Too many API calls. Please try again later.';
    category = 'rate_limit';
    causedByUser = typeof errorCode === 'number' && ACCOUNT_RATE_LIMIT_CODES.includes(errorCode);
  } else {
    const userMessage = response.get('error.error_user_msg');
    const errorMessage = response.get('error.message');
    message = typeof userMessage === 'string' ? userMessage : typeof errorMessage === 'string' ? errorMessage : UNKNOWN_ERROR_MESSAGE;
    category = 'unknown';
    causedByUser = false;
  }

  const filledSubcode = subcode !== undefined && subcode !== null && subcode !== '' && subcode !== 0;
  const platformErrorCode = filledSubcode ? String(subcode) : category === 'rate_limit' && errorCode !== undefined && errorCode !== null ? String(errorCode) : null;
  const error = new InstagramPublishError({userMessage: message, category, platformErrorCode, rawResponse: response.body}).asNetworkRejectionIf(causedByUser);
  if (error.isLimit()) error.retryAt = networkLimitReset(response);
  return error;
}

/** The container `status` field of an `ERROR` answer is a subcode only when it is a bare number. */
export function containerStatusError(status: unknown, rawResponse: string | null): InstagramPublishError {
  const subcode = typeof status === 'number' && Number.isInteger(status) ? status : typeof status === 'string' && /^\d+$/.test(status.trim()) ? Number(status.trim()) : null;
  const [message, category] = forSubcode(subcode) ?? [PROCESSING_FAILED_MESSAGE, 'unknown' as ErrorCategory];
  return new InstagramPublishError({userMessage: message, category, platformErrorCode: subcode === null ? null : String(subcode), rawResponse}).asNetworkRejectionIf(
    subcode !== null && USER_REJECTION_SUBCODES.includes(subcode),
  );
}
