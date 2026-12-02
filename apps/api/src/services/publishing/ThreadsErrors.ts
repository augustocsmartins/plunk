/**
 * Threads publish failures, ported from TryPost `ThreadsPublishException` and `ThreadsMediaContainerNotFoundException`. Code 190 is an
 * expired token (a different class), a body saying the text is blank is a content refusal, a 429 or a rate-limit code waits for the
 * limit to lift, a 5xx is a server error, anything else carries the message Threads gave.
 */
import {ACCOUNT_RATE_LIMIT_CODES, RATE_LIMIT_CODES} from './InstagramErrors.js';
import {networkLimitReset} from './NetworkLimitReset.js';
import type {GraphResponse} from './GraphResponse.js';
import {NetworkPublishError, type SocialPublishErrorInit, TokenExpiredError} from './PublishErrors.js';

/** A refusal of Threads's API. */
export class ThreadsPublishError extends NetworkPublishError {
  constructor(init: SocialPublishErrorInit) {
    super(init, 'threads');
  }
}

const MISSING_CONTAINER_CODE = 24;
const MISSING_CONTAINER_SUBCODE = 4279009;

/** Threads lost the container it had just processed: the publication flow is built again (up to three times). */
export class ThreadsMediaContainerNotFoundError extends ThreadsPublishError {
  static matches(response: GraphResponse): boolean {
    return response.status === 400 && response.get('error.code') === MISSING_CONTAINER_CODE && response.get('error.error_subcode') === MISSING_CONTAINER_SUBCODE;
  }

  static fromResponse(response: GraphResponse): ThreadsMediaContainerNotFoundError {
    return new ThreadsMediaContainerNotFoundError({
      userMessage: 'Threads could not find the processed media. Please try again.',
      category: 'server_error',
      platformErrorCode: String(MISSING_CONTAINER_CODE),
      rawResponse: response.body,
    });
  }
}

export const THREADS_TEXT_REQUIRED_MESSAGE = 'Threads text posts require content. Please add text to your post.';
export const THREADS_MEDIA_FAILED_MESSAGE = 'Threads media processing failed. Please try a different file.';
export const THREADS_MEDIA_TIMEOUT_MESSAGE = 'Threads took too long to process the media. Please try again.';

const errorCodeOf = (response: GraphResponse): string | null => {
  const code = response.get('error.code');
  return code === undefined || code === null ? null : String(code);
};

/** The error an unsuccessful Threads answer stands for (TryPost `ThreadsPublishException::fromApiResponse`). */
export function threadsErrorFor(response: GraphResponse): ThreadsPublishError | TokenExpiredError {
  const code = response.get('error.code');
  const message = response.get('error.message');
  const errorMessage = typeof message === 'string' ? message : 'An unknown Threads error occurred.';
  const platformErrorCode = errorCodeOf(response);

  if (code === 190) return new TokenExpiredError(errorMessage, platformErrorCode);

  if (response.body.toLowerCase().includes("text can't be blank")) {
    return new ThreadsPublishError({userMessage: 'Post text is required.', category: 'content_policy', platformErrorCode, rawResponse: response.body});
  }

  if (response.status === 429 || (typeof code === 'number' && RATE_LIMIT_CODES.includes(code))) {
    const error = new ThreadsPublishError({userMessage: 'Rate limit exceeded. Please try again later.', category: 'rate_limit', platformErrorCode: String(response.status), rawResponse: response.body}).asNetworkRejectionIf(
      typeof code === 'number' && ACCOUNT_RATE_LIMIT_CODES.includes(code),
    );
    error.retryAt = networkLimitReset(response);
    return error;
  }

  if (response.status >= 500) {
    return new ThreadsPublishError({userMessage: 'Threads server error. Please try again.', category: 'server_error', platformErrorCode: String(response.status), rawResponse: response.body});
  }

  return new ThreadsPublishError({userMessage: errorMessage, category: 'unknown', platformErrorCode, rawResponse: response.body});
}
