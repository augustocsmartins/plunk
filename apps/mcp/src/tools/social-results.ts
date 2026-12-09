/**
 * MCP tools for the results of the social networks (stage 6, block D; TryPost `Analytics` tools). All are read-only: the workspace report,
 * a channel's insights, its best posts and one post's metrics. Telegram has no results; asking for it answers "not supported".
 */

import * as z from 'zod';

import type {PlunkClient} from '../client.js';

import {jsonResult, register, runTool, type ToolContext} from './shared.js';

const READ_ONLY = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true} as const;

const period = {
  range: z.enum(['7d', '30d', 'mtd', 'custom']).default('30d').describe('Period: the last 7 days, the last 30 days, the month so far, or `custom` with `start` and `end`.'),
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('First day (YYYY-MM-DD). Required when `range` is `custom`.'),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Last day (YYYY-MM-DD). Required when `range` is `custom`.'),
};

type PeriodInput = {range: string; start?: string; end?: string};
const periodQuery = (input: PeriodInput) => ({range: input.range, start: input.start, end: input.end});

export function registerSocialResultsTools(ctx: ToolContext, client: PlunkClient): void {
  register(
    ctx,
    'plunk_get_social_insights',
    {
      title: 'Get social network insights',
      description: [
        '**Purpose:** The results of the workspace\'s connected social networks for a period: posts, followers, reactions, comments,',
        'engagement rate, the top posts and a per-channel performance table, each compared with the period before.',
        '',
        '**NOT for:** Email analytics (use the email tools) or one channel in depth (use `plunk_get_channel_insights`).',
        '',
        '**Returns:** `summary` (figures with `current`, `previous` and `change` in percent; followers change is absolute), `performance` per channel,',
        '`topPosts`, `followers` and `channels` (ids to filter by). A period is the latest known numbers of the posts published in it, not the change',
        'within it. Telegram has no results.',
        '',
        '**Key trigger phrases:** "how are my posts doing", "social insights", "engagement last month"',
      ].join('\n'),
      inputSchema: z.object({
        ...period,
        channels: z.array(z.string()).optional().describe('Channel ids to include (see `channels` in the result). Omit for all.'),
        labels: z.array(z.string()).optional().describe('Only posts with one of these label ids.'),
        untagged: z.boolean().optional().describe('Also include posts without any label.'),
      }),
      annotations: READ_ONLY,
    },
    async input =>
      runTool(async () => {
        const data = await client.request<{data: unknown}>({
          path: '/analytics/social',
          query: {...periodQuery(input), channels: input.channels?.join(','), labels: input.labels?.join(','), untagged: input.untagged ? 1 : undefined},
        });
        return jsonResult('Social network insights.', data.data);
      }),
  );

  register(
    ctx,
    'plunk_get_channel_insights',
    {
      title: 'Get channel insights',
      description: [
        '**Purpose:** The results of one social channel: summary figures with the change against the period before, the metrics the network',
        'offers, and any permission the channel is missing.',
        '',
        '**NOT for:** The best posts of the channel (use `plunk_list_channel_publications`).',
        '',
        '**Returns:** `summary`, `available` metrics, `missingPermissions` (the channel must be reconnected to grant them) and `supported: false`',
        'for a network without results (Telegram).',
        '',
        '**Key trigger phrases:** "how is my Instagram account doing", "followers of this channel"',
      ].join('\n'),
      inputSchema: z.object({channelId: z.string().describe('Channel id (from `plunk_get_social_insights` `channels`).'), ...period}),
      annotations: READ_ONLY,
    },
    async input =>
      runTool(async () => {
        const data = await client.request<{data: unknown}>({path: `/analytics/social/channels/${encodeURIComponent(input.channelId)}`, query: periodQuery(input)});
        return jsonResult('Channel insights.', data.data);
      }),
  );

  register(
    ctx,
    'plunk_list_channel_publications',
    {
      title: 'List the best posts of a channel',
      description: [
        '**Purpose:** The best posts of one channel in a period, ranked by a metric (nulls last, then most recent), at most 50.',
        '',
        '**Returns:** Posts with their latest metrics and engagement rate.',
        '',
        '**Key trigger phrases:** "best posts", "which post got the most comments"',
      ].join('\n'),
      inputSchema: z.object({
        channelId: z.string().describe('Channel id.'),
        sort: z.enum(['reactions', 'comments', 'engagement_rate', 'views', 'impressions', 'shares', 'saves', 'reach']).default('reactions').describe('Metric to rank by.'),
        limit: z.number().int().min(1).max(50).default(10).describe('How many posts (at most 50).'),
        ...period,
      }),
      annotations: READ_ONLY,
    },
    async input =>
      runTool(async () => {
        const data = await client.request<{data: unknown}>({path: `/analytics/social/channels/${encodeURIComponent(input.channelId)}/publications`, query: {...periodQuery(input), sort: input.sort, limit: input.limit}});
        return jsonResult('Best posts of the channel.', data.data);
      }),
  );

  register(
    ctx,
    'plunk_get_post_metrics',
    {
      title: 'Get a post\'s metrics',
      description: [
        '**Purpose:** The latest metrics of one published post (accumulated since publication, read once a day for 30 days).',
        '',
        '**Returns:** `status` `available`, `pending` (not read yet) or `unavailable` with a `reason` (`platform_not_supported` for Telegram,',
        '`publication_deleted`), `collectedAt` and the `metrics`.',
        '',
        '**Key trigger phrases:** "how did this post do", "metrics of the post"',
      ].join('\n'),
      inputSchema: z.object({publicationId: z.string().describe('Publication id (`id` of a post in the insights results).')}),
      annotations: READ_ONLY,
    },
    async input =>
      runTool(async () => {
        const data = await client.request<{data: unknown}>({path: `/analytics/social/publications/${encodeURIComponent(input.publicationId)}`});
        return jsonResult('Post metrics.', data.data);
      }),
  );
}
