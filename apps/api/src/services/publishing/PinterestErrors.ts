import {NetworkPublishError, type SocialPublishErrorInit} from './PublishErrors.js';

/** A refusal of Pinterest's API; the error table (`INV`) and the mapper are filled in by the Pinterest block. */
export class PinterestPublishError extends NetworkPublishError {
  constructor(init: SocialPublishErrorInit) {
    super(init, 'pinterest');
  }
}
