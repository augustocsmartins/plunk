import {describe, expect, it} from 'vitest';

import {GraphResponse} from '../GraphResponse.js';
import {TokenExpiredError} from '../PublishErrors.js';
import {isConfirmedDeadToken, TIKTOK_UNCONFIRMED_MESSAGE, TikTokPublishError, tiktokErrorFor, tiktokFailReason, tiktokUnconfirmed} from '../TikTokErrors.js';

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => new GraphResponse(status, JSON.stringify(body), new Headers(headers));
const refusal = (code: string, status: number, message = 'Refused.') => tiktokErrorFor(answer(status, {error: {code, message, log_id: 'abc'}})) as TikTokPublishError;

// Ported from TryPost: tests/Unit/Exceptions/Social/TikTokPublishExceptionTest.php.
describe('what TikTok refuses an init or a status fetch with', () => {
  it('maps rate_limit_exceeded to the rate limit category', () => {
    const error = refusal('rate_limit_exceeded', 429, 'Rate limit hit.');
    expect(error).toBeInstanceOf(TikTokPublishError);
    expect(error).toMatchObject({category: 'rate_limit', userMessage: 'TikTok rate limit exceeded. Please try again later.', platformErrorCode: 'rate_limit_exceeded', platform: 'tiktok'});
  });

  it('maps access_token_invalid to an expired token', () => {
    const error = tiktokErrorFor(answer(401, {error: {code: 'access_token_invalid', message: 'The access token is invalid.', log_id: 'xyz789'}}));
    expect(error).toBeInstanceOf(TokenExpiredError);
    expect((error as TokenExpiredError).platformErrorCode).toBe('access_token_invalid');
  });

  it('reads the numeric forms of a dead token, but not a bare 401', () => {
    for (const code of [10001, 10002, 'access_token_expired']) expect(isConfirmedDeadToken(answer(401, {error: {code}}))).toBe(true);
    expect(isConfirmedDeadToken(answer(401, {error: {code: 'scope_not_authorized'}}))).toBe(false);
    expect(isConfirmedDeadToken(answer(401, 'not json'))).toBe(false);
  });

  it('maps scope_not_authorized (also a 401) to permission, never to an expired token', () => {
    const error = refusal('scope_not_authorized', 401, "The access_token does not bear user's grant on video.publish scope");
    expect(error).toBeInstanceOf(TikTokPublishError);
    expect(error).toMatchObject({category: 'permission', userMessage: 'Missing required permissions. Please reconnect with all scopes.'});
  });

  it('maps invalid_file_upload to the media format category', () => {
    expect(refusal('invalid_file_upload', 400)).toMatchObject({category: 'media_format', userMessage: 'File does not meet API specifications.'});
  });

  it('passes an unknown error code through with the unknown category and the message TikTok gave', () => {
    expect(refusal('some_unknown_error', 400, 'Something went wrong.')).toMatchObject({category: 'unknown', userMessage: 'Something went wrong.'});
  });

  it('falls back to a generic message when TikTok gave none', () => {
    expect(tiktokErrorFor(answer(400, {}))).toMatchObject({userMessage: 'An unknown TikTok error occurred.', platformErrorCode: null});
  });

  it('keeps the raw response and the reset time TikTok gave for a limit', () => {
    const error = tiktokErrorFor(answer(429, {error: {code: 'rate_limit_exceeded'}}, {'Retry-After': '120'})) as TikTokPublishError;
    expect(error.rawResponse).toContain('rate_limit_exceeded');
    expect(error.retryAt).not.toBeNull();
  });

  it.each([
    ['spam_risk_too_many_posts', 403, 'rate_limit'],
    ['spam_risk_too_many_pending_share', 403, 'rate_limit'],
    ['reached_active_user_cap', 403, 'rate_limit'],
    ['rate_limit_exceeded', 429, 'rate_limit'],
    ['spam_risk_user_banned_from_posting', 403, 'content_policy'],
    ['invalid_param', 400, 'media_format'],
    ['unaudited_client_can_only_post_to_private_accounts', 403, 'permission'],
    ['url_ownership_unverified', 403, 'permission'],
    ['privacy_level_option_mismatch', 403, 'permission'],
    ['app_version_check_failed', 400, 'permission'],
    ['invalid_publish_id', 400, 'unknown'],
    ['token_not_authorized_for_specified_publish_id', 400, 'unknown'],
  ])('maps the documented init refusal %s to %s', (code, status, category) => {
    const error = refusal(code, status);
    expect(error).toMatchObject({category, platformErrorCode: code});
    expect(error.isLimit()).toBe(category === 'rate_limit');
  });

  it('tells an app that is not audited and a domain that is not verified apart, in words the user can act on', () => {
    expect(refusal('unaudited_client_can_only_post_to_private_accounts', 403).userMessage).toBe('App not approved for public posting.');
    expect(refusal('url_ownership_unverified', 403).userMessage).toBe('Domain ownership not verified.');
  });

  it.each([
    ['scope_not_authorized', 401, true],
    ['scope_permission_missed', 401, true],
    ['rate_limit_exceeded', 429, true],
    ['invalid_file_upload', 400, true],
    ['spam_risk_too_many_posts', 403, true],
    ['spam_risk_user_banned_from_posting', 403, true],
    ['url_ownership_unverified', 403, false],
    ['unaudited_client_can_only_post_to_private_accounts', 403, false],
    ['invalid_param', 400, false],
    ['app_version_check_failed', 400, false],
    ['reached_active_user_cap', 403, false],
    ['privacy_level_option_mismatch', 403, false],
  ])('marks %s as a network rejection only when the creator caused it (%s)', (code, status, marked) => {
    expect(refusal(code, status).isNetworkRejection()).toBe(marked);
  });
});

describe('what TikTok fails a publish with', () => {
  it('maps spam_risk_too_many_posts to the rate limit category', () => {
    expect(tiktokFailReason('spam_risk_too_many_posts')).toMatchObject({category: 'rate_limit', userMessage: 'Daily posting limit reached. Try again tomorrow.', platformErrorCode: 'spam_risk_too_many_posts'});
  });

  it('maps video_pull_failed to a server error and file_format_check_failed to the media format', () => {
    expect(tiktokFailReason('video_pull_failed')).toMatchObject({category: 'server_error', userMessage: 'Failed to download video from URL.'});
    expect(tiktokFailReason('file_format_check_failed')).toMatchObject({category: 'media_format', userMessage: 'Unsupported media format.'});
  });

  it('passes the raw response through and names the platform', () => {
    const raw = '{"status":"failed","fail_reason":"video_pull_failed"}';
    const error = tiktokFailReason('video_pull_failed', raw);
    expect(error.rawResponse).toBe(raw);
    expect(tiktokFailReason('internal').platform).toBe('tiktok');
  });

  it('keeps an unknown reason as its own message', () => {
    expect(tiktokFailReason('video_rejected')).toMatchObject({category: 'unknown', userMessage: 'video_rejected', platformErrorCode: 'video_rejected'});
  });

  it.each([
    ['file_format_check_failed', true],
    ['duration_check_failed', true],
    ['frame_rate_check_failed', true],
    ['picture_size_check_failed', true],
    ['spam_risk_text', true],
    ['auth_removed', true],
    ['publish_cancelled', false],
    ['spam_risk', false],
  ])('marks the fail reason %s as a network rejection only when the creator caused it (%s)', (reason, marked) => {
    expect(tiktokFailReason(reason).isNetworkRejection()).toBe(marked);
  });

  it('says a status TikTok kept refusing was not confirmed, and to check the profile before sending again', () => {
    const error = tiktokUnconfirmed(refusal('invalid_params', 400));
    expect(error).toMatchObject({userMessage: TIKTOK_UNCONFIRMED_MESSAGE, category: 'unknown', platformErrorCode: 'invalid_params'});
    expect(TIKTOK_UNCONFIRMED_MESSAGE).toBe('TikTok did not confirm this post. Check your TikTok profile before publishing it again.');
  });
});
