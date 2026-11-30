import type {Application} from 'express';

import {InstagramOAuth} from '../controllers/InstagramOAuth.js';
import {META_WEBHOOK_PATH, MetaWebhooks, metaWebhookRawParser} from '../controllers/MetaWebhooks.js';
import {SocialChannels} from '../controllers/SocialChannels.js';
import {registerAccessLogTokens} from '../utils/accessLog.js';

/** Must run before the global json() parser: the Meta signature covers the original bytes. */
export function mountMetaWebhookParser(app: Application): void {
  app.use(META_WEBHOOK_PATH, metaWebhookRawParser);
}

export function socialControllers() {
  return [new SocialChannels(), new InstagramOAuth(), new MetaWebhooks()];
}

export {registerAccessLogTokens};
