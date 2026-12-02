/**
 * TikTok publish failures, ported from TryPost `TikTokPublishException`: what the Content Posting API refuses an init or a status fetch
 * with (`error.code`), and what a publish that TikTok accepted and then failed says (`fail_reason`). A dead access token is a
 * `TokenExpiredError`; a missing grant (also an HTTP 401) is a permission refusal that never disconnects the account.
 */
import {networkLimitReset} from './NetworkLimitReset.js';
import type {GraphResponse} from './GraphResponse.js';
import {type ErrorCategory, NetworkPublishError, type SocialPublishErrorInit, TokenExpiredError} from './PublishErrors.js';

/** A refusal of TikTok's API. */
export class TikTokPublishError extends NetworkPublishError {
  constructor(init: SocialPublishErrorInit) {
    super(init, 'tiktok');
  }
}

/** `data.status` of `POST /v2/post/publish/status/fetch/` (TryPost `Enums/TikTok/PublishStatus`). */
export const TIKTOK_PUBLISH_STATUSES = ['PROCESSING_UPLOAD', 'PROCESSING_DOWNLOAD', 'SEND_TO_USER_INBOX', 'PUBLISH_COMPLETE', 'FAILED'] as const;
export type TikTokPublishStatus = (typeof TIKTOK_PUBLISH_STATUSES)[number];

/** `PublishStatus::tryFrom`: a known status, or null. */
export const tiktokPublishStatus = (value: unknown): TikTokPublishStatus | null => (TIKTOK_PUBLISH_STATUSES as readonly unknown[]).includes(value) ? (value as TikTokPublishStatus) : null;

/**
 * Error codes TikTok documents as caused by the creator's grants, file or account limits. `rate_limit_exceeded` is per user access
 * token. App audit, domain verification, the client's active user cap, invalid params, privacy options we must honor and the
 * MEDIA_UPLOAD app version check (only DIRECT_POST is sent) stay reported.
 */
const USER_REJECTION_CODES: readonly string[] = [
  'scope_not_authorized',
  'scope_permission_missed',
  'rate_limit_exceeded',
  'invalid_file_upload',
  'spam_risk_too_many_posts',
  'spam_risk_too_many_pending_share',
  'spam_risk_user_banned_from_posting',
];

/** Status fail reasons caused by the creator's media, text or account; a developer cancel and an unexplained `spam_risk` stay reported. */
const USER_FAIL_REASONS: readonly string[] = [
  'file_format_check_failed',
  'duration_check_failed',
  'frame_rate_check_failed',
  'picture_size_check_failed',
  'auth_removed',
  'spam_risk_too_many_posts',
  'spam_risk_user_banned_from_posting',
  'spam_risk_text',
];

/** TikTok kept refusing the status of a publish it had accepted; it has published such posts anyway, so the user checks the profile first. */
export const TIKTOK_UNCONFIRMED_MESSAGE = 'TikTok did not confirm this post. Check your TikTok profile before publishing it again.';

/**
 * Whether the response confirms the account's own access token is dead (not a transient or content-specific failure). 10001 and 10002
 * are the numeric forms of the same conditions. A bare 401 is not enough: TikTok also uses it for `scope_not_authorized`.
 */
export function isConfirmedDeadToken(response: GraphResponse): boolean {
  const code = response.get('error.code');
  return code === 'access_token_invalid' || code === 'access_token_expired' || code === 10001 || code === 10002;
}

const REFUSALS: Record<string, [string, ErrorCategory]> = {
  scope_not_authorized: ['Missing required permissions. Please reconnect with all scopes.', 'permission'],
  scope_permission_missed: ['Additional permissions required. Please reconnect.', 'permission'],
  rate_limit_exceeded: ['TikTok rate limit exceeded. Please try again later.', 'rate_limit'],
  invalid_file_upload: ['File does not meet API specifications.', 'media_format'],
  invalid_param: ['Invalid request parameters.', 'media_format'],
  internal_error: ['TikTok server error. Please try again later.', 'server_error'],
  reached_active_user_cap: ['Daily active user quota reached.', 'rate_limit'],
  spam_risk_too_many_posts: ['Daily posting limit reached. Try again tomorrow.', 'rate_limit'],
  spam_risk_too_many_pending_share: ['Daily upload limit reached. Try again tomorrow.', 'rate_limit'],
  spam_risk_user_banned_from_posting: ['Account is banned from posting.', 'content_policy'],
  invalid_publish_id: ['TikTok no longer recognizes this upload.', 'unknown'],
  token_not_authorized_for_specified_publish_id: ['TikTok no longer recognizes this upload.', 'unknown'],
  unaudited_client_can_only_post_to_private_accounts: ['App not approved for public posting.', 'permission'],
  url_ownership_unverified: ['Domain ownership not verified.', 'permission'],
  privacy_level_option_mismatch: ['Privacy level not available for this account.', 'permission'],
  app_version_check_failed: ['TikTok app update required.', 'permission'],
};

/** The error an unsuccessful TikTok answer stands for (TryPost `TikTokPublishException::fromApiResponse`). */
export function tiktokErrorFor(response: GraphResponse): TikTokPublishError | TokenExpiredError {
  const code = response.get('error.code');
  const message = response.get('error.message');
  const errorMessage = typeof message === 'string' ? message : 'An unknown TikTok error occurred.';
  const platformErrorCode = code === undefined || code === null ? null : String(code);

  if (isConfirmedDeadToken(response)) return new TokenExpiredError(errorMessage, platformErrorCode);

  const [userMessage, category] = (typeof code === 'string' ? REFUSALS[code] : undefined) ?? [errorMessage, 'unknown' as ErrorCategory];
  const error = new TikTokPublishError({userMessage, category, platformErrorCode, rawResponse: response.body}).asNetworkRejectionIf(typeof code === 'string' && USER_REJECTION_CODES.includes(code));
  error.retryAt = networkLimitReset(response);
  return error;
}

/** `TikTokPublishException::unconfirmed`. */
export const tiktokUnconfirmed = (refusal: TikTokPublishError): TikTokPublishError =>
  new TikTokPublishError({userMessage: TIKTOK_UNCONFIRMED_MESSAGE, category: 'unknown', platformErrorCode: refusal.platformErrorCode, rawResponse: refusal.rawResponse});

const FAIL_REASONS: Record<string, [string, ErrorCategory]> = {
  file_format_check_failed: ['Unsupported media format.', 'media_format'],
  duration_check_failed: ['Video duration is not within allowed limits.', 'media_format'],
  frame_rate_check_failed: ['Video frame rate is not supported.', 'media_format'],
  picture_size_check_failed: ['Image dimensions exceed limits.', 'media_format'],
  video_pull_failed: ['Failed to download video from URL.', 'server_error'],
  photo_pull_failed: ['Failed to download photo from URL.', 'server_error'],
  publish_cancelled: ['Publishing was cancelled.', 'content_policy'],
  auth_removed: ['App access was revoked during processing.', 'permission'],
  spam_risk_too_many_posts: ['Daily posting limit reached. Try again tomorrow.', 'rate_limit'],
  spam_risk_user_banned_from_posting: ['Account is banned from posting.', 'content_policy'],
  spam_risk_text: ['TikTok detected spam in the description.', 'content_policy'],
  spam_risk: ['Publishing request flagged as high-risk.', 'content_policy'],
  internal: ['TikTok server error. Please try again.', 'server_error'],
};

/** What a publish TikTok accepted and then failed says (TryPost `TikTokPublishException::fromFailReason`). */
export function tiktokFailReason(failReason: string, rawResponse: string | null = null): TikTokPublishError {
  const [userMessage, category] = FAIL_REASONS[failReason] ?? [failReason, 'unknown' as ErrorCategory];
  return new TikTokPublishError({userMessage, category, platformErrorCode: failReason, rawResponse}).asNetworkRejectionIf(USER_FAIL_REASONS.includes(failReason));
}
