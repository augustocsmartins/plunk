/**
 * Facebook publish failures, ported from TryPost `FacebookPublishException::fromApiResponse`: a Graph error is mapped by its code
 * (documented codes first), 190 and the session subcodes are an expired Page token, and a rupload (resumable upload host) failure,
 * which has a `debug_info` and no `error`, is mapped by its documented type.
 */
import {ACCOUNT_RATE_LIMIT_CODES} from './InstagramErrors.js';
import {networkLimitReset} from './NetworkLimitReset.js';
import type {GraphResponse} from './GraphResponse.js';
import {type ErrorCategory, NetworkPublishError, type SocialPublishErrorInit, TokenExpiredError} from './PublishErrors.js';

export const FILE_URL_PROCESSING_ERROR = 'FileUrlProcessingError';
const UNKNOWN_ERROR_MESSAGE = 'An unknown Facebook error occurred.';

export const MEDIA_UNAVAILABLE_MESSAGE = 'We could not fetch the media to send to Facebook. Please try again.';
export const UPLOAD_PROCESSING_FAILED_MESSAGE = 'Facebook could not process this video. Make sure it meets the Reels requirements and try again.';
export const UPLOAD_INCOMPLETE_MESSAGE = 'Facebook did not receive the whole video. Please try again.';
export const UNRECOGNIZED_MESSAGE = 'Facebook returned an error we could not identify. Please try again.';

/** Codes that reject the Page feed `link` and leave the caption untouched: 1609005 (could not scrape the URL) and 1500 (invalid URL). */
const LINK_REJECTION_CODES = ['1609005', '1500'];
/** The subcode under a code 200 "Permissions error" that means the `link` pointed at facebook.com. */
const FACEBOOK_URL_SUBCODE = '1609008';
/** Graph's "Invalid parameter". */
const INVALID_PARAMETER_CODE = '100';
const TOKEN_SUBCODES = [458, 459, 460, 463, 464, 467];

/**
 * The codes the Video API reference documents as the Page's own file (size, length, format), the duplicate post and the account's own
 * limits. 6000, 1363042, the upload-session failures, "no video file", editing a video, every code missing from Meta's references and
 * the app-level limits 4, 32, 341 and 613 stay reported.
 */
const USER_REJECTION_CODES = [1363023, 1363022, 1363031, 1363032, 1363024, 1363025, 1363026, 506, ...ACCOUNT_RATE_LIMIT_CODES];

/** A Facebook refusal; the Graph subcode is kept because the link rejection hangs on it (code 200 / 1609008). */
export class FacebookPublishError extends NetworkPublishError {
  readonly platformErrorSubcode: string | null;

  constructor(init: SocialPublishErrorInit & {platformErrorSubcode?: string | null}) {
    super(init, 'facebook');
    this.platformErrorSubcode = init.platformErrorSubcode ?? null;
  }

  /** Whether Graph rejected the `link` rather than the post: the same caption publishes as plain text once the link is dropped. */
  rejectsLink(): boolean {
    return (this.platformErrorCode !== null && LINK_REJECTION_CODES.includes(this.platformErrorCode)) || (this.platformErrorCode === '200' && this.platformErrorSubcode === FACEBOOK_URL_SUBCODE);
  }

  /** Whether Graph refused a parameter of the request (code 100) rather than the file, the account or the service. */
  rejectsParameter(): boolean {
    return this.platformErrorCode === INVALID_PARAMETER_CODE;
  }
}

type Documented = [message: string, category: ErrorCategory];

const BY_CODE: Record<number, Documented> = {
  6000: ['Problem with file. Try with another file.', 'media_format'],
  1363042: ['No permission to upload video here.', 'permission'],
  1363023: ['Video exceeds 2GB maximum size.', 'media_format'],
  1363022: ['Video below 1KB minimum size.', 'media_format'],
  1363030: ['Upload timed out. Please try again.', 'server_error'],
  1363019: ['Problem uploading video. Please try again.', 'server_error'],
  1363031: ['Unsupported file format.', 'media_format'],
  1363032: ['File is not a valid video.', 'media_format'],
  1363024: ['Unsupported video format.', 'media_format'],
  1363025: ['Video is too short (minimum 1 second).', 'media_format'],
  1363026: ['Video is too long (maximum 40 minutes).', 'media_format'],
  1363033: ['Upload interrupted. Please try again.', 'server_error'],
  1363037: ['Invalid upload offset.', 'server_error'],
  1363020: ['No video file selected.', 'media_format'],
  1363045: ['Upload size mismatch.', 'server_error'],
  1363041: ['Upload session expired. Please try again.', 'server_error'],
  1363021: ['Problem during video upload. Please try again.', 'server_error'],
  1363005: ['No permission to edit this video.', 'permission'],
  1609008: ['Video format not supported for Reels.', 'media_format'],
  1366046: ['Reels require a video.', 'content_policy'],
  1349125: ['Rate limit exceeded. Try again later.', 'rate_limit'],
  4: ['Too many API calls. Please try again later.', 'rate_limit'],
  32: ['Too many API calls. Please try again later.', 'rate_limit'],
  341: ['Too many API calls. Please try again later.', 'rate_limit'],
  613: ['Too many API calls. Please try again later.', 'rate_limit'],
  80001: ['Too many API calls. Please try again later.', 'rate_limit'],
  17: ['User call limit reached.', 'rate_limit'],
  506: ['Duplicate post detected. Please modify content.', 'content_policy'],
};

const UPLOAD_TYPES: Record<string, Documented> = {
  ProcessingFailedError: [UPLOAD_PROCESSING_FAILED_MESSAGE, 'media_format'],
  [FILE_URL_PROCESSING_ERROR]: [MEDIA_UNAVAILABLE_MESSAGE, 'media_format'],
  PartialRequestError: [UPLOAD_INCOMPLETE_MESSAGE, 'server_error'],
  OffsetInvalidError: [UPLOAD_INCOMPLETE_MESSAGE, 'server_error'],
};

const isFilled = (value: unknown): boolean => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0) && !(typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length === 0);

/** `FacebookPublishException::isRetryableUpload`: a resumable-upload failure Meta asks to retry (a 5xx or a failure flagged retriable). */
export const isRetryableUpload = (response: GraphResponse): boolean => response.serverError || response.get('debug_info.retriable') === true;

/** The error an unsuccessful Graph or rupload answer stands for. Code 190 and the session subcodes are an expired token (a different class). */
export function facebookErrorFor(response: GraphResponse): FacebookPublishError | TokenExpiredError {
  const rawResponse = response.body;

  if ((response.get('error') === undefined || response.get('error') === null) && isFilled(response.get('debug_info'))) {
    const type = response.get('debug_info.type');
    const known = typeof type === 'string' ? UPLOAD_TYPES[type] : undefined;
    const [message, category] = known ?? [UNRECOGNIZED_MESSAGE, 'unknown' as ErrorCategory];
    return new FacebookPublishError({userMessage: message, category, platformErrorCode: typeof type === 'string' && type !== '' ? type : null, rawResponse});
  }

  const errorCode = response.get('error.code');
  const errorSubcode = response.get('error.error_subcode');
  const errorMessage = response.get('error.message');
  const text = typeof errorMessage === 'string' ? errorMessage : UNKNOWN_ERROR_MESSAGE;

  if (errorCode === 190 || (typeof errorSubcode === 'number' && TOKEN_SUBCODES.includes(errorSubcode))) {
    return new TokenExpiredError(text, errorCode === undefined || errorCode === null ? null : String(errorCode));
  }

  const documented = typeof errorCode === 'number' ? BY_CODE[errorCode] : undefined;
  const [message, category] = documented ?? [text, 'unknown' as ErrorCategory];
  const error = new FacebookPublishError({
    userMessage: message,
    category,
    platformErrorCode: errorCode === undefined || errorCode === null ? null : String(errorCode),
    rawResponse,
    platformErrorSubcode: errorSubcode === undefined || errorSubcode === null ? null : String(errorSubcode),
  }).asNetworkRejectionIf(typeof errorCode === 'number' && USER_REJECTION_CODES.includes(errorCode));
  if (error.isLimit()) error.retryAt = networkLimitReset(response);
  return error;
}
