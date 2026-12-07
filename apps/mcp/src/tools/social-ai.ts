/**
 * MCP tools of the AI functions (stage 6, blocks H and J; design 5.2): a reading of the numbers of a period, a caption fitted to a
 * network, and the writing helpers of the composer, ideas, e-mail, WhatsApp and automations. The inbox reply suggestion is not here: the person attending triggers it. They only suggest: nothing is saved or published, so a person confirms before anything is used. Without an AI key on the server the API
 * answers "AI is not configured on this server." like every other AI function.
 */

import * as z from 'zod';

import type {PlunkClient} from '../client.js';

import {jsonResult, register, runTool, type ToolContext} from './shared.js';

const SUGGEST = {readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true} as const;

/** The networks the API takes (the MCP does not depend on @plunk/shared). The API reads them trimmed and in any case; so is this check, which only spares a rate-limit slot on a typo. The value is sent as given. */
const NETWORKS = ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM'];
const isNetwork = (value: string): boolean => NETWORKS.includes(value.trim().toUpperCase());
const NETWORK_MESSAGE = `Must be one of ${NETWORKS.join(', ')} (any case).`;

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
        '**Returns:** `content`, the caption that fits. Without an AI key on the server it is still cut at a word and the answer has `ai: false`.',
        '',
        '**Key trigger phrases:** "shorten this caption for Threads", "make this fit TikTok"',
      ].join('\n'),
      inputSchema: z.object({
        caption: z.string().min(1).describe('The caption to fit.'),
        platform: z.string().refine(isNetwork, NETWORK_MESSAGE).describe('The network the caption goes to: INSTAGRAM, FACEBOOK, THREADS, TIKTOK, YOUTUBE, PINTEREST or TELEGRAM (any case).'),
        limit: z.number().int().min(1).nullish().describe('A tighter cap than the network\'s own, in characters.'),
      }),
      annotations: SUGGEST,
    },
    async input =>
      runTool(async () => {
        const data = (await client.request<{data: {ai?: boolean}}>({method: 'POST', path: '/social/ai/caption', body: input})).data;
        return jsonResult(data.ai === false ? 'Caption cut at a word without AI (the server has no AI key). Check it before you use it.' : 'Caption fitted. It is a suggestion: check it before you use it.', data);
      }),
  );

  const suggestion = (name: string, title: string, purpose: string, path: string, shape: z.ZodRawShape, returns: string, triggers: string): void =>
    register(
      ctx,
      name,
      {
        title,
        description: [`**Purpose:** ${purpose}`, '', '**Suggestion only:** nothing is saved, published or sent; a person confirms before anything is used. Contact data is never sent to the AI provider.', '', `**Returns:** ${returns} Fails when the server has no AI key or the workspace is disabled.`, '', `**Key trigger phrases:** ${triggers}`].join('\n'),
        inputSchema: z.object(shape),
        annotations: SUGGEST,
      },
      async input => runTool(async () => jsonResult('AI suggestion. It is a suggestion: check it before you use it.', (await client.request<{data: unknown}>({method: 'POST', path, body: input})).data)),
    );
  const locale = z.string().nullish().describe('Language to write in, e.g. `pt-BR`. Defaults to English.');
  const brief = z.string().nullish().describe('What to say.');
  const current = z.string().nullish().describe('An existing text to rewrite.');

  suggestion(
    'plunk_suggest_post_text',
    'Suggest post text with AI',
    'Write or rework a social post caption: generate it from a prompt, or rephrase, shorten, expand or change the tone of an existing one.',
    '/social/ai/assist',
    {
      mode: z.enum(['generate', 'regenerate', 'rephrase', 'shorten', 'expand', 'more_casual', 'more_formal']).describe('What to do. `generate` and `regenerate` need `prompt` (at least four words); the others need `current_content`.'),
      prompt: z.string().nullish().describe('What the post is about.'),
      current_content: z.string().nullish().describe('The caption to rework.'),
      previous_content: z.string().nullish().describe('With `regenerate`: the earlier suggestion to avoid repeating.'),
      platform: z.string().refine(value => value.trim() === '' || isNetwork(value), NETWORK_MESSAGE).nullish().describe('The network, to respect its limit: INSTAGRAM, FACEBOOK, THREADS, TIKTOK, YOUTUBE, PINTEREST or TELEGRAM (any case).'),
      content_type: z.string().nullish().describe('The post format, e.g. `post`, `reel`.'),
      social_account_id: z.string().nullish().describe('A channel id of the workspace; its network decides the limit.'),
      locale,
    },
    '`content`, the suggested caption.',
    '"write a caption about", "make this more casual", "expand this post"',
  );
  suggestion(
    'plunk_suggest_alt_text',
    'Suggest image alt text with AI',
    'Describe an image the workspace uploaded for a post or idea, as alt text for accessibility.',
    '/social/ai/alt-text',
    {media_id: z.string().min(1).describe('Id of an image of this workspace attached to a post or idea, or a temporary upload. Videos are refused.'), locale},
    '`alt_text`.',
    '"write alt text for this image"',
  );
  suggestion(
    'plunk_suggest_content_idea',
    'Suggest a content idea with AI',
    'One content idea (`title`, `body`) from a description of the business and its audience.',
    '/social/ai/ideas',
    {business: z.string().min(1).describe('What the business does.'), audience: z.string().min(1).describe('Who the content is for.'), notes: z.string().nullish().describe('Extra notes or themes.'), locale},
    '`title` and `body` of one idea. It is not stored as an idea.',
    '"give me a content idea", "what should I post"',
  );
  suggestion(
    'plunk_suggest_email_text',
    'Suggest e-mail text with AI',
    'Suggestions for an e-mail: subject lines (`subject`), a body (`body`) or rewritten versions (`variations`).',
    '/social/ai/email',
    {task: z.enum(['subject', 'body', 'variations']).describe('`subject` and `body` need `brief`; `variations` needs `current_content`.'), brief, current_content: current, locale},
    '`suggestions`, a list of texts.',
    '"write a subject line", "draft an e-mail about"',
  );
  suggestion(
    'plunk_suggest_whatsapp_text',
    'Suggest WhatsApp text with AI',
    'Suggestions for a WhatsApp message: opening lines (`subject`), a message (`body`) or rewritten versions (`variations`).',
    '/social/ai/whatsapp',
    {task: z.enum(['subject', 'body', 'variations']).describe('`subject` and `body` need `brief`; `variations` needs `current_content`.'), brief, current_content: current, locale},
    '`suggestions`, a list of texts.',
    '"write a WhatsApp message", "variations of this message"',
  );
  suggestion(
    'plunk_suggest_automation_replies',
    'Suggest automation DM and reply variations with AI',
    'Variations of the direct message or the public reply an Instagram comment automation sends, so sends do not look identical.',
    '/social/ai/automation-variations',
    {kind: z.enum(['dm', 'public_reply']).describe('The direct message or the public reply under the comment.'), brief, current_content: current, count: z.number().int().min(1).max(5).nullish().describe('How many variations, 1 to 5 (3 by default).'), locale},
    '`suggestions`, a list of texts.',
    '"vary this auto-reply", "write DM variations"',
  );
}
