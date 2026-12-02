import {describe, expect, it} from 'vitest';

import {GraphResponse} from '../GraphResponse.js';
import {TokenExpiredError} from '../PublishErrors.js';
import {isServerFailure, UPLOAD_UNCONFIRMED_MESSAGE, youtubeErrorFor, YouTubePublishError, youtubeUploadErrorFor} from '../YouTubeErrors.js';

const GENERIC = 'YouTube returned an error we could not identify. Please try again.';

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => new GraphResponse(status, typeof body === 'string' ? body : JSON.stringify(body), new Headers(headers));
const failure = (status: number, reason: string | null, message = 'Rejected') =>
  answer(status, {error: {code: status, message, errors: reason === null ? [] : [{reason, message}]}});
const uploadError = (response: GraphResponse): YouTubePublishError => {
  const error = youtubeUploadErrorFor(response);
  expect(error).toBeInstanceOf(YouTubePublishError);
  return error as YouTubePublishError;
};
const apiError = (response: GraphResponse): YouTubePublishError => {
  const error = youtubeErrorFor(response);
  expect(error).toBeInstanceOf(YouTubePublishError);
  return error as YouTubePublishError;
};

// Ported from TryPost: tests/Unit/Exceptions/Social/YouTubePublishExceptionTest.php (fromGoogleException is the upload flavor).
describe('the error of a YouTube upload', () => {
  it('maps invalidTitle to content policy', () => {
    expect(uploadError(failure(400, 'invalidTitle', 'title invalid'))).toMatchObject({userMessage: 'Video title is invalid or empty.', category: 'content_policy', platformErrorCode: 'invalidTitle'});
  });

  it('maps uploadLimitExceeded to a rate limit', () => {
    expect(uploadError(failure(403, 'uploadLimitExceeded'))).toMatchObject({userMessage: 'Daily upload limit reached. Try again tomorrow.', category: 'rate_limit'});
  });

  it('maps forbidden to a permission error', () => {
    expect(uploadError(failure(403, 'forbidden'))).toMatchObject({userMessage: "You don't have permission to upload to this channel.", category: 'permission'});
  });

  it.each([
    ['HTTP 401', 401, 'someReason'],
    ['the authError reason', 403, 'authError'],
    ['the unauthorized reason', 403, 'unauthorized'],
  ])('turns %s into an expired token', (_name, status, reason) => {
    expect(youtubeUploadErrorFor(failure(status, reason, 'token expired'))).toBeInstanceOf(TokenExpiredError);
  });

  it('shows the message Google sent for an unknown reason', () => {
    const response = failure(400, 'someUnknownReason', 'original error message');
    expect(uploadError(response)).toMatchObject({category: 'unknown', userMessage: 'original error message', rawResponse: response.body});
  });

  it.each([
    ['502 html page', 502, '<!DOCTYPE html><html lang=en><title>Error 502 (Server Error)!!1</title></html>'],
    ['503 backendError', 503, {error: {errors: [{reason: 'backendError', message: 'Backend Error'}]}}],
    ['500 internalError', 500, {error: {errors: [{reason: 'internalError', message: 'Internal error'}]}}],
    ['400 backendError', 400, {error: {errors: [{reason: 'backendError', message: 'Backend Error'}]}}],
    ['internalError without a status', 0, {error: {errors: [{reason: 'internalError', message: 'Internal error'}]}}],
    ['504 gateway timeout', 504, '<html>timeout</html>'],
  ])('a Google 5xx that reaches the mapper fails as an unconfirmed upload: %s', (_name, status, body) => {
    const response = answer(status, body);
    expect(isServerFailure(response)).toBe(true);
    expect(uploadError(response)).toMatchObject({category: 'server_error', userMessage: UPLOAD_UNCONFIRMED_MESSAGE});
  });

  it('keeps the reason as the code of an unconfirmed upload, and the status when there is none', () => {
    expect(uploadError(answer(503, {error: {errors: [{reason: 'backendError'}]}})).platformErrorCode).toBe('backendError');
    expect(uploadError(answer(502, '<html></html>')).platformErrorCode).toBe('502');
  });

  it('does not take a 5xx the resumable upload guide does not list as retryable for a server error', () => {
    expect(isServerFailure(answer(501, {error: {errors: [{reason: 'notImplemented', message: 'Not implemented'}]}}))).toBe(false);
  });

  it('never lets a failure without a documented reason reach the user message', () => {
    const response = answer(400, '<!DOCTYPE html><html lang=en><p><b>400.</b> That’s an error.</html>');
    const error = uploadError(response);
    expect(error).toMatchObject({category: 'unknown', userMessage: GENERIC});
    expect(error.userMessage).not.toContain('<');
    expect(error.rawResponse).toContain('<!DOCTYPE html>');
  });

  it('shows the generic message for an unknown reason without a Google message', () => {
    expect(uploadError(answer(400, {error: {errors: [{reason: 'someUnknownReason'}]}})).userMessage).toBe(GENERIC);
  });

  it('names YouTube as the platform', () => {
    expect(uploadError(failure(400, 'invalidTitle')).platform).toBe('youtube');
    expect(uploadError(failure(400, 'invalidTitle')).context().platform).toBe('youtube');
  });

  it('marks as a network rejection only a reason caused by the user', () => {
    expect(uploadError(failure(400, 'invalidTitle')).isNetworkRejection()).toBe(true);
    expect(uploadError(failure(400, 'quotaExceeded')).isNetworkRejection()).toBe(false);
  });
});

// Ported from TryPost: the fromApiResponse cases of the same file (the other YouTube calls).
describe('the error of a YouTube API call', () => {
  it('maps invalidTitle to content policy', () => {
    expect(apiError(failure(400, 'invalidTitle', 'Invalid video title'))).toMatchObject({userMessage: 'Video title is invalid or empty.', category: 'content_policy', platformErrorCode: 'invalidTitle'});
  });

  it('shows the message Google sent for an unknown reason', () => {
    expect(apiError(failure(400, 'weirdUnknownReason', 'Something went wrong on YouTube.'))).toMatchObject({category: 'unknown', userMessage: 'Something went wrong on YouTube.'});
  });

  it.each([
    ['invalid title', 'invalidTitle', 400, true],
    ['channel upload limit', 'uploadLimitExceeded', 400, true],
    ['invalid description', 'invalidDescription', 400, true],
    ['channel upload rate limit', 'uploadRateLimitExceeded', 403, true],
    ['our project quota', 'quotaExceeded', 403, false],
    ['category we send', 'invalidCategoryId', 400, false],
    ['privacy value we send', 'forbiddenPrivacySetting', 403, false],
    ['undescribed forbidden', 'forbidden', 403, false],
    ['video body missing from our request', 'mediaBodyRequired', 400, false],
  ])('marks as a network rejection only a reason YouTube documents as caused by the user: %s', (_name, reason, status, marked) => {
    expect(apiError(failure(status, reason)).isNetworkRejection()).toBe(marked);
  });

  it.each([
    ['no message', 400, {error: {code: 400, errors: [{reason: 'weirdUnknownReason'}]}}],
    ['a 5xx', 503, {error: {code: 503, message: 'Backend unavailable', errors: [{reason: 'weirdUnknownReason'}]}}],
  ])('shows the generic message without a Google message or on a 5xx: %s', (_name, status, body) => {
    expect(apiError(answer(status, body)).userMessage).toBe(GENERIC);
  });

  it('turns a 401 into an expired token', () => {
    expect(youtubeErrorFor(failure(401, 'x'))).toBeInstanceOf(TokenExpiredError);
  });

  it('keeps when the limit lifts for a rate limit', () => {
    const error = apiError(answer(403, {error: {errors: [{reason: 'userRateLimitExceeded'}]}}, {'Retry-After': '120'}));
    expect(error.isLimit()).toBe(true);
    expect(error.retryAt).toBeInstanceOf(Date);
  });
});
