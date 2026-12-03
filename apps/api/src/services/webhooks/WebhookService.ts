/**
 * Outgoing webhooks of a workspace (TryPost `WebhookService`, `CreateWebhook`, `UpdateWebhook`, `RotateWebhookSecret`,
 * `ListWebhookLogs`, `ReplayWebhookLog`, `PruneWebhookLogs`). A post event becomes one log row and one job per matching
 * webhook; the job (`DeliverWebhook.ts`) posts the signed envelope. The signing secret is encrypted at rest when
 * `SOCIAL_TOKEN_ENCRYPTION_KEY` is set (TryPost's `encrypted` cast) and shown to the admin on create, show and rotate.
 */
import {createHmac, randomBytes, randomUUID} from 'node:crypto';

import type {OutboundWebhook, OutboundWebhookLog, Prisma} from '@plunk/db';
import {POST_EVENT_TYPES, type PostEventType, toPrismaJson, type WebhookJobData} from '@plunk/types';

import {WEBHOOK_LOG_RETENTION_DAYS} from '../../app/constants.js';
import {isSocialTokenEncryptionKey} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {NotFound, ValidationError} from '../../exceptions/index.js';
import {webhooksQueue} from '../Stage6Queues.js';
import {decryptSocialToken, encryptSocialToken} from '../social/socialTokenCrypto.js';
import {EndpointNotAllowed, guardedPost, vetEndpoint} from './SafeHttp.js';

export const WEBHOOK_EVENTS: readonly PostEventType[] = POST_EVENT_TYPES;
export const WEBHOOK_PAGE_SIZE = 25;
export const PAUSE_AFTER_FAILURES = 5;
export const RESPONSE_BODY_BYTES = 2000;
const ENCRYPTED = 'enc:';

export const generateSigningSecret = (): string => `whsec_${randomBytes(24).toString('base64url').slice(0, 32)}`;

/** HMAC-SHA256 of the exact JSON text sent, with the signing secret (`X-Webhook-Signature`). */
export const signature = (body: string, secret: string): string => createHmac('sha256', secret).update(body).digest('hex');

const encryptionKey = (): string | null => {
  const key = process.env.SOCIAL_TOKEN_ENCRYPTION_KEY?.trim();
  return key && isSocialTokenEncryptionKey(key) ? key : null;
};
const sealSecret = (secret: string): string => {
  const key = encryptionKey();
  return key ? `${ENCRYPTED}${encryptSocialToken(secret, key)}` : secret;
};
export const openSecret = (stored: string): string => {
  if (!stored.startsWith(ENCRYPTED)) return stored;
  const key = encryptionKey();
  if (!key) throw new Error('The signing secret is encrypted but no encryption key is configured');
  return decryptSocialToken(stored.slice(ENCRYPTED.length), key);
};

export type WebhookStatus = 'enabled' | 'disabled' | 'paused';

export interface WebhookDto {
  id: string;
  endpoint: string;
  events: string[];
  status: WebhookStatus;
  last_sent_at: string | null;
  paused_at: string | null;
  consecutive_failures: number;
  /** Only on create, show and rotate. */
  signing_secret?: string;
  created_at: string;
  updated_at: string;
}

export interface WebhookLogDto {
  id: string;
  event_type: string;
  payload: unknown;
  response_status: number | null;
  response_body: string | null;
  delivered_at: string | null;
  failed_at: string | null;
  attempts: number;
  created_at: string;
}

export function toWebhookDto(row: OutboundWebhook, withSecret = false): WebhookDto {
  return {
    id: row.id,
    endpoint: row.endpoint,
    events: Array.isArray(row.events) ? (row.events as string[]) : [],
    status: row.status as WebhookStatus,
    last_sent_at: row.lastSentAt?.toISOString() ?? null,
    paused_at: row.pausedAt?.toISOString() ?? null,
    consecutive_failures: row.consecutiveFailures,
    ...(withSecret ? {signing_secret: openSecret(row.signingSecret)} : {}),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export const toLogDto = (row: OutboundWebhookLog): WebhookLogDto => ({
  id: row.id,
  event_type: row.eventType,
  payload: row.payload,
  response_status: row.responseStatus,
  response_body: row.responseBody,
  delivered_at: row.deliveredAt?.toISOString() ?? null,
  failed_at: row.failedAt?.toISOString() ?? null,
  attempts: row.attempts,
  created_at: row.createdAt.toISOString(),
});

const fieldError = (field: string, message: string, code: string) => ({field, message, code});

export interface WebhookInput {
  endpoint?: string;
  events?: string[];
  status?: 'enabled' | 'disabled';
}

/** `WebhookRequestRules::store` / `update`: a URL up to 255 characters, at least one known event (no wildcard), and only `enabled` or `disabled` as status. */
export function validateWebhookInput(body: unknown, partial: boolean): WebhookInput {
  const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const errors: Array<{field: string; message: string; code: string}> = [];
  const out: WebhookInput = {};

  if (input.endpoint === undefined) {
    if (!partial) errors.push(fieldError('endpoint', 'The endpoint field is required.', 'validation.required'));
  } else if (typeof input.endpoint !== 'string' || input.endpoint.length > 255 || !URL.canParse(input.endpoint) || !/^https?:\/\//i.test(input.endpoint)) {
    errors.push(fieldError('endpoint', 'The endpoint must be a valid URL of at most 255 characters.', 'validation.url'));
  } else out.endpoint = input.endpoint;

  if (input.events === undefined) {
    if (!partial) errors.push(fieldError('events', 'The events field is required.', 'validation.required'));
  } else if (!Array.isArray(input.events) || input.events.length === 0) {
    errors.push(fieldError('events', 'Choose at least one event.', 'validation.min'));
  } else if (input.events.some(event => typeof event !== 'string' || !(WEBHOOK_EVENTS as readonly string[]).includes(event))) {
    errors.push(fieldError('events', 'One of the events is not valid.', 'validation.enum'));
  } else out.events = [...new Set(input.events as string[])];

  if (input.status !== undefined) {
    if (!partial) errors.push(fieldError('status', 'The status cannot be set on create.', 'validation.prohibited'));
    else if (input.status !== 'enabled' && input.status !== 'disabled') errors.push(fieldError('status', 'The status must be enabled or disabled.', 'validation.enum'));
    else out.status = input.status;
  }
  if (errors.length > 0) throw new ValidationError(errors, errors[0]!.message);
  return out;
}

/** Re-checks an endpoint against private addresses: a 422 on the `endpoint` field. */
export async function assertEndpointAllowed(endpoint: string): Promise<void> {
  try {
    await vetEndpoint(endpoint);
  } catch {
    throw new ValidationError([fieldError('endpoint', 'This endpoint is not allowed.', 'webhooks.endpoint_not_allowed')], 'This endpoint is not allowed.');
  }
}

export async function findWebhook(workspaceId: string, webhookId: string): Promise<OutboundWebhook> {
  const row = await prisma.outboundWebhook.findFirst({where: {id: webhookId, workspaceId}});
  if (!row) throw new NotFound('Webhook');
  return row;
}

export async function createWebhook(workspaceId: string, body: unknown): Promise<{webhook: OutboundWebhook; secret: string}> {
  const input = validateWebhookInput(body, false);
  await assertEndpointAllowed(input.endpoint!);
  const secret = generateSigningSecret();
  const webhook = await prisma.outboundWebhook.create({
    data: {workspaceId, endpoint: input.endpoint!, events: input.events!, status: 'enabled', signingSecret: sealSecret(secret)},
  });
  return {webhook, secret};
}

export async function updateWebhook(workspaceId: string, webhookId: string, body: unknown): Promise<OutboundWebhook> {
  const input = validateWebhookInput(body, true);
  const current = await findWebhook(workspaceId, webhookId);
  if (input.endpoint !== undefined && input.endpoint !== current.endpoint) await assertEndpointAllowed(input.endpoint);
  const data: Prisma.OutboundWebhookUpdateInput = {};
  if (input.endpoint !== undefined) data.endpoint = input.endpoint;
  if (input.events !== undefined) data.events = input.events;
  if (input.status !== undefined) {
    data.status = input.status;
    // Enabling a webhook that was not enabled starts it over; enabling one that is does not touch the counter.
    if (input.status === 'enabled' && current.status !== 'enabled') {
      data.consecutiveFailures = 0;
      data.pausedAt = null;
    }
  }
  return prisma.outboundWebhook.update({where: {id: current.id}, data});
}

export async function rotateSecret(workspaceId: string, webhookId: string): Promise<{webhook: OutboundWebhook; secret: string}> {
  const current = await findWebhook(workspaceId, webhookId);
  const secret = generateSigningSecret();
  return {webhook: await prisma.outboundWebhook.update({where: {id: current.id}, data: {signingSecret: sealSecret(secret)}}), secret};
}

export async function deleteWebhook(workspaceId: string, webhookId: string): Promise<void> {
  const current = await findWebhook(workspaceId, webhookId);
  await prisma.outboundWebhook.delete({where: {id: current.id}});
}

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

const encodeCursor = (createdAt: Date, id: string): string => Buffer.from(`${createdAt.toISOString()}|${id}`).toString('base64url');
function decodeCursor(cursor: string | undefined): {createdAt: Date; id: string} | null {
  if (!cursor) return null;
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const createdAt = new Date(at ?? '');
  return id && !Number.isNaN(createdAt.getTime()) ? {createdAt, id} : null;
}
const pageSize = (limit: unknown): number => (Number.isInteger(Number(limit)) && Number(limit) > 0 ? Math.min(Number(limit), 100) : WEBHOOK_PAGE_SIZE);

/** Newest first, by cursor on (created, id): no total is counted. */
export async function listWebhooks(workspaceId: string, query: {cursor?: string; limit?: unknown} = {}): Promise<Page<OutboundWebhook>> {
  const size = pageSize(query.limit);
  const at = decodeCursor(query.cursor);
  const rows = await prisma.outboundWebhook.findMany({
    where: {workspaceId, ...(at ? {OR: [{createdAt: {lt: at.createdAt}}, {createdAt: at.createdAt, id: {lt: at.id}}]} : {})},
    orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
    take: size + 1,
  });
  const items = rows.slice(0, size);
  const last = items.at(-1);
  return {items, nextCursor: rows.length > size && last ? encodeCursor(last.createdAt, last.id) : null};
}

export async function listLogs(workspaceId: string, webhookId: string, query: {cursor?: string; limit?: unknown} = {}): Promise<Page<OutboundWebhookLog>> {
  const webhook = await findWebhook(workspaceId, webhookId);
  const size = pageSize(query.limit);
  const at = decodeCursor(query.cursor);
  const rows = await prisma.outboundWebhookLog.findMany({
    where: {webhookId: webhook.id, ...(at ? {OR: [{createdAt: {lt: at.createdAt}}, {createdAt: at.createdAt, id: {lt: at.id}}]} : {})},
    orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
    take: size + 1,
  });
  const items = rows.slice(0, size);
  const last = items.at(-1);
  return {items, nextCursor: rows.length > size && last ? encodeCursor(last.createdAt, last.id) : null};
}

export interface Envelope {
  id: string;
  type: string;
  data: unknown;
  created_at: string;
}

async function enqueueDelivery(webhook: OutboundWebhook, type: string, data: unknown, force: boolean): Promise<string> {
  const id = randomUUID();
  const envelope: Envelope = {id, type, data, created_at: new Date().toISOString()};
  await prisma.outboundWebhookLog.create({data: {id, webhookId: webhook.id, eventType: type, payload: toPrismaJson(envelope)}});
  await webhooksQueue.add('deliver', {kind: 'deliver', webhookLogId: id, force} satisfies WebhookJobData, {jobId: `webhook-${id}`});
  return id;
}

/** One log and one job for every enabled webhook of the workspace that listens to the event (a wildcard matches nothing). */
export async function dispatchEvent(workspaceId: string, type: PostEventType, data: unknown): Promise<number> {
  const hooks = await prisma.outboundWebhook.findMany({where: {workspaceId, status: 'enabled'}});
  let queued = 0;
  for (const hook of hooks) {
    if (!Array.isArray(hook.events) || !(hook.events as string[]).includes(type)) continue;
    await enqueueDelivery(hook, type, data, false);
    queued += 1;
  }
  return queued;
}

/** `ReplayWebhookLog`: the same event sent again, delivered even if the webhook is not enabled; the envelope gets a new id. */
export async function replayLog(workspaceId: string, webhookId: string, logId: string): Promise<string> {
  const webhook = await findWebhook(workspaceId, webhookId);
  const log = await prisma.outboundWebhookLog.findFirst({where: {id: logId, webhookId: webhook.id}});
  if (!log) throw new NotFound('Webhook log');
  const envelope = (log.payload ?? {}) as Partial<Envelope>;
  return enqueueDelivery(webhook, log.eventType, envelope.data ?? {}, true);
}

/** `WebhookService::ping`: a signed `webhook.test` event, 5 seconds, any 2xx is success. A failure is a 422 on the endpoint. */
export async function sendTest(workspaceId: string, webhookId: string): Promise<void> {
  const webhook = await findWebhook(workspaceId, webhookId);
  const body = JSON.stringify({id: randomUUID(), type: 'webhook.test', data: {}, created_at: new Date().toISOString()});
  let status: number;
  try {
    status = (await guardedPost(webhook.endpoint, body, {'X-Webhook-Signature': signature(body, openSecret(webhook.signingSecret))}, {timeoutMs: 5000, maxBytes: 0})).status;
  } catch (error) {
    const message = error instanceof EndpointNotAllowed ? 'This endpoint is not allowed.' : 'The endpoint is not reachable.';
    throw new ValidationError([fieldError('endpoint', message, 'webhooks.endpoint')], message);
  }
  if (status < 200 || status >= 300) {
    const message = `The endpoint returned HTTP ${status}.`;
    throw new ValidationError([fieldError('endpoint', message, 'webhooks.endpoint_http_status')], message);
  }
}

/** The 7-day retention (`WEBHOOK_LOG_RETENTION_DAYS`): one delete on the `[createdAt]` index. */
export async function pruneLogs(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - WEBHOOK_LOG_RETENTION_DAYS * 86_400_000);
  return (await prisma.outboundWebhookLog.deleteMany({where: {createdAt: {lt: before}}})).count;
}

/** The `data` of a post event (`WebhookService::postPayload`). The author is `{id, name}`; Plunk users have no name, so the e-mail is the name. */
export async function postPayload(postId: string): Promise<Record<string, unknown> | null> {
  const post = await prisma.post.findUnique({
    where: {id: postId},
    include: {user: {select: {id: true, email: true}}, workspace: {select: {id: true, name: true}}, labels: {include: {label: {select: {id: true, name: true, color: true}}}}, socialAccount: {select: {id: true, platform: true, displayName: true, username: true, status: true}}},
  });
  if (!post) return null;
  const media = Array.isArray(post.media) ? (post.media as Array<Record<string, unknown>>) : [];
  return {
    id: post.id,
    workspace_id: post.workspaceId,
    user_id: post.userId,
    status: post.status,
    created_via: post.createdVia,
    content: post.content,
    scheduled_at: post.scheduledAt?.toISOString() ?? null,
    published_at: post.publishedAt?.toISOString() ?? null,
    created_at: post.createdAt.toISOString(),
    updated_at: post.updatedAt.toISOString(),
    author: post.user ? {id: post.user.id, name: post.user.email} : null,
    workspace: {id: post.workspace.id, name: post.workspace.name},
    labels: post.labels.map(link => ({id: link.label.id, name: link.label.name, color: link.label.color})),
    media: media.map(item => ({
      id: item.id ?? null,
      path: item.path ?? null,
      url: item.url ?? null,
      type: item.type ?? null,
      mime_type: item.mime_type ?? null,
      original_filename: item.original_filename ?? null,
      source: item.source ?? null,
      source_meta: item.source_meta ?? null,
      meta: item.meta ?? null,
    })),
    publish_status: post.publishStatus,
    social_account_id: post.socialAccountId,
    platform: post.platform,
    content_type: post.contentType,
    platform_post_id: post.platformPostId,
    platform_url: post.platformUrl,
    error_message: post.errorMessage,
    display_name: post.platformName,
    display_username: post.platformUsername,
    display_avatar: post.platformAvatar,
    meta: post.meta ?? {},
    social_account: post.socialAccount ? {id: post.socialAccount.id, platform: post.socialAccount.platform, display_name: post.socialAccount.displayName, username: post.socialAccount.username, status: post.socialAccount.status} : null,
  };
}
