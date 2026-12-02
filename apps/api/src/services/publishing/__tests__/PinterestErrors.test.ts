import {describe, expect, it} from 'vitest';

import {GraphResponse} from '../GraphResponse.js';
import {mediaUploadStatusOf, pinterestErrorFor, PinterestPublishError, pinterestProcessingError, refusedPinError} from '../PinterestErrors.js';
import {TokenExpiredError} from '../PublishErrors.js';

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => new GraphResponse(status, typeof body === 'string' ? body : JSON.stringify(body), new Headers(headers));
const mapped = (status: number, body: unknown): PinterestPublishError => {
  const error = pinterestErrorFor(answer(status, body));
  expect(error).toBeInstanceOf(PinterestPublishError);
  return error as PinterestPublishError;
};

// Ported from TryPost: tests/Unit/Exceptions/Social/PinterestPublishExceptionTest.php and tests/Unit/Pinterest/MediaUploadStatusTest.php.
describe('the error of a Pinterest call', () => {
  it('turns HTTP 401 into an expired token', () => {
    expect(pinterestErrorFor(answer(401, {message: 'Access token expired.'}))).toBeInstanceOf(TokenExpiredError);
    expect(pinterestErrorFor(answer(401, ''))).toMatchObject({message: 'Access token has expired or been revoked'});
  });

  it('maps 429 to a rate limit and keeps the reset Pinterest gives', () => {
    expect(mapped(429, {message: 'Too many requests.'})).toMatchObject({category: 'rate_limit', userMessage: 'Rate limit exceeded. Please try again later.'});
    const error = pinterestErrorFor(answer(429, {message: 'Too many'}, {'Retry-After': '120'})) as PinterestPublishError;
    expect(error.retryAt).toBeInstanceOf(Date);
  });

  it('maps 403 to a permission error', () => {
    expect(mapped(403, {message: 'Forbidden.'})).toMatchObject({category: 'permission', userMessage: 'Not authorized to create pins on this board.'});
  });

  it('maps 404 to a board that is gone', () => {
    expect(mapped(404, {code: 2, message: 'Board not found.'})).toMatchObject({
      category: 'content_policy',
      userMessage: 'Pinterest could not find the selected board. It may have been deleted or you no longer have access to it.',
    });
  });

  it('maps a 400 that names the board to an invalid board', () => {
    expect(mapped(400, {message: 'Invalid board_id provided.'})).toMatchObject({category: 'content_policy', userMessage: 'Invalid board. Please select a valid board.'});
  });

  it('maps a 5xx to Pinterest\'s own failure', () => {
    expect(mapped(500, {message: 'Internal server error.'})).toMatchObject({category: 'server_error', userMessage: 'Pinterest server error. Please try again.'});
  });

  it('shows the whole answer of anything else', () => {
    const error = mapped(400, {message: 'Image too small'});
    expect(error).toMatchObject({category: 'unknown', platformErrorCode: '400', userMessage: '{"message":"Image too small"}'});
  });

  it('names the platform pinterest', () => {
    expect(mapped(500, {}).platform).toBe('pinterest');
    expect(pinterestProcessingError('unknown').platform).toBe('pinterest');
  });

  it.each([
    ['user lacks permission', 403, {code: 403, message: 'Forbidden'}, true],
    ['undocumented code 1', 400, {code: 1, message: "Sorry! This site doesn't allow you to save Pins."}, false],
    ['a board we sent that does not exist', 404, {code: 404, message: 'Not found'}, false],
    ['rate limit', 429, {code: 429, message: 'Too many requests'}, false],
  ])('marks only a rejection caused by the user as a network rejection: %s', (_name, status, body, marked) => {
    expect(mapped(status, body).isNetworkRejection()).toBe(marked);
  });
});

describe('the media processing status', () => {
  it('maps failed to a media format rejection', () => {
    const error = pinterestProcessingError('failed');
    expect(error).toMatchObject({category: 'media_format', userMessage: 'Media processing failed. Please try a different file.'});
    expect(error.isNetworkRejection()).toBe(true);
  });

  it('maps any other status to unknown, not a rejection', () => {
    const error = pinterestProcessingError('pending', 'raw response');
    expect(error).toMatchObject({category: 'unknown', userMessage: 'raw response'});
    expect(error.isNetworkRejection()).toBe(false);
  });

  it('mirrors the API enum and rejects what it does not know', () => {
    expect(['registered', 'processing', 'succeeded', 'failed'].map(mediaUploadStatusOf)).toEqual(['registered', 'processing', 'succeeded', 'failed']);
    expect(mediaUploadStatusOf('unknown')).toBeNull();
    expect(mediaUploadStatusOf('')).toBeNull();
    expect(mediaUploadStatusOf(undefined)).toBeNull();
  });
});

describe('a pin Pinterest keeps refusing', () => {
  it('fails with Pinterest\'s own message', () => {
    const error = refusedPinError(answer(400, {code: 1, message: "Sorry! This site doesn't allow you to save Pins."}));
    expect(error).toMatchObject({category: 'refused', userMessage: "Sorry! This site doesn't allow you to save Pins.", platformErrorCode: '400'});
    expect(error.isNetworkRejection()).toBe(false);
  });

  it.each([
    ['no message', {code: 1}, '{"code":1}'],
    ['a null message', {code: 1, message: null}, '{"code":1,"message":null}'],
    ['an empty message', {code: 1, message: ''}, '{"code":1,"message":""}'],
  ])('fails with Pinterest\'s whole answer for %s', (_name, body, message) => {
    expect(refusedPinError(answer(400, body)).userMessage).toBe(message);
  });
});
