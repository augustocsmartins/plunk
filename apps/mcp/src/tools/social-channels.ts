/**
 * MCP tools for channels, the queue, labels, signatures and ideas (stage 6, block E; TryPost `SocialAccount\*`, `Label\*`, `Signature\*`, `Idea\*`,
 * `Platform\ListContentTypes` and `Workspace\GetWorkspace` tools). Connecting a channel (the sign-in on the network) stays in the dashboard.
 */

import * as z from 'zod';

import type {PlunkClient} from '../client.js';

import {cursor, DESTRUCTIVE, defineTool, enc, limit, READ_ONLY, UPDATE, WRITE} from './social-support.js';
import type {ToolContext} from './shared.js';

const channelId = z.string().describe('Channel id (`plunk_list_social_channels`).');
const search = z.string().max(100).optional().describe('Text to look for in the name.');

export function registerSocialChannelsTools(ctx: ToolContext, client: PlunkClient): void {
  const def = <S extends z.ZodObject>(spec: Parameters<typeof defineTool<S>>[2]) => defineTool(ctx, client, spec);
  const ws = (api: {workspace(): Promise<string>}) => api.workspace().then(enc);

  def({
    name: 'plunk_get_workspace',
    title: 'Get the workspace',
    doc: {purpose: 'The workspace the API key belongs to: id, name, time zone and the role of the key\'s owner.', triggers: '"which workspace am I in", "what can this key do"'},
    input: z.object({}),
    annotations: READ_ONLY,
    run: async (_input, api) => ({summary: 'Workspace.', data: (await api.get<{data: unknown}>('/social/workspace')).data}),
  });

  def({
    name: 'plunk_list_content_types',
    title: 'List networks and content types',
    doc: {purpose: 'The social networks and, for each, the content types a post can have (`instagram_feed`, `instagram_reel`, `facebook_post`...) and whether the network is open for publishing.', returns: 'One entry per network with `enabled` and `content_types`.'},
    input: z.object({}),
    annotations: READ_ONLY,
    run: async (_input, api) => ({summary: 'Networks and content types.', data: (await api.get<{data: unknown}>('/social/content-types')).data}),
  });

  def({
    name: 'plunk_list_social_channels',
    title: 'List social channels',
    doc: {purpose: 'The connected social channels of the workspace: id, network, name, status (a channel that needs to be reconnected says so), time zone and posting goal.', notFor: 'Connecting a new channel (done in the dashboard).', triggers: '"which accounts are connected", "is Instagram connected"'},
    input: z.object({}),
    annotations: READ_ONLY,
    run: async (_input, api) => ({summary: 'Social channels.', data: (await api.get<{data: unknown}>(`/workspaces/${await ws(api)}/social-channels`)).data}),
  });

  def({
    name: 'plunk_get_posting_schedule',
    title: 'Get the posting schedule of a channel',
    doc: {purpose: 'The time zone, posting goal and weekly posting schedule (the queue slots) of a channel.'},
    input: z.object({channelId}),
    annotations: READ_ONLY,
    run: async (input, api) => ({summary: 'Posting schedule.', data: (await api.get<{data: unknown}>(`/workspaces/${await ws(api)}/social-channels/${enc(input.channelId)}/settings`)).data}),
  });

  def({
    name: 'plunk_update_posting_schedule',
    title: 'Change the posting schedule of a channel',
    doc: {purpose: 'Set the time zone, the weekly posting goal and the weekly schedule of a channel. Admins only.', returns: 'The settings after the change.'},
    input: z.object({channelId, timezone: z.string().describe('IANA zone, for example `America/Sao_Paulo`.'), postingGoal: z.number().int().nullable().describe('Posts a week, or null.'), postingSchedule: z.record(z.string(), z.unknown()).nullable().describe('The weekly schedule as `plunk_get_posting_schedule` returns it, or null.')}),
    annotations: UPDATE,
    run: async ({channelId: id, ...body}, api) => ({summary: 'Posting schedule updated.', data: (await api.send<{data: unknown}>('PUT', `/workspaces/${await ws(api)}/social-channels/${enc(id)}/settings`, body)).data}),
  });

  def({
    name: 'plunk_list_free_slots',
    title: 'List the free queue slots of a channel',
    doc: {purpose: 'The next free times of the channel queue (the slots of its schedule that no post uses).', returns: 'ISO 8601 UTC times, soonest first.'},
    input: z.object({channelId}),
    annotations: READ_ONLY,
    run: async (input, api) => ({summary: 'Free slots.', data: (await api.get<{data: unknown}>(`/workspaces/${await ws(api)}/social-channels/${enc(input.channelId)}/queue/slots`)).data}),
  });

  def({
    name: 'plunk_reorder_queue',
    title: 'Reorder a channel queue',
    doc: {purpose: 'Put the queued posts of a channel in a new order: the posts take the queue times in the order of `post_ids`.'},
    input: z.object({channelId, post_ids: z.array(z.string()).min(1)}),
    annotations: UPDATE,
    run: async ({channelId: id, post_ids}, api) => ({summary: 'Queue reordered.', data: (await api.send<{data: unknown}>('PUT', `/workspaces/${await ws(api)}/social-channels/${enc(id)}/queue/order`, {post_ids})).data}),
  });

  def({
    name: 'plunk_move_post_to_slot',
    title: 'Move a post to a queue slot',
    doc: {purpose: 'Move a queued post to a free slot of the channel queue; the posts in between shift.'},
    input: z.object({channelId, post_id: z.string(), slot_at: z.string().describe('A free slot, ISO 8601 UTC (`plunk_list_free_slots`).')}),
    annotations: UPDATE,
    run: async ({channelId: id, ...body}, api) => ({summary: 'Post moved.', data: (await api.send<{data: unknown}>('PUT', `/workspaces/${await ws(api)}/social-channels/${enc(id)}/queue/slot`, body)).data}),
  });

  def({
    name: 'plunk_list_pinterest_boards',
    title: 'List Pinterest boards',
    doc: {purpose: 'The boards of a Pinterest channel, to choose the one a pin goes to.'},
    input: z.object({channelId, refresh: z.boolean().optional().describe('Read them again from Pinterest.')}),
    annotations: READ_ONLY,
    run: async ({channelId: id, refresh}, api) => ({summary: 'Pinterest boards.', data: (await api.get<{data: unknown}>(`/workspaces/${await ws(api)}/social-channels/${enc(id)}/pinterest/boards`, {refresh: refresh ? 'true' : undefined})).data}),
  });

  def({
    name: 'plunk_create_pinterest_board',
    title: 'Create a Pinterest board',
    doc: {purpose: 'Create a board on a Pinterest channel.'},
    input: z.object({channelId, name: z.string().min(1).max(50)}),
    annotations: WRITE,
    run: async ({channelId: id, name}, api) => ({summary: 'Board created.', data: (await api.send<{data: unknown}>('POST', `/workspaces/${await ws(api)}/social-channels/${enc(id)}/pinterest/boards`, {name})).data}),
  });

  // Labels and signatures: the same four calls.
  for (const [noun, path, fields] of [
    ['label', 'labels', {name: z.string().min(1).max(255), color: z.string().describe('Hex color, for example `#ff0000`.')}],
    ['signature', 'signatures', {name: z.string().min(1).max(255), content: z.string().min(1).describe('The text the composer appends to a post.')}],
  ] as const) {
    const plural = `${noun}s`;
    const idField = `${noun}Id`;
    def({
      name: `plunk_list_${plural}`,
      title: `List ${plural}`,
      doc: {purpose: `The ${plural} of the workspace${noun === 'label' ? ' (tags for posts and ideas)' : ' (reusable text for posts)'}, by name, with a cursor.`, returns: `${plural} and \`nextCursor\`.`},
      input: z.object({search, cursor, limit}),
      annotations: READ_ONLY,
      run: async (input, api) => {
        const res = await api.get<{data: {data: unknown[]; nextCursor: string | null}}>(`/workspaces/${await ws(api)}/${path}`, {search: input.search, cursor: input.cursor, limit: input.limit});
        return {summary: `${res.data.data.length} ${plural}.`, data: res.data, cursor: res.data.nextCursor};
      },
    });
    def({
      name: `plunk_create_${noun}`,
      title: `Create a ${noun}`,
      doc: {purpose: `Create a ${noun}.`},
      input: z.object(fields),
      annotations: WRITE,
      run: async (input, api) => ({summary: `${noun} created.`, data: (await api.send<{data: unknown}>('POST', `/workspaces/${await ws(api)}/${path}`, input)).data}),
    });
    def({
      name: `plunk_update_${noun}`,
      title: `Update a ${noun}`,
      doc: {purpose: `Change a ${noun}.`},
      input: z.object({[idField]: z.string(), ...fields}),
      annotations: UPDATE,
      run: async (input, api) => {
        const {[idField]: id, ...body} = input as Record<string, string>;
        return {summary: `${noun} updated.`, data: (await api.send<{data: unknown}>('PUT', `/workspaces/${await ws(api)}/${path}/${enc(id!)}`, body)).data};
      },
    });
    def({
      name: `plunk_delete_${noun}`,
      title: `Delete a ${noun}`,
      doc: {purpose: `Delete a ${noun}.${noun === 'label' ? ' It is taken off the posts that have it.' : ''}`},
      input: z.object({[idField]: z.string()}),
      annotations: DESTRUCTIVE,
      run: async (input, api) => {
        await api.send('DELETE', `/workspaces/${await ws(api)}/${path}/${enc((input as Record<string, string>)[idField]!)}`);
        return {summary: `${noun} deleted.`};
      },
    });
  }

  const ideaFields = {title: z.string().max(255).optional(), body: z.string().optional(), idea_stage_id: z.string().optional().describe('Column of the board.'), label_ids: z.array(z.string()).optional(), media_ids: z.array(z.string()).optional(), image_url: z.string().max(2048).nullable().optional().describe('Link of a source image (only the link is kept, never a file). null removes it.')};
  def({
    name: 'plunk_list_ideas',
    title: 'List ideas',
    doc: {purpose: 'The ideas board of the workspace: the columns (stages) with their ideas, or one column by `stage`, filtered by label.', returns: 'Columns, ideas and cursors.', triggers: '"what ideas do we have"'},
    input: z.object({stage: z.string().optional().describe('Stage key, to read one column.'), labels: z.array(z.string()).optional(), untagged: z.boolean().optional(), cursor}),
    annotations: READ_ONLY,
    run: async (input, api) => {
      const query = {labels: input.labels?.join(','), untagged: input.untagged ? 1 : undefined, cursor: input.cursor};
      const path = input.stage ? `/workspaces/${await ws(api)}/create/idea-columns/${enc(input.stage)}` : `/workspaces/${await ws(api)}/create/ideas`;
      return {summary: 'Ideas.', data: (await api.get<{data: unknown}>(path, query)).data};
    },
  });
  def({
    name: 'plunk_get_idea',
    title: 'Get an idea',
    doc: {purpose: 'One idea with its text, media, labels and linked posts.'},
    input: z.object({ideaId: z.string()}),
    annotations: READ_ONLY,
    run: async (input, api) => ({summary: 'Idea.', data: (await api.get<{data: unknown}>(`/workspaces/${await ws(api)}/create/ideas/${enc(input.ideaId)}`)).data}),
  });
  def({
    name: 'plunk_create_idea',
    title: 'Create an idea',
    doc: {purpose: 'Save an idea on the board (it lands in the first column unless `idea_stage_id` says otherwise).'},
    input: z.object(ideaFields),
    annotations: WRITE,
    run: async (input, api) => ({summary: 'Idea created.', data: (await api.send<{data: unknown}>('POST', `/workspaces/${await ws(api)}/create/ideas`, input)).data}),
  });
  def({
    name: 'plunk_update_idea',
    title: 'Update an idea',
    doc: {purpose: 'Change an idea. Only the fields you send change.'},
    input: z.object({ideaId: z.string(), ...ideaFields}),
    annotations: UPDATE,
    run: async ({ideaId, ...body}, api) => ({summary: 'Idea updated.', data: (await api.send<{data: unknown}>('PUT', `/workspaces/${await ws(api)}/create/ideas/${enc(ideaId)}`, body)).data}),
  });
  def({
    name: 'plunk_delete_ideas',
    title: 'Delete ideas',
    doc: {purpose: 'Delete one or more ideas.'},
    input: z.object({idea_ids: z.array(z.string()).min(1)}),
    annotations: DESTRUCTIVE,
    run: async (input, api) => ({summary: 'Ideas deleted.', data: (await api.send<{data: unknown}>('DELETE', `/workspaces/${await ws(api)}/create/ideas`, input)).data}),
  });
  def({
    name: 'plunk_duplicate_idea',
    title: 'Duplicate an idea',
    doc: {purpose: 'Make a copy of an idea next to the original.'},
    input: z.object({ideaId: z.string()}),
    annotations: WRITE,
    run: async (input, api) => ({summary: 'Idea duplicated.', data: (await api.send<{data: unknown}>('POST', `/workspaces/${await ws(api)}/create/ideas/${enc(input.ideaId)}/duplicate`, {})).data}),
  });
  def({
    name: 'plunk_move_idea',
    title: 'Move an idea to another column',
    doc: {purpose: 'Move an idea to a column (stage) of the board, optionally right after another idea of that column.'},
    input: z.object({ideaId: z.string(), idea_stage_id: z.string().nullable().describe('Target column, or null for the unassigned list.'), after_idea_id: z.string().nullable().optional().describe('Place it after this idea; null puts it first.')}),
    annotations: UPDATE,
    run: async ({ideaId, ...body}, api) => ({summary: 'Idea moved.', data: (await api.send<{data: unknown}>('PUT', `/workspaces/${await ws(api)}/create/ideas/${enc(ideaId)}/move`, body)).data}),
  });
}
