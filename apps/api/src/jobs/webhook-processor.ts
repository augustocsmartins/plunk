/** The `webhooks` queue: deliveries (3 tries, 60 s apart) and the daily sweep of logs older than 7 days. */
import type {Job} from 'bullmq';
import signale from 'signale';

import {prisma} from '../database/prisma.js';
import {deliverWebhook, recordFailure} from '../services/webhooks/DeliverWebhook.js';
import {pruneLogs} from '../services/webhooks/WebhookService.js';
import {registerStage6Handler} from './stage6-processors.js';

let registered = false;

export async function runDelivery(job: Pick<Job, 'data' | 'attemptsMade' | 'opts'>): Promise<void> {
  const {webhookLogId, force} = job.data as {webhookLogId: string; force?: boolean};
  try {
    await deliverWebhook(webhookLogId, {force, attempt: job.attemptsMade + 1});
  } catch (error) {
    if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
      const log = await prisma.outboundWebhookLog.findUnique({where: {id: webhookLogId}, select: {webhookId: true}});
      if (log) await recordFailure(log.webhookId);
    }
    throw error;
  }
}

export function registerWebhookHandlers(): void {
  if (registered) return;
  registered = true;
  registerStage6Handler('webhooks', 'deliver', job => runDelivery(job));
  registerStage6Handler('webhooks', 'retention-sweep', async () => {
    const removed = await pruneLogs();
    if (removed > 0) signale.info(`[WEBHOOKS] Removed ${removed} old delivery logs`);
  });
}

export function resetWebhookHandlers(): void {
  registered = false;
}
