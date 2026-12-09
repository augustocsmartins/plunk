/**
 * Unified Queue Worker
 * Starts all queue processors (email, campaign, scheduled, workflow, import, segment-count, domain-verification)
 *
 * This should be run as a separate process in production:
 * node dist/jobs/worker.js
 */

import {type Queue, Worker} from 'bullmq';
import signale from 'signale';

import {loadInstagramConfig} from '../app/instagramConfig.js';
import {
  createSocialMaintenanceQueue,
  createSocialMaintenanceWorker,
  createSocialWebhookQueue,
  syncSocialSchedulers,
} from '../services/social/SocialQueues.js';
import {createMediaQueue} from '../services/media/MediaFileQueue.js';
import {createMediaWorker, syncMediaScheduler} from './media-processor.js';
import {createMediaImportWorker} from './media-import-processor.js';
import {createPostControlWorker, createPostPublishWorker} from './post-publish-processor.js';
import {syncPostPublishSchedulers} from './post-publish-scheduler.js';
import {registerPostNotifications} from '../services/publishing/PostNotifications.js';
import {createPostControlQueue, createPostPublishQueue} from '../services/publishing/PostPublishQueue.js';
import {defaultPublisherRegistry} from '../services/publishing/PublisherRegistry.js';
import {createApiRequestCleanupWorker} from './api-request-cleanup-processor.js';
import {buildBackgroundIndexes} from './background-index-builder.js';
import {createIdempotencyKeyCleanupWorker} from './idempotency-key-cleanup-processor.js';
import {createBulkContactWorker} from './bulk-contact-processor.js';
import {createCampaignCancelCleanupWorker} from './campaign-cancel-cleanup-processor.js';
import {createCampaignWorker} from './campaign-processor.js';
import {createCardVerificationWorker} from './card-verification-processor.js';
import {createContactFieldsWorker} from './contact-fields-processor.js';
import {createCampaignStatsSweepWorker} from './campaign-stats-sweep-processor.js';
import {createScheduledEmailSweepWorker} from './scheduled-email-sweep-processor.js';
import {createSnoozeSweepWorker} from './snooze-sweep-processor.js';
import {createCardVerificationSweepWorker} from './card-verification-sweep-processor.js';
import {createDomainVerificationWorker} from './domain-verification-processor.js';
import {createEmailBodyCleanupWorker} from './email-body-cleanup-processor.js';
import {createEmailWorker} from './email-processor.js';
import {createInstagramReconciliationQueue, createInstagramReconciliationWorker} from './instagram-reconciliation.js';
import {createInstagramSendQueue, createInstagramSendWorker} from './instagram-send-processor.js';
import {createImportWorker} from './import-processor.js';
import {createMeterWorker} from './meter-processor.js';
import {createScheduledCampaignWorker} from './scheduled-processor.js';
import {createSegmentCountWorker} from './segment-count-processor.js';
import {createSocialWebhookWorker} from './social-webhook-processor.js';
import {createWhatsAppWorker} from './whatsapp-processor.js';
import {registerAnalyticsHandlers} from './analytics-processor.js';
import {registerRssHandlers} from './rss-processor.js';
import {registerRepurposeHandlers} from './repurpose-processor.js';
import {registerWebhookEvents} from '../services/webhooks/WebhookEvents.js';
import {registerNotificationHandlers} from './notification-processor.js';
import {registerWebhookHandlers} from './webhook-processor.js';
import {createStage6Workers} from './stage6-processors.js';
import {createWorkflowWorker} from './workflow-processor-queue.js';

const workers: {name: string; worker: Worker}[] = [];
const queues: Queue[] = [];
let stopping = false;

async function startWorkers() {
  signale.info('[WORKER] Starting queue workers...');

  try {
    // Start email worker
    const emailWorker = await createEmailWorker();
    workers.push({name: 'email', worker: emailWorker});
    signale.success('[WORKER] Email worker started');

    // Start campaign worker
    const campaignWorker = createCampaignWorker();
    workers.push({name: 'campaign', worker: campaignWorker});
    signale.success('[WORKER] Campaign worker started');

    // Start campaign cancel cleanup worker
    const campaignCancelCleanupWorker = createCampaignCancelCleanupWorker();
    workers.push({name: 'campaign-cancel-cleanup', worker: campaignCancelCleanupWorker});
    signale.success('[WORKER] Campaign cancel cleanup worker started');

    // Start campaign stats reconcile sweep worker
    const campaignStatsSweepWorker = createCampaignStatsSweepWorker();
    workers.push({name: 'campaign-stats-sweep', worker: campaignStatsSweepWorker});
    signale.success('[WORKER] Campaign stats sweep worker started');

    // Start snooze sweep worker
    const snoozeSweepWorker = createSnoozeSweepWorker();
    workers.push({name: 'snooze-sweep', worker: snoozeSweepWorker});
    signale.success('[WORKER] Snooze sweep worker started');

    // Start scheduled email sweep worker
    const scheduledEmailSweepWorker = createScheduledEmailSweepWorker();
    workers.push({name: 'scheduled-email-sweep', worker: scheduledEmailSweepWorker});
    signale.success('[WORKER] Scheduled email sweep worker started');

    // Start scheduled campaign worker
    const scheduledWorker = createScheduledCampaignWorker();
    workers.push({name: 'scheduled', worker: scheduledWorker});
    signale.success('[WORKER] Scheduled campaign worker started');

    // Start workflow worker
    const workflowWorker = createWorkflowWorker();
    workers.push({name: 'workflow', worker: workflowWorker});
    signale.success('[WORKER] Workflow worker started');

    // Start import worker
    const importWorker = createImportWorker();
    workers.push({name: 'import', worker: importWorker});
    signale.success('[WORKER] Import worker started');

    // Start bulk contact action worker
    const bulkContactWorker = createBulkContactWorker();
    workers.push({name: 'bulk-contact-actions', worker: bulkContactWorker});
    signale.success('[WORKER] Bulk contact action worker started');

    // Start segment count worker
    const segmentCountWorker = createSegmentCountWorker();
    workers.push({name: 'segment-count', worker: segmentCountWorker});
    signale.success('[WORKER] Segment count worker started');

    // Start contact fields worker
    const contactFieldsWorker = createContactFieldsWorker();
    workers.push({name: 'contact-fields', worker: contactFieldsWorker});
    signale.success('[WORKER] Contact fields worker started');

    // Start domain verification worker
    const domainVerificationWorker = createDomainVerificationWorker();
    workers.push({name: 'domain-verification', worker: domainVerificationWorker});
    signale.success('[WORKER] Domain verification worker started');

    // Start API request cleanup worker
    const apiRequestCleanupWorker = createApiRequestCleanupWorker();
    workers.push({name: 'api-request-cleanup', worker: apiRequestCleanupWorker});
    signale.success('[WORKER] API request cleanup worker started');

    // Start idempotency key cleanup worker
    const idempotencyKeyCleanupWorker = createIdempotencyKeyCleanupWorker();
    workers.push({name: 'idempotency-key-cleanup', worker: idempotencyKeyCleanupWorker});
    signale.success('[WORKER] Idempotency key cleanup worker started');

    // Start email body cleanup worker
    const emailBodyCleanupWorker = createEmailBodyCleanupWorker();
    workers.push({name: 'email-body-cleanup', worker: emailBodyCleanupWorker});
    signale.success('[WORKER] Email body cleanup worker started');

    // Start meter worker
    const meterWorker = createMeterWorker();
    workers.push({name: 'meter', worker: meterWorker});
    signale.success('[WORKER] Meter worker started');

    // Start card verification worker
    const cardVerificationWorker = createCardVerificationWorker();
    workers.push({name: 'card-verification', worker: cardVerificationWorker});
    signale.success('[WORKER] Card verification worker started');

    // Start card verification sweep worker
    const cardVerificationSweepWorker = createCardVerificationSweepWorker();
    workers.push({name: 'card-verification-sweep', worker: cardVerificationSweepWorker});
    signale.success('[WORKER] Card verification sweep worker started');

    // Start WhatsApp worker
    const whatsappWorker = createWhatsAppWorker();
    workers.push({name: 'whatsapp', worker: whatsappWorker});
    signale.success('[WORKER] WhatsApp worker started');

    // Media: file deletion after commit and the hourly prune of abandoned uploads
    workers.push({name: 'media', worker: createMediaWorker()});
    const mediaQueue = createMediaQueue();
    queues.push(mediaQueue);
    await syncMediaScheduler(mediaQueue);
    // Media sources: downloads of what the pickers hand over and the export of Canva designs
    workers.push({name: 'media-imports', worker: createMediaImportWorker()});

    // Publishing: one worker per network queue (`social-<network>`), the control worker (the minute sweep of due scheduled posts, the
    // stuck-post recovery, the upcoming-connection checks), and the schedulers of the control queue
    registerPostNotifications();
    workers.push({name: 'post-publish', worker: createPostPublishWorker()});
    const stageNetworks = defaultPublisherRegistry().configuredNetworks().filter(network => network !== 'INSTAGRAM');
    for (const network of stageNetworks) workers.push({name: `post-publish-${network.toLowerCase()}`, worker: createPostPublishWorker(undefined, network)});
    workers.push({name: 'post-control', worker: createPostControlWorker()});
    const postControlQueue = createPostControlQueue();
    const postPublishQueue = createPostPublishQueue();
    queues.push(postControlQueue, postPublishQueue);
    // The schedulers used to live on the Instagram queue: drop them there so a sweep never runs twice.
    await syncPostPublishSchedulers(postPublishQueue, false);
    await syncPostPublishSchedulers(postControlQueue, loadInstagramConfig() !== null || stageNetworks.length > 0);

    // Social channels: webhook fan-out, token maintenance and their fixed-id schedulers
    const socialWebhookWorker = createSocialWebhookWorker();
    workers.push({name: 'social-webhook', worker: socialWebhookWorker});
    const socialMaintenanceWorker = createSocialMaintenanceWorker();
    workers.push({name: 'social-account-maintenance', worker: socialMaintenanceWorker});
    const socialWebhookQueue = createSocialWebhookQueue();
    const socialMaintenanceQueue = createSocialMaintenanceQueue();
    const sendQueue = createInstagramSendQueue();
    const reconciliationQueue = createInstagramReconciliationQueue();
    queues.push(socialWebhookQueue, socialMaintenanceQueue, sendQueue, reconciliationQueue);
    const instagramEnabled = loadInstagramConfig() !== null;
    if (instagramEnabled) {
      workers.push({name: 'instagram-send', worker: createInstagramSendWorker(sendQueue)});
      workers.push({name: 'instagram-reconciliation', worker: createInstagramReconciliationWorker(reconciliationQueue)});
    }
    const syncSchedulers = () => syncSocialSchedulers(
      instagramEnabled, socialWebhookQueue, socialMaintenanceQueue, sendQueue, reconciliationQueue,
    );
    const redis = await socialWebhookQueue.client;
    redis.on('ready', () => {
      if (!stopping) void syncSchedulers().catch(error => signale.error('[WORKER] Social scheduler recovery failed:', error));
    });
    await syncSchedulers();
    signale.success('[WORKER] Social channel workers started');

    // Stage 6: results, RSS, repurpose, webhooks and notifications (each block registers its own handlers)
    registerAnalyticsHandlers();
    registerWebhookHandlers();
    registerRssHandlers();
    registerRepurposeHandlers();
    registerNotificationHandlers();
    registerWebhookEvents();
    workers.push(...createStage6Workers());

    signale.success('[WORKER] All workers started successfully');

    // Not awaited: index builds can take a long time and must not hold up job processing
    void buildBackgroundIndexes();
  } catch (error) {
    signale.error('[WORKER] Failed to start workers:', error);
    process.exit(1);
  }
}

async function stopWorkers() {
  if (stopping) return;
  stopping = true;
  signale.info('[WORKER] Stopping workers...');

  for (const {name, worker} of workers) {
    try {
      await worker.close();
      signale.info(`[WORKER] ${name} worker stopped`);
    } catch (error) {
      signale.error(`[WORKER] Error stopping ${name} worker:`, error);
    }
  }

  for (const queue of queues) {
    try {
      await queue.close();
    } catch (error) {
      signale.error(`[WORKER] Error closing queue ${queue.name}:`, error);
    }
  }

  signale.success('[WORKER] All workers stopped');
  process.exit(0);
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  signale.info('[WORKER] Received SIGINT, shutting down gracefully...');
  void stopWorkers();
});

process.on('SIGTERM', () => {
  signale.info('[WORKER] Received SIGTERM, shutting down gracefully...');
  void stopWorkers();
});

process.on('uncaughtException', error => {
  signale.error('[WORKER] Uncaught exception:', error);
  void stopWorkers();
});

process.on('unhandledRejection', (reason, promise) => {
  signale.error('[WORKER] Unhandled rejection at:', promise, 'reason:', reason);
  void stopWorkers();
});

// Start workers
void startWorkers();
