import {NetworkPublishError, type SocialPublishErrorInit} from './PublishErrors.js';

/** A refusal of Telegram's API; the error table (`INV`) and the mapper are filled in by the Telegram block. */
export class TelegramPublishError extends NetworkPublishError {
  constructor(init: SocialPublishErrorInit) {
    super(init, 'telegram');
  }
}
