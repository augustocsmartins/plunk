import {describe, expect, it} from 'vitest';

import {GraphResponse} from '../GraphResponse.js';
import {telegramErrorFor, TelegramPublishError} from '../TelegramErrors.js';

const answer = (body: unknown, status: number, headers: Record<string, string> = {}) => new GraphResponse(status, JSON.stringify(body), new Headers(headers));
const mapped = (body: unknown, status: number, headers: Record<string, string> = {}) => telegramErrorFor(answer(body, status, headers));

// Ported from TryPost: tests/Unit/Exceptions/Social/TelegramPublishExceptionTest.php.
describe('the Bot API error of a Telegram call', () => {
  it('maps HTTP 403 to a permission error', () => {
    expect(mapped({ok: false, description: 'Forbidden'}, 403)).toMatchObject({category: 'permission', platformErrorCode: '403'});
  });

  it('maps HTTP 401 to a permission error', () => {
    expect(mapped({ok: false, description: 'Unauthorized'}, 401)).toMatchObject({category: 'permission', platformErrorCode: '401'});
  });

  it('maps HTTP 429 to a rate limit, with the flood wait Telegram asked for', () => {
    const before = Date.now();
    const error = mapped({ok: false, description: 'Too Many Requests: retry after 30', parameters: {retry_after: 30}}, 429);
    expect(error.category).toBe('rate_limit');
    expect(error.retryAt!.getTime()).toBeGreaterThanOrEqual(before + 30_000);
  });

  it('has no reset instant for a 429 that names none', () => {
    expect(mapped({ok: false, description: 'Too Many Requests'}, 429).retryAt).toBeNull();
  });

  it('maps HTTP 500 to a server error', () => {
    expect(mapped({ok: false, description: 'Internal'}, 500).category).toBe('server_error');
  });

  it('maps other errors to unknown with the description of the API', () => {
    expect(mapped({ok: false, description: 'Bad Request: chat not found'}, 400)).toMatchObject({category: 'unknown', userMessage: 'Bad Request: chat not found'});
  });

  it('keeps a generic message when the body carries no description', () => {
    expect(telegramErrorFor(new GraphResponse(400, 'not json', new Headers())).userMessage).toBe('An unknown Telegram error occurred.');
  });

  it('names telegram as the platform', () => {
    const error = mapped({ok: false, description: 'Error'}, 400);
    expect(error).toBeInstanceOf(TelegramPublishError);
    expect(error.platform).toBe('telegram');
    expect(error.context().platform).toBe('telegram');
  });

  it.each([403, 429])('never marks a %i as a network rejection, since the Bot API documents no error codes', status => {
    expect(mapped({ok: false, description: 'Rejected'}, status).isNetworkRejection()).toBe(false);
  });
});
