import {describe, expect, it} from 'vitest';

import {GraphResponse} from '../GraphResponse.js';
import {TokenExpiredError} from '../PublishErrors.js';
import {ThreadsMediaContainerNotFoundError, ThreadsPublishError, threadsErrorFor} from '../ThreadsErrors.js';

const answer = (status: number, body: unknown) => new GraphResponse(status, JSON.stringify(body), new Headers());
const MISSING = {error: {message: 'The requested resource does not exist', type: 'OAuthException', code: 24, error_subcode: 4279009, error_user_title: 'Media Not Found', error_user_msg: 'The media with id 17979429000118151 cannot be found.'}};

// Ported from TryPost: tests/Unit/Exceptions/Social/ThreadsMediaContainerNotFoundExceptionTest.php and ThreadsPublishExceptionTest.php.
describe('the container Threads lost', () => {
  it('matches code 24 subcode 4279009', () => {
    const response = answer(400, MISSING);
    expect(ThreadsMediaContainerNotFoundError.matches(response)).toBe(true);
    const error = ThreadsMediaContainerNotFoundError.fromResponse(response);
    expect(error).toBeInstanceOf(ThreadsPublishError);
    expect(error).toMatchObject({platformErrorCode: '24', category: 'server_error', userMessage: 'Threads could not find the processed media. Please try again.'});
    expect(error.rawResponse).toContain('4279009');
  });

  it('does not match code 24 without the missing media subcode', () => {
    expect(ThreadsMediaContainerNotFoundError.matches(answer(400, {error: {message: 'Another media error', code: 24, error_subcode: 1234567}}))).toBe(false);
  });

  it('does not match the missing media payload outside an HTTP 400 response', () => {
    expect(ThreadsMediaContainerNotFoundError.matches(answer(500, {error: {code: 24, error_subcode: 4279009}}))).toBe(false);
  });
});

describe('what Threads refuses with', () => {
  it('maps code 190 to an expired token, whatever the error type', () => {
    for (const type of ['OAuthException', 'ThreadsException']) {
      const error = threadsErrorFor(answer(400, {error: {message: 'Invalid OAuth access token.', type, code: 190}}));
      expect(error).toBeInstanceOf(TokenExpiredError);
      expect((error as TokenExpiredError).platformErrorCode).toBe('190');
    }
  });

  it('maps HTTP 429 to the rate limit category', () => {
    const error = threadsErrorFor(answer(429, {error: {message: 'Application request limit reached.', code: 4}})) as ThreadsPublishError;
    expect(error).toBeInstanceOf(ThreadsPublishError);
    expect(error).toMatchObject({category: 'rate_limit', userMessage: 'Rate limit exceeded. Please try again later.', platformErrorCode: '429'});
  });

  it("maps a body saying the text can't be blank to a content refusal, in any case", () => {
    for (const message of ["text can't be blank", "Text Can't Be Blank"]) {
      const error = threadsErrorFor(answer(400, {error: {message, code: 100}})) as ThreadsPublishError;
      expect(error).toMatchObject({category: 'content_policy', userMessage: 'Post text is required.'});
    }
  });

  it('maps an unknown error to the unknown category with the message Threads gave', () => {
    expect(threadsErrorFor(answer(400, {error: {message: 'An unexpected error occurred.', code: 9999}}))).toMatchObject({category: 'unknown', userMessage: 'An unexpected error occurred.'});
  });

  it('maps HTTP 500 to a server error', () => {
    expect(threadsErrorFor(answer(500, {error: {message: 'Internal server error.', code: 1}}))).toMatchObject({category: 'server_error', userMessage: 'Threads server error. Please try again.'});
  });

  it('names the network in lower case', () => {
    expect((threadsErrorFor(answer(400, {error: {message: 'Some error.', code: 9999}})) as ThreadsPublishError).platform).toBe('threads');
  });

  it.each([
    ['user request limit', 400, 17, true],
    ['app request limit', 400, 4, false],
    ['bare 429', 429, undefined, false],
  ])('marks only an account rate limit as a network rejection (%s)', (_name, status, code, marked) => {
    const error = threadsErrorFor(answer(status, {error: {...(code === undefined ? {} : {code}), message: 'Rejected'}})) as ThreadsPublishError;
    expect(error.isNetworkRejection()).toBe(marked);
  });
});
