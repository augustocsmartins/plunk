/**
 * MCP tools of repurpose (stage 6, block G; TryPost `Repurpose\*` tools): create and manage the rules that replicate the videos published on an
 * Instagram or Facebook account onto other channels. The API answers every refusal (an account of another workspace, a transition the screen would
 * never offer, an account that is not connected) and its message reaches the agent.
 */

import * as z from 'zod';

import type {PlunkClient} from '../client.js';

import {jsonResult, paginationHint, register, runTool, textResult, type ToolContext} from './shared.js';

const READ_ONLY = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false} as const;
const WRITE = {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true} as const;
const IDEMPOTENT_WRITE = {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true} as const;
const DESTRUCTIVE = {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false} as const;

const cursor = z.string().optional().describe('`nextCursor` of the previous page.');
const limit = z.number().int().min(1).max(100).optional().describe('Items per page.');
const repurposeId = z.string().describe('Id of the repurpose.');
const sourceFormat = z.enum(['reel', 'video', 'story']).describe('What to watch on the source account: `reel`, `video` (a feed video) or `story`.');
const publishMode = z.enum(['publish', 'draft']).describe('`publish` schedules the copies now (or asks for approval when the member needs it); `draft` only creates drafts.');
const destination = z.object({
  social_account_id: z.string().describe('Id of the channel that receives the video (`plunk_list_channels`). It cannot be the source.'),
  content_type: z.string().describe('How the video is published there, e.g. `instagram_reel`, `facebook_reel`, `youtube_short`, `tiktok_video`. It must carry a video.'),
  meta: z.record(z.string(), z.unknown()).nullable().optional().describe('Network settings the destination needs to publish (a Pinterest `board_id`, TikTok privacy...). A draft may leave them out; activating needs them.'),
});

const path = (id: string, suffix = '') => `/social/repurposes/${encodeURIComponent(id)}${suffix}`;

export function registerSocialRepurposeTools(ctx: ToolContext, client: PlunkClient): void {
  register(
    ctx,
    'plunk_list_repurposes',
    {
      title: 'List repurposes',
      description: '**Purpose:** List the repurposes of the workspace, newest first, with status (`draft`, `active`, `paused`, `disabled`), source, watched format, destinations and the last error.\n**Key trigger phrases:** "which repurposes do I have", "what am I replicating"',
      inputSchema: z.object({cursor, limit}),
      annotations: READ_ONLY,
    },
    async input =>
      runTool(async () => {
        const page = await client.request<{data: unknown[]; nextCursor: string | null}>({path: '/social/repurposes', query: {cursor: input.cursor, limit: input.limit}});
        return jsonResult(`${page.data.length} repurpose(s).${paginationHint(page.nextCursor !== null, page.nextCursor)}`, page);
      }),
  );

  register(
    ctx,
    'plunk_get_repurpose',
    {
      title: 'Get a repurpose',
      description: '**Purpose:** One repurpose with its destinations (and their meta), status, why it stopped (`paused_reason`: `source_removed`, `source_unavailable`, `no_destinations`) and the last polling error.',
      inputSchema: z.object({repurposeId}),
      annotations: READ_ONLY,
    },
    async input => runTool(async () => jsonResult('Repurpose.', (await client.request<{data: unknown}>({path: path(input.repurposeId)})).data)),
  );

  register(
    ctx,
    'plunk_create_repurpose',
    {
      title: 'Create a repurpose',
      description: [
        '**Purpose:** Create a repurpose as a draft: the videos of the watched format that the source account publishes from the moment it is activated are copied to every destination.',
        '**Rules:** One repurpose per source account and format. The source must be an Instagram or Facebook account of the workspace. Activate it with `plunk_activate_repurpose` (needs at least one destination).',
      ].join('\n'),
      inputSchema: z.object({source_social_account_id: z.string().describe('Id of the account to watch.'), source_format: sourceFormat.optional(), publish_mode: publishMode.optional(), destinations: z.array(destination).optional()}),
      annotations: WRITE,
    },
    async input => runTool(async () => jsonResult('Repurpose created as a draft.', (await client.request<{data: unknown}>({method: 'POST', path: '/social/repurposes', body: input})).data)),
  );

  register(
    ctx,
    'plunk_update_repurpose',
    {
      title: 'Update a repurpose',
      description: '**Purpose:** Change the source, the watched format, the publishing mode or the destinations (the list replaces the old one). Changing the source or the format restarts from now. An active repurpose cannot be changed into one that could not run (no destination, missing meta, source not connected).',
      inputSchema: z.object({repurposeId, source_social_account_id: z.string().optional(), source_format: sourceFormat.optional(), publish_mode: publishMode.optional(), destinations: z.array(destination).optional()}),
      annotations: IDEMPOTENT_WRITE,
    },
    async ({repurposeId: id, ...body}) => runTool(async () => jsonResult('Repurpose updated.', (await client.request<{data: unknown}>({method: 'PUT', path: path(id), body})).data)),
  );

  for (const [action, title, purpose, annotations] of [
    ['activate', 'Activate a repurpose', 'Start a draft or turned off repurpose: only videos published from now on are copied. Refused without a destination, with a source that is not connected, or while a destination misses the meta it needs.', WRITE],
    ['pause', 'Pause a repurpose', 'Pause an active repurpose. The watermark is kept: resuming does not copy what was published meanwhile (nothing new is read while paused, and videos older than the resume are not copied).', WRITE],
    ['resume', 'Resume a repurpose', 'Resume a paused repurpose. Refused while the source is not connected or the repurpose cannot run. A pause the system made restarts from now.', WRITE],
    ['disable', 'Turn off a repurpose', 'Turn off an active or paused repurpose and clear its watermark: activating it again starts fresh.', WRITE],
  ] as const) {
    register(
      ctx,
      `plunk_${action}_repurpose`,
      {title, description: `**Purpose:** ${purpose}`, inputSchema: z.object({repurposeId}), annotations},
      async input => runTool(async () => jsonResult(`Repurpose ${action === 'disable' ? 'turned off' : `${action}d`}.`.replace('pauseed', 'paused').replace('resumeed', 'resumed'), (await client.request<{data: unknown}>({method: 'POST', path: path(input.repurposeId, `/${action}`)})).data)),
    );
  }

  register(
    ctx,
    'plunk_delete_repurpose',
    {
      title: 'Delete a repurpose',
      description: '**Purpose:** Delete a repurpose and its history of items. The posts it already created stay.',
      inputSchema: z.object({repurposeId}),
      annotations: DESTRUCTIVE,
    },
    async input =>
      runTool(async () => {
        await client.request({method: 'DELETE', path: path(input.repurposeId)});
        return textResult('Repurpose deleted.');
      }),
  );

  register(
    ctx,
    'plunk_list_repurpose_items',
    {
      title: 'List the videos a repurpose handled',
      description: '**Purpose:** The videos a repurpose found, newest first: `status` (`pending`, `processing`, `published`, `drafted`, `skipped`, `failed`), why one was skipped or failed (`reason`, `error`) and the status of each post it created.',
      inputSchema: z.object({repurposeId, cursor, limit}),
      annotations: READ_ONLY,
    },
    async ({repurposeId: id, ...query}) =>
      runTool(async () => {
        const page = await client.request<{data: unknown[]; nextCursor: string | null}>({path: path(id, '/items'), query});
        return jsonResult(`${page.data.length} item(s).${paginationHint(page.nextCursor !== null, page.nextCursor)}`, page);
      }),
  );

  register(
    ctx,
    'plunk_list_repurpose_source_formats',
    {
      title: 'List the formats a repurpose can watch',
      description: '**Purpose:** The formats a repurpose can watch on a source account (`reel`, `video`, `story`) and the networks that can be a source (Instagram, Facebook).',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () => runTool(async () => jsonResult('Source formats.', (await client.request<{data: unknown}>({path: '/social/repurposes/source-formats'})).data)),
  );
}
