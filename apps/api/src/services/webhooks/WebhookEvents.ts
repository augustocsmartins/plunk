/**
 * Connects the post events to the webhooks (TryPost listeners `SendPostCreatedWebhook`, `SendPostStatusWebhook`,
 * `SendPostDeletedWebhook`, `SendPostNetworkPresenceWebhook`): a post event is sent to every enabled webhook of the workspace
 * that listens to it, with the post as `data`. A deleted post is gone when the event arrives, so its `data` carries only the
 * ids that were emitted.
 */
import type {PostEventPayload} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {PostEvents} from '../posts/PostEvents.js';
import {dispatchEvent, postPayload} from './WebhookService.js';

export async function sendPostEvent(event: PostEventPayload): Promise<number> {
  // One cheap read first: most workspaces have no webhook, and then nothing else is loaded.
  const any = await prisma.outboundWebhook.count({where: {workspaceId: event.workspaceId, status: 'enabled'}});
  if (any === 0) return 0;
  const data = (event.type === 'post.deleted' ? null : await postPayload(event.postId)) ?? {id: event.postId, workspace_id: event.workspaceId, social_account_id: event.socialAccountId};
  return dispatchEvent(event.workspaceId, event.type, data);
}

let unsubscribe: (() => void) | null = null;

/** Idempotent: the API process and the worker both emit post events. */
export function registerWebhookEvents(): void {
  if (unsubscribe) return;
  unsubscribe = PostEvents.subscribe(async event => void (await sendPostEvent(event)));
}

/** Forgets the registration (tests, which clear the bus). */
export function resetWebhookEvents(): void {
  unsubscribe?.();
  unsubscribe = null;
}
