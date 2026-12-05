import {ApiKeys} from '../controllers/ApiKeys.js';
import {InAppNotifications} from '../controllers/InAppNotifications.js';
import {SocialApi} from '../controllers/SocialApi.js';
import {AutomationStats} from '../controllers/AutomationStats.js';
import {SocialRepurposes} from '../controllers/SocialRepurposes.js';
import {SocialRss} from '../controllers/SocialRss.js';
import {SocialWebhooks} from '../controllers/SocialWebhooks.js';
import {SocialInsights} from '../controllers/SocialInsights.js';
import {SocialAiApi} from '../controllers/SocialAiApi.js';
import {SocialInsightsApi} from '../controllers/SocialInsightsApi.js';
import {PublicReports} from '../controllers/PublicReports.js';
import {FacebookOAuth} from '../controllers/FacebookOAuth.js';
import {json, type Application} from 'express';

import {InstagramInbox} from '../controllers/InstagramInbox.js';
import {TrackedLinks} from '../controllers/TrackedLinks.js';
import {InstagramOAuth} from '../controllers/InstagramOAuth.js';
import {META_WEBHOOK_PATH, MetaWebhooks, metaWebhookRawParser} from '../controllers/MetaWebhooks.js';
import {SocialChannels} from '../controllers/SocialChannels.js';
import {PinterestOAuth} from '../controllers/PinterestOAuth.js';
import {TELEGRAM_WEBHOOK_BODY_LIMIT, TelegramWebhooks} from '../controllers/TelegramWebhooks.js';
import {ThreadsOAuth} from '../controllers/ThreadsOAuth.js';
import {TikTokOAuth} from '../controllers/TikTokOAuth.js';
import {YouTubeOAuth} from '../controllers/YouTubeOAuth.js';
import {TELEGRAM_WEBHOOK_PATH} from '../services/social/TelegramConnection.js';
import {WorkflowVersionService} from '../services/WorkflowVersionService.js';
import type {WorkflowPublishHook} from '../services/WorkflowVersionService.js';
import {createInstagramTrackedLinks} from '../services/social/InstagramTrackedLinkService.js';
import {registerAccessLogTokens} from '../utils/accessLog.js';

/** Must run before the global json() parser: the Meta signature covers the original bytes. */
export function mountMetaWebhookParser(app: Application): void {
  app.use(META_WEBHOOK_PATH, metaWebhookRawParser);
  // Telegram posts small JSON updates; a tight limit keeps the open endpoint cheap before the global parser.
  app.use(TELEGRAM_WEBHOOK_PATH, json({limit: TELEGRAM_WEBHOOK_BODY_LIMIT}));
}

export function socialControllers() {
  return [new SocialChannels(), new FacebookOAuth(), new PinterestOAuth(), new ThreadsOAuth(), new TikTokOAuth(), new YouTubeOAuth(), new InstagramOAuth(), new MetaWebhooks(), new TelegramWebhooks(), new InstagramInbox(), new TrackedLinks(), new AutomationStats(), new SocialInsights(), new SocialInsightsApi(), new SocialAiApi(), new PublicReports(), new ApiKeys(), new SocialWebhooks(), new SocialRss(), new SocialRepurposes(), new InAppNotifications(), new SocialApi()];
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
