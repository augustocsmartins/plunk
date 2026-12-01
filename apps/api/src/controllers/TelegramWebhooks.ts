import {Controller, Post} from '@overnightjs/core';
import type {Request, Response} from 'express';
import signale from 'signale';

import {TELEGRAM_WEBHOOK_PATH, TelegramConnection, telegramConfig} from '../services/social/TelegramConnection.js';

export const TELEGRAM_WEBHOOK_BODY_LIMIT = '256kb';

/**
 * Telegram bot webhook. Telegram echoes the secret token it was registered with in a header, and that is the whole
 * authentication: without it nothing is read. The only update acted on is a `/connect <code>` post. Everything is
 * acknowledged with 204 so Telegram does not retry, and nothing from the request (body, code, header) is logged.
 */
@Controller(TELEGRAM_WEBHOOK_PATH.slice(1))
export class TelegramWebhooks {
  @Post('')
  public async receive(req: Request, res: Response) {
    const config = telegramConfig();
    if (!TelegramConnection.secretMatches(config, req.headers['x-telegram-bot-api-secret-token'])) {
      return res.status(403).json({success: false, error: 'Forbidden'});
    }
    if (config) {
      try {
        await TelegramConnection.handleUpdate(config, req.body);
      } catch (error) {
        signale.warn('Telegram webhook update failed', error instanceof Error ? error.name : 'unknown');
      }
    }
    return res.status(204).end();
  }
}
