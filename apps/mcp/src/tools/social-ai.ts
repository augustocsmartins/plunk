/**
 * MCP tools of the AI for results and captions (stage 6, block H; design 5.2): a reading of the numbers of a period and a caption fitted to a
 * network. They only suggest: nothing is saved or published, so a person confirms before anything is used. Without an AI key on the server the API
 * answers "AI is not configured on this server." like every other AI function.
 */

import * as z from 'zod';

import type {PlunkClient} from '../client.js';

import {jsonResult, register, runTool, type ToolContext} from './shared.js';

const SUGGEST = {readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true} as const;

export function registerSocialAiTools(ctx: ToolContext, client: PlunkClient): void {
  register(
    ctx,
    'plunk_summarize_social_results',
    {
      title: 'Summarize social results with AI',
      description: [
        '**Purpose:** An AI reading of how the workspace\'s social posts did in a period: what grew or fell against the period before, what worked best, and three content ideas that follow from it.',
        '',
        '**Privacy:** Only aggregated numbers and the top posts (their own caption) are sent to the AI provider, never names, handles, contacts or commenters.',
        '',
        '**NOT for:** The raw numbers (use `plunk_get_social_insights`). Nothing is saved: the ideas are suggestions for a person to confirm.',
        '',
        '**Returns:** `summary` (plain text) and `ideas` (`title`, `body`). Fails when there are no results in the period or the server has no AI key.',
        '',
        '**Key trigger phrases:** "summarize my results", "what should I post next based on how I did"',
      ].join('\n'),
      inputSchema: z.object({
        range: z.enum(['7d', '30d', 'mtd', 'custom']).default('30d').describe('Period: the last 7 days, the last 30 days, the month so far, or `custom` with `start` and `end`.'),
        start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('First day (YYYY-MM-DD). Required when `range` is `custom`.'),
        end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Last day (YYYY-MM-DD). Required when `range` is `custom`.'),
        channels: z.array(z.string()).optional().describe('Channel ids to include. Omit for all.'),
        labels: z.array(z.string()).optional().describe('Only posts with one of these label ids.'),
        untagged: z.boolean().optional().describe('Also include posts without any label.'),
        locale: z.string().optional().describe('Language to write in, e.g. `pt-BR`. Defaults to English.'),
      }),
      annotations: SUGGEST,
    },
    async input =>
      runTool(async () => {
        const data = await client.request<{data: unknown}>({
          method: 'POST',
          path: '/analytics/social/ai/summary',
          query: {range: input.range, start: input.start, end: input.end, channels: input.channels?.join(','), labels: input.labels?.join(','), untagged: input.untagged ? 1 : undefined},
          body: input.locale ? {locale: input.locale} : {},
        });
        return jsonResult('AI summary of the results. It is a suggestion: check it before you use it.', data.data);
      }),
  );

  register(
    ctx,
    'plunk_fit_caption',
    {
      title: 'Fit a caption to a network with AI',
      description: [
        '**Purpose:** Fit a caption to what a network accepts: returned untouched when it fits, else shortened by the AI keeping the hook and the call to action, else cut at a word. Instagram keeps its first five hashtags.',
        '',
        '**NOT for:** Writing a caption from scratch or saving it: nothing is stored, a person confirms the result before it is used.',
        '',
        '**Returns:** `content`, the caption that fits.',
        '',
        '**Key trigger phrases:** "shorten this caption for Threads", "make this fit TikTok"',
      ].join('\n'),
      inputSchema: z.object({
        caption: z.string().min(1).describe('The caption to fit.'),
        platform: z.enum(['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM']).describe('The network the caption goes to.'),
        limit: z.number().int().min(1).optional().describe('A tighter cap than the network\'s own, in characters.'),
      }),
      annotations: SUGGEST,
    },
    async input => runTool(async () => jsonResult('Caption fitted. It is a suggestion: check it before you use it.', (await client.request<{data: unknown}>({method: 'POST', path: '/social/ai/caption', body: input})).data)),
  );
}
