/**
 * One delivery of an outgoing webhook (TryPost `DispatchWebhook`): the stored envelope is signed and posted to the vetted
 * address with a 10 second timeout, redirects are not followed and only the first 2000 bytes of the answer are kept. The
 * queue retries a failed delivery 3 times, 60 seconds apart; when the last try fails the webhook counts one more failure
 * in a row and, at five, pauses and tells the workspace owner.
 */
import {WebhookPausedEmail} from '@plunk/email';
import React from 'react';

import {DASHBOARD_URI} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {mailPlatformUser} from '../publishing/PostNotifications.js';
import {guardedPost} from './SafeHttp.js';
import {openSecret, PAUSE_AFTER_FAILURES, RESPONSE_BODY_BYTES, signature} from './WebhookService.js';

export const webhookPageUrl = (webhookId: string): string => `${DASHBOARD_URI}/settings?tab=developer&webhook=${webhookId}`;

/** Posts the stored envelope. Throws when the attempt failed, so the queue schedules the next one. */
export async function deliverWebhook(logId: string, options: {force?: boolean; attempt: number}): Promise<void> {
  const log = await prisma.outboundWebhookLog.findUnique({where: {id: logId}, include: {webhook: true}});
  if (!log) return;
  const webhook = log.webhook;
  if (!options.force && webhook.status !== 'enabled') return;

  const body = JSON.stringify(log.payload ?? {});
  await prisma.outboundWebhookLog.update({where: {id: log.id}, data: {attempts: options.attempt, failedAt: null, responseStatus: null, responseBody: null, deliveredAt: null}});

  let response;
  try {
    response = await guardedPost(webhook.endpoint, body, {'X-Webhook-Signature': signature(body, openSecret(webhook.signingSecret))}, {timeoutMs: 10_000, maxBytes: RESPONSE_BODY_BYTES});
  } catch (error) {
    await prisma.outboundWebhookLog.update({where: {id: log.id}, data: {failedAt: new Date(), responseBody: error instanceof Error ? error.message.slice(0, RESPONSE_BODY_BYTES) : 'Delivery failed'}});
    throw error;
  }

  if (response.status >= 200 && response.status < 300) {
    await prisma.outboundWebhookLog.update({where: {id: log.id}, data: {responseStatus: response.status, responseBody: response.body, deliveredAt: new Date()}});
    // A late success of a replay never touches the counter of a webhook that is not running.
    await prisma.outboundWebhook.update({where: {id: webhook.id}, data: {lastSentAt: new Date(), consecutiveFailures: 0}});
    return;
  }
  await prisma.outboundWebhookLog.update({where: {id: log.id}, data: {responseStatus: response.status, responseBody: response.body, failedAt: new Date()}});
  throw new Error(`Webhook delivery failed with status: ${response.status}`);
}

/** `DispatchWebhook::failed`: the tries are used up. Counts the failure, and pauses and e-mails the owner at five in a row. */
export async function recordFailure(webhookId: string): Promise<'ignored' | 'counted' | 'paused'> {
  const webhook = await prisma.outboundWebhook.findUnique({where: {id: webhookId}});
  if (!webhook || webhook.status !== 'enabled') return 'ignored';
  const updated = await prisma.outboundWebhook.update({where: {id: webhookId}, data: {consecutiveFailures: {increment: 1}}});
  if (updated.consecutiveFailures < PAUSE_AFTER_FAILURES) return 'counted';
  await prisma.outboundWebhook.update({where: {id: webhookId}, data: {status: 'paused', pausedAt: new Date()}});
  const owners = await prisma.membership.findMany({where: {workspaceId: webhook.workspaceId, role: 'OWNER'}, select: {user: {select: {email: true}}}});
  for (const {user} of owners) {
    if (user.email) await mailPlatformUser(user.email, `Webhook paused: ${webhook.endpoint}`, React.createElement(WebhookPausedEmail, {workspaceId: webhook.workspaceId, endpoint: webhook.endpoint, url: webhookPageUrl(webhook.id)}));
  }
  return 'paused';
}
