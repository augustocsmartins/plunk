/**
 * Telegram publish failures, ported from TryPost `TelegramPublishException::fromApiResponse`. A 403 means the bot was removed from
 * the chat or lost its admin rights, a 401 that the one bot token every channel shares is rejected (the operator's problem), a 429 is
 * Telegram's flood wait (`parameters.retry_after`), a 5xx is a server error, and anything else carries the description Telegram gave
 * ("Bad Request: chat not found" included). None is a network rejection: the Bot API documents no error codes.
 */
import {networkLimitReset} from './NetworkLimitReset.js';
import type {GraphResponse} from './GraphResponse.js';
import {NetworkPublishError, type SocialPublishErrorInit} from './PublishErrors.js';

/** A refusal of Telegram's Bot API. */
export class TelegramPublishError extends NetworkPublishError {
  constructor(init: SocialPublishErrorInit) {
    super(init, 'telegram');
  }
}

export const TELEGRAM_NOT_CONFIRMED_MESSAGE = 'Telegram did not confirm the post. Check the chat before publishing it again.';

/** The error an unsuccessful Bot API answer stands for. */
export function telegramErrorFor(response: GraphResponse): TelegramPublishError {
  const status = response.status;
  const description = response.get('description');
  const base = {platformErrorCode: String(status), rawResponse: response.body};

  if (status === 403) {
    return new TelegramPublishError({...base, userMessage: 'The bot is not an admin of this channel. Re-add it as an administrator and try again.', category: 'permission'});
  }
  if (status === 401) {
    return new TelegramPublishError({...base, userMessage: 'Telegram rejected the bot token. Check the TELEGRAM_BOT_TOKEN configuration.', category: 'permission'});
  }
  if (status === 429) {
    const error = new TelegramPublishError({...base, userMessage: 'Telegram rate limit reached. Please try again shortly.', category: 'rate_limit'});
    error.retryAt = networkLimitReset(response);
    return error;
  }
  if (status >= 500) {
    return new TelegramPublishError({...base, userMessage: 'Telegram is temporarily unavailable. Please try again later.', category: 'server_error'});
  }
  return new TelegramPublishError({...base, userMessage: typeof description === 'string' ? description : 'An unknown Telegram error occurred.', category: 'unknown'});
}
