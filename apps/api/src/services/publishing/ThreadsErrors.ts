import {NetworkPublishError, type SocialPublishErrorInit} from './PublishErrors.js';

/** A refusal of Threads's API; the error table (`INV`) and the mapper are filled in by the Threads block. */
export class ThreadsPublishError extends NetworkPublishError {
  constructor(init: SocialPublishErrorInit) {
    super(init, 'threads');
  }
}
