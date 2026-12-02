import {NetworkPublishError, type SocialPublishErrorInit} from './PublishErrors.js';

/** A refusal of YouTube's API; the error table (`INV`) and the mapper are filled in by the YouTube block. */
export class YouTubePublishError extends NetworkPublishError {
  constructor(init: SocialPublishErrorInit) {
    super(init, 'youtube');
  }
}
