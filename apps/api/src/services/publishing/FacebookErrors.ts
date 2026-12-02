import {NetworkPublishError, type SocialPublishErrorInit} from './PublishErrors.js';

/** A refusal of Facebook's API; the error table (`INV`) and the mapper are filled in by the Facebook block. */
export class FacebookPublishError extends NetworkPublishError {
  constructor(init: SocialPublishErrorInit) {
    super(init, 'facebook');
  }
}
