/**
 * MCP tools for outgoing webhooks and API keys (stage 6, blocks F and E; TryPost `Webhook\*` and `ApiKey\*` tools). The signed-in key must belong to an
 * admin of the workspace: the API answers 403 otherwise, and the message reaches the agent.
 */

import * as z from 'zod';

import type {PlunkClient} from '../client.js';

import {jsonResult, paginationHint, register, runTool, textResult, type ToolContext} from './shared.js';

const READ_ONLY = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false} as const;
const WRITE = {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true} as const;
const IDEMPOTENT_WRITE = {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true} as const;
const DESTRUCTIVE = {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false} as const;

export const WEBHOOK_EVENT_NAMES = ['post.created', 'post.scheduled', 'post.unscheduled', 'post.published', 'post.deleted_on_network', 'post.restored', 'post.failed', 'post.deleted'] as const;
const events = z.array(z.enum(WEBHOOK_EVENT_NAMES)).min(1).describe('Events to receive. There is no wildcard: list each one.');
const cursor = z.string().optional().describe('`nextCursor` of the previous page.');
const limit = z.number().int().min(1).max(100).optional().describe('Items per page (default 25).');

export function registerSocialWebhooksTools(ctx: ToolContext, client: PlunkClient): void {
  register(
    ctx,
    'plunk_list_webhooks',
    {
      title: 'List webhooks',
      description: [
        '**Purpose:** List the outgoing webhooks of the workspace, newest first, with their events, status (`enabled`, `disabled`, `paused`) and failures in a row.',
        '**NOT for:** The delivery history (use `plunk_list_webhook_logs`). The signing secret is not in the list; `plunk_get_webhook` shows it.',
        '**Key trigger phrases:** "which webhooks do I have", "is my webhook paused"',
      ].join('\n'),
      inputSchema: z.object({cursor, limit}),
      annotations: READ_ONLY,
    },
    async input =>
      runTool(async () => {
        const page = await client.request<{data: unknown[]; nextCursor: string | null}>({path: '/social/webhooks', query: {cursor: input.cursor, limit: input.limit}});
        return {...jsonResult(`${page.data.length} webhook(s).${paginationHint(page.nextCursor !== null, page.nextCursor)}`, page)};
      }),
  );

  register(
    ctx,
    'plunk_get_webhook',
    {
      title: 'Get a webhook',
      description: '**Purpose:** One webhook with its signing secret (`whsec_...`), used to verify the `X-Webhook-Signature` header (HMAC-SHA256 of the JSON body).\n**NOT for:** Deliveries (use `plunk_list_webhook_logs`).',
      inputSchema: z.object({webhookId: z.string()}),
      annotations: READ_ONLY,
    },
    async input => runTool(async () => jsonResult('Webhook.', (await client.request<{data: unknown}>({path: `/social/webhooks/${encodeURIComponent(input.webhookId)}`})).data)),
  );

  register(
    ctx,
    'plunk_create_webhook',
    {
      title: 'Create a webhook',
      description: [
        '**Purpose:** Create an outgoing webhook: Plunk sends a signed POST (`{id, type, data, created_at}`, header `X-Webhook-Signature`) to the endpoint when the chosen post events happen.',
        '**Returns:** The webhook with its `signing_secret`. The endpoint is not called on create (use `plunk_send_webhook_test`). Private addresses are refused.',
        'Deliveries are tried 3 times; after 5 failed deliveries in a row the webhook is paused and the owner is told.',
      ].join('\n'),
      inputSchema: z.object({endpoint: z.string().url().max(255).describe('https URL that receives the events.'), events}),
      annotations: WRITE,
    },
    async input => runTool(async () => jsonResult('Webhook created. Keep the signing secret.', (await client.request<{data: unknown}>({method: 'POST', path: '/social/webhooks', body: input})).data)),
  );

  register(
    ctx,
    'plunk_update_webhook',
    {
      title: 'Update a webhook',
      description: '**Purpose:** Change the endpoint, the events or the status (`enabled` or `disabled`; a paused webhook is re-enabled with `enabled`, which resets its failures).',
      inputSchema: z.object({webhookId: z.string(), endpoint: z.string().url().max(255).optional(), events: events.optional(), status: z.enum(['enabled', 'disabled']).optional()}),
      annotations: IDEMPOTENT_WRITE,
    },
    async ({webhookId, ...body}) => runTool(async () => jsonResult('Webhook updated.', (await client.request<{data: unknown}>({method: 'PUT', path: `/social/webhooks/${encodeURIComponent(webhookId)}`, body})).data)),
  );

  register(
    ctx,
    'plunk_delete_webhook',
    {title: 'Delete a webhook', description: '**Purpose:** Delete a webhook and its delivery log. Events are no longer sent to the endpoint.', inputSchema: z.object({webhookId: z.string()}), annotations: DESTRUCTIVE},
    async input =>
      runTool(async () => {
        await client.request({method: 'DELETE', path: `/social/webhooks/${encodeURIComponent(input.webhookId)}`});
        return textResult('Webhook deleted.');
      }),
  );

  register(
    ctx,
    'plunk_send_webhook_test',
    {
      title: 'Send a test event',
      description: '**Purpose:** Send a signed `webhook.test` event (empty `data`) to the endpoint now. Fails with the reason when the endpoint is unreachable, not allowed or answers outside 2xx.',
      inputSchema: z.object({webhookId: z.string()}),
      annotations: WRITE,
    },
    async input =>
      runTool(async () => {
        await client.request({method: 'POST', path: `/social/webhooks/${encodeURIComponent(input.webhookId)}/send-test`});
        return textResult('Test event delivered.');
      }),
  );

  register(
    ctx,
    'plunk_rotate_webhook_secret',
    {
      title: 'Rotate the signing secret',
      description: '**Purpose:** Generate a new signing secret. The old one stops working at once, so the endpoint must be updated. Returns the new secret.',
      inputSchema: z.object({webhookId: z.string()}),
      annotations: DESTRUCTIVE,
    },
    async input => runTool(async () => jsonResult('Signing secret rotated.', (await client.request<{data: unknown}>({method: 'POST', path: `/social/webhooks/${encodeURIComponent(input.webhookId)}/rotate-secret`})).data)),
  );

  register(
    ctx,
    'plunk_list_webhook_logs',
    {
      title: 'List webhook deliveries',
      description: '**Purpose:** The deliveries of a webhook, newest first, with payload, response status, response body (first 2000 bytes) and attempts. Kept 7 days.',
      inputSchema: z.object({webhookId: z.string(), cursor, limit}),
      annotations: READ_ONLY,
    },
    async ({webhookId, ...query}) =>
      runTool(async () => {
        const page = await client.request<{data: unknown[]; nextCursor: string | null}>({path: `/social/webhooks/${encodeURIComponent(webhookId)}/logs`, query});
        return jsonResult(`${page.data.length} delivery log(s).${paginationHint(page.nextCursor !== null, page.nextCursor)}`, page);
      }),
  );

  register(
    ctx,
    'plunk_replay_webhook_log',
    {
      title: 'Replay a webhook delivery',
      description: '**Purpose:** Send a logged event again, even if the webhook is paused or disabled. The new delivery has a new `id`.',
      inputSchema: z.object({webhookId: z.string(), logId: z.string()}),
      annotations: WRITE,
    },
    async input =>
      runTool(async () => {
        await client.request({method: 'POST', path: `/social/webhooks/${encodeURIComponent(input.webhookId)}/logs/${encodeURIComponent(input.logId)}/replay`});
        return textResult('Delivery queued again.');
      }),
  );

  register(
    ctx,
    'plunk_list_api_keys',
    {
      title: 'List API keys',
      description: '**Purpose:** The user API keys (`ak_...`) of the workspace: name, prefix, status (`active`, `expiring_soon`, `expired`), last use and expiry. The key text is never shown again after it was created.',
      inputSchema: z.object({cursor, limit}),
      annotations: READ_ONLY,
    },
    async input => runTool(async () => jsonResult('API keys.', await client.request({path: '/api-keys', query: {cursor: input.cursor, limit: input.limit}}))),
  );

  register(
    ctx,
    'plunk_delete_api_key',
    {title: 'Revoke an API key', description: '**Purpose:** Revoke an API key. It stops working at once. Create new keys in the dashboard (Settings, Developer).', inputSchema: z.object({apiKeyId: z.string()}), annotations: DESTRUCTIVE},
    async input =>
      runTool(async () => {
        await client.request({method: 'DELETE', path: `/api-keys/${encodeURIComponent(input.apiKeyId)}`});
        return textResult('API key revoked.');
      }),
  );
}
