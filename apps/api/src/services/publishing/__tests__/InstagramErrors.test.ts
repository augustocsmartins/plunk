import {describe, expect, it} from 'vitest';

import {GraphResponse} from '../GraphResponse.js';
import {containerStatusError, instagramErrorFor, isDocumentedRejection, isRateLimit, isTransientFailure} from '../InstagramErrors.js';
import {networkLimitReset} from '../NetworkLimitReset.js';
import {BACKOFF_SECONDS, instagramCommentIsUnconfirmed, nextLimitAttemptAt, publishedSegments, resumableSegments, segmentHash, threadFailureMessage} from '../PublishCheckpoint.js';
import {InstagramPublishError, TokenExpiredError} from '../PublishErrors.js';
import {redactSecrets} from '../TokenRedactor.js';

const response = (body: unknown, status = 400, headers: Record<string, string> = {}) => new GraphResponse(status, typeof body === 'string' ? body : JSON.stringify(body), new Headers(headers));
const failure = (error: Record<string, unknown>, status = 400) => response({error: {message: 'Rejected', ...error}}, status);

// Ported from TryPost: tests/Unit/Exceptions/Social/InstagramPublishExceptionTest.php.
describe('Instagram error mapping', () => {
  it.each([
    [2207026, 'Unsupported video format. Please upload MP4 or MOV.', 'media_format'],
    [2207042, 'Daily publishing limit reached. Please try again tomorrow.', 'rate_limit'],
    [2207050, 'Instagram account is restricted or inactive. Please check the Instagram app.', 'permission'],
    [2207010, 'Caption is too long (max 2,200 characters, 30 hashtags, 20 @mentions).', 'content_policy'],
  ])('maps the documented subcode %i to its message and category', (subcode, message, category) => {
    const error = instagramErrorFor(failure({code: 100, error_subcode: subcode})) as InstagramPublishError;
    expect(error).toMatchObject({userMessage: message, category, platformErrorCode: String(subcode)});
  });

  it('throws a token expired error for code 190', () => {
    expect(instagramErrorFor(failure({code: 190, message: 'Session expired'}))).toBeInstanceOf(TokenExpiredError);
    expect(instagramErrorFor(failure({code: 190}, 401))).toMatchObject({platformErrorCode: '190'});
  });

  it('uses the user message of an undocumented error, then its own message, then a default', () => {
    expect(instagramErrorFor(failure({code: 100, error_subcode: 999, error_user_msg: 'Tell the user this'}))).toMatchObject({userMessage: 'Tell the user this', category: 'unknown'});
    expect(instagramErrorFor(failure({code: 100, message: 'Plain message'}))).toMatchObject({userMessage: 'Plain message'});
    expect(instagramErrorFor(response({}))).toMatchObject({userMessage: 'An unknown Instagram error occurred.'});
  });

  it.each([
    ['unsupported video format', 352, 2207026, true],
    ['image too large', 36000, 2207004, true],
    ['unsupported aspect ratio', 36003, 2207009, true],
    ['thumbnail offset outside the video', 1, 2207057, true],
    ['carousel item count', 100, 2207028, true],
    ['activity restricted to protect the community', 4, 2207051, true],
    ['too many tags', 100, 2207040, true],
    ['undocumented trial reels subcode', 100, 2207081, false],
    ['caption too long', 36004, 2207010, true],
    ['daily publishing limit', 9, 2207042, true],
    ['account restricted', 25, 2207050, true],
    ['user request limit', 17, undefined, true],
    ['Instagram BUC limit', 80002, undefined, true],
    ['the media type we send', 100, 2207023, false],
    ['product tags we never send', 100, 2207037, false],
    ['image format whose fix is a permission or token', 36001, 2207005, false],
    ['app request limit', 4, undefined, false],
    ['server error', -1, 2207001, false],
  ])('marks only an error caused by the account as a network rejection: %s', (_name, code, subcode, marked) => {
    const error = instagramErrorFor(failure({code, ...(subcode === undefined ? {} : {error_subcode: subcode})})) as InstagramPublishError;
    expect(error.isNetworkRejection()).toBe(marked);
  });

  it('marks a container status only for a subcode caused by the account', () => {
    expect(containerStatusError(2207026, null).isNetworkRejection()).toBe(true);
    expect(containerStatusError(2207023, null).isNetworkRejection()).toBe(false);
  });

  it('knows its rate limits, documented rejections and transient failures', () => {
    expect(isRateLimit(response({}, 429))).toBe(true);
    expect(isRateLimit(failure({code: 613}))).toBe(true);
    expect(isRateLimit(failure({code: 100}))).toBe(false);
    expect(isDocumentedRejection(failure({code: 1, error_subcode: 2207026}))).toBe(true);
    expect(isDocumentedRejection(failure({code: 1, error_subcode: 2207001}))).toBe(false);
    expect(isTransientFailure(response('<html>', 502))).toBe(true);
    expect(isTransientFailure(response('not json', 400))).toBe(true);
    expect(isTransientFailure(failure({code: 100}))).toBe(false);
    expect(isTransientFailure(failure({code: 80001}))).toBe(true);
  });

  it('wins a documented subcode over the transient code it arrives under', () => {
    const error = instagramErrorFor(failure({code: 4, error_subcode: 2207042})) as InstagramPublishError;
    expect(error.category).toBe('rate_limit');
    expect(error.platformErrorCode).toBe('2207042');
  });

  it('uses the rate-limit code as the platform code when there is no subcode', () => {
    const error = instagramErrorFor(failure({code: 613})) as InstagramPublishError;
    expect([error.category, error.platformErrorCode, error.userMessage]).toEqual(['rate_limit', '613', 'Too many API calls. Please try again later.']);
  });
});

describe('network limit reset', () => {
  const at = (headers: Record<string, string>, body: unknown = {}, now = Date.parse('2030-01-01T00:00:00Z')) => networkLimitReset(response(body, 429, headers), now);
  const NOW = Date.parse('2030-01-01T00:00:00Z');

  it('reads seconds, an epoch and a date, and keeps the latest future instant', () => {
    expect(at({'Retry-After': '120'})?.getTime()).toBe(NOW + 120_000);
    expect(at({'x-rate-limit-reset': String(NOW / 1000 + 600)})?.getTime()).toBe(NOW + 600_000);
    expect(at({'Retry-After': '120', 'ratelimit-reset': '900'})?.getTime()).toBe(NOW + 900_000);
    expect(at({'Retry-After': 'Tue, 01 Jan 2030 00:10:00 GMT'})?.getTime()).toBe(NOW + 600_000);
  });

  it('reads the body fields and Meta\'s estimated time to regain access in minutes', () => {
    expect(at({}, {retry_after: 30})?.getTime()).toBe(NOW + 30_000);
    expect(at({}, {parameters: {retry_after: 5}})?.getTime()).toBe(NOW + 5_000);
    expect(at({'x-business-use-case-usage': JSON.stringify({a: [{estimated_time_to_regain_access: 10}, {estimated_time_to_regain_access: 20}]})})?.getTime()).toBe(NOW + 20 * 60_000);
  });

  it('ignores a past instant, junk and a missing header', () => {
    expect(at({'x-rate-limit-reset': String(NOW / 1000 - 5)})).toBeNull();
    expect(at({'Retry-After': 'soon', 'x-business-use-case-usage': 'nope'})).toBeNull();
    expect(at({})).toBeNull();
  });
});

describe('checkpoints and limit retries', () => {
  const NOW = new Date('2030-01-01T00:00:00Z');

  it('waits 1 h, 2 h, 4 h and then gives up', () => {
    expect(BACKOFF_SECONDS).toEqual([3600, 7200, 14400]);
    expect([0, 1, 2].map(n => nextLimitAttemptAt(n, null, NOW)!.getTime() - NOW.getTime())).toEqual([3_600_000, 7_200_000, 14_400_000]);
    expect(nextLimitAttemptAt(3, null, NOW)).toBeNull();
  });

  it('lets the network\'s reset win when later, capped at 24 hours', () => {
    expect(nextLimitAttemptAt(0, new Date(NOW.getTime() + 5 * 3_600_000), NOW)!.getTime()).toBe(NOW.getTime() + 5 * 3_600_000);
    expect(nextLimitAttemptAt(0, new Date(NOW.getTime() + 90 * 3_600_000), NOW)!.getTime()).toBe(NOW.getTime() + 24 * 3_600_000);
    expect(nextLimitAttemptAt(0, new Date(NOW.getTime() + 10 * 60_000), NOW)!.getTime()).toBe(NOW.getTime() + 3_600_000);
  });

  it('keeps the root of a thread and the replies whose text is unchanged', () => {
    const context = {thread_progress: [{hash: 'root', id: '1'}, {hash: segmentHash('a'), id: '2'}]};
    expect(resumableSegments(context, [segmentHash('a')])).toHaveLength(2);
    expect(resumableSegments(context, [segmentHash('b')])).toHaveLength(1);
    expect(publishedSegments({thread_progress: [{hash: 'x', id: '1'}, {oops: true}, {hash: 'y', id: '3'}]})).toHaveLength(1);
  });

  it('calls a comment unconfirmed only when it was started and no id of it is kept', () => {
    expect(instagramCommentIsUnconfirmed({instagram_comment_pending: true})).toBe(true);
    expect(instagramCommentIsUnconfirmed({instagram_comment_pending: true, thread_progress: [{hash: 'a', id: '1'}, {hash: 'b', id: '2'}]})).toBe(false);
    expect(instagramCommentIsUnconfirmed({thread_progress: []})).toBe(false);
  });

  it('says how much of a thread is live when it stops midway', () => {
    expect(threadFailureMessage('boom', {thread_progress: [{hash: 'a', id: '1'}]}, 2)).toBe('Published 1 of 2 posts in the thread: boom');
    expect(threadFailureMessage('boom', {}, 2)).toBe('boom');
    expect(threadFailureMessage('boom', {thread_progress: [{hash: 'a', id: '1'}]}, 1)).toBe('boom');
  });

  it('masks credentials in bodies and logs', () => {
    const redacted = redactSecrets('{"access_token":"abc","x":1} access_token=def&a=1 Authorization: Bearer ghi.jkl');
    expect(redacted).not.toMatch(/abc|def|ghi/);
    expect(redacted).toContain('[REDACTED]');
  });
});
