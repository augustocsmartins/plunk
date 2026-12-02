import {NetworkPublishError, type SocialPublishErrorInit} from './PublishErrors.js';

/** A refusal of TikTok's API; the error table (`INV`) and the mapper are filled in by the TikTok block. */
export class TikTokPublishError extends NetworkPublishError {
  constructor(init: SocialPublishErrorInit) {
    super(init, 'tiktok');
  }
}
