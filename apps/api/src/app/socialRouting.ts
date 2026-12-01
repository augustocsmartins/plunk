import {FacebookOAuth} from '../controllers/FacebookOAuth.js';
import type {Application} from 'express';

import {InstagramInbox} from '../controllers/InstagramInbox.js';
import {TrackedLinks} from '../controllers/TrackedLinks.js';
import {InstagramOAuth} from '../controllers/InstagramOAuth.js';
import {META_WEBHOOK_PATH, MetaWebhooks, metaWebhookRawParser} from '../controllers/MetaWebhooks.js';
import {SocialChannels} from '../controllers/SocialChannels.js';
import {PinterestOAuth} from '../controllers/PinterestOAuth.js';
import {ThreadsOAuth} from '../controllers/ThreadsOAuth.js';
import {TikTokOAuth} from '../controllers/TikTokOAuth.js';
import {YouTubeOAuth} from '../controllers/YouTubeOAuth.js';
import {WorkflowVersionService} from '../services/WorkflowVersionService.js';
import type {WorkflowPublishHook} from '../services/WorkflowVersionService.js';
import {createInstagramTrackedLinks} from '../services/social/InstagramTrackedLinkService.js';
import {registerAccessLogTokens} from '../utils/accessLog.js';

/** Must run before the global json() parser: the Meta signature covers the original bytes. */
export function mountMetaWebhookParser(app: Application): void {
  app.use(META_WEBHOOK_PATH, metaWebhookRawParser);
}

export function socialControllers() {
  return [new SocialChannels(), new FacebookOAuth(), new PinterestOAuth(), new ThreadsOAuth(), new TikTokOAuth(), new YouTubeOAuth(), new InstagramOAuth(), new MetaWebhooks(), new InstagramInbox(), new TrackedLinks()];
}

export {registerAccessLogTokens};

/** Binds the tracked links of a new Instagram version inside its publish transaction (a throw rolls the publish back). */
export const createTrackedLinksOnPublish: WorkflowPublishHook = async (tx, c) => {
  await createInstagramTrackedLinks(tx, {
    workspaceId: c.workspaceId,
    workflowId: c.workflowId,
    workflowVersionId: c.versionId,
    socialAccountId: c.socialAccountId,
    links: c.links,
  });
};

/** Idempotent (the service ignores a hook it already holds). Call once during app start. */
export function registerSocialPublishHooks(): void {
  WorkflowVersionService.registerPublishHook(createTrackedLinksOnPublish);
}
