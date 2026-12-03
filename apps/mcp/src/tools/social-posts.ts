/**
 * MCP tools for social posts, media, approvals, recurrence and notes (stage 6, block E; TryPost `Post\*`, `Notes\*` tools). They call the workspace routes
 * of the dashboard with the user API key, so every rule and every role check of the dashboard applies: a member who needs approval asks for it, and
 * `plunk_approve_post` works only for who may approve. Dates are UTC (ISO 8601).
 */

import * as z from 'zod';

import type {PlunkClient} from '../client.js';

import {cursor, DESTRUCTIVE, defineTool, enc, limit, READ_ONLY, UPDATE, WRITE} from './social-support.js';
import type {ToolContext} from './shared.js';

const postId = z.string().describe('Post id.');
const status = z.enum(['draft', 'scheduled', 'publishing']).describe('`draft`, `scheduled` (needs `scheduled_at` or `queue`) or `publishing` (publish now).');
const when = z.string().optional().describe('Publish time, ISO 8601 in UTC, in the future.');
const queue = z.enum(['next', 'top']).optional().describe('Put it in the channel queue: `next` takes the next free slot, `top` goes first.');
const labelIds = z.array(z.string()).optional().describe('Label ids.');
const meta = z.record(z.string(), z.unknown()).optional().describe('Network options (title, first comment, privacy...). Only the keys the content type knows are kept.');
const media = z.array(z.record(z.string(), z.unknown())).optional().describe('Media items as returned by `plunk_complete_media_upload`.');
const destination = z.object({social_account_id: z.string().describe('Channel id (`plunk_list_social_channels`).'), content_type: z.string().describe('From `plunk_list_content_types`, for example `instagram_reel`.'), meta}).describe('One channel the post goes to.');
const body = {content: z.string().optional().describe('The post text.'), status, scheduled_at: when, queue, queue_slot: z.string().optional().describe('A free slot, ISO 8601 UTC (`plunk_list_free_slots`).'), label_ids: labelIds, media};

export function registerSocialPostsTools(ctx: ToolContext, client: PlunkClient): void {
  const def = <S extends z.ZodObject>(spec: Parameters<typeof defineTool<S>>[2]) => defineTool(ctx, client, spec);

  def({
    name: 'plunk_list_posts',
    title: 'List posts',
    doc: {
      purpose: 'List the posts of one tab of the Publish page, newest or next first: the `queue` (scheduled), `drafts`, `sent` or `approvals`, optionally of some channels or labels.',
      notFor: 'The numbers of a published post (use `plunk_get_post_metrics`).',
      returns: 'Cards with id, status, text, channel, times and labels, and `nextCursor`.',
      triggers: '"what is scheduled", "my drafts", "what was posted last week", "what needs approval"',
    },
    input: z.object({tab: z.enum(['queue', 'drafts', 'sent', 'approvals']).default('queue'), channels: z.array(z.string()).optional(), labels: z.array(z.string()).optional(), untagged: z.boolean().optional(), cursor, limit}),
    annotations: READ_ONLY,
    run: async (input, api) => {
      const ws = await api.workspace();
      const res = await api.get<{data: {posts?: {data: unknown[]; nextCursor: string | null}}}>(`/workspaces/${enc(ws)}/publish/list`, {tab: input.tab, only: 'posts', channels: input.channels?.join(','), labels: input.labels?.join(','), untagged: input.untagged ? 1 : undefined, cursor: input.cursor, limit: input.limit});
      return {summary: `${res.data.posts?.data.length ?? 0} post(s) in ${input.tab}.`, data: res.data.posts, cursor: res.data.posts?.nextCursor};
    },
  });

  def({
    name: 'plunk_get_post',
    title: 'Get a post',
    doc: {purpose: 'One post with its text, media, status, schedule, labels, approval and recurrence.', notFor: 'Its numbers after publishing (use `plunk_get_post_metrics`).'},
    input: z.object({postId}),
    annotations: READ_ONLY,
    run: async (input, api) => ({summary: 'Post.', data: (await api.get<{data: unknown}>(`/workspaces/${enc(await api.workspace())}/posts/${enc(input.postId)}`)).data}),
  });

  def({
    name: 'plunk_create_post',
    title: 'Create a post',
    doc: {
      purpose: 'Create a post for one channel: a draft, a scheduled post (a time or the queue) or one that publishes now.',
      notFor: 'The same post on several channels (use `plunk_create_posts`).',
      returns: 'The post. A member who needs approval gets `pending_approval` instead of `scheduled`. Media must already be uploaded (`plunk_request_media_upload`).',
      triggers: '"schedule a post", "save a draft", "post this now"',
    },
    input: z.object({social_account_id: z.string().describe('Channel id.'), content_type: z.string().optional().describe('From `plunk_list_content_types`; the channel default when omitted.'), meta, ...body}),
    annotations: WRITE,
    run: async ({social_account_id, content_type, meta: options, ...rest}, api) => {
      const res = await api.send<{data: unknown[]}>('POST', `/workspaces/${enc(await api.workspace())}/posts`, {...rest, destinations: [{social_account_id, ...(content_type ? {content_type} : {}), ...(options ? {meta: options} : {})}]});
      return {summary: 'Post created.', data: res.data[0]};
    },
  });

  def({
    name: 'plunk_create_posts',
    title: 'Create posts for several channels',
    doc: {purpose: 'Create the same post on several channels at once: one independent post per destination, each approved and published on its own.', returns: 'The list of posts.', triggers: '"post on Instagram and Facebook"'},
    input: z.object({destinations: z.array(destination).min(1).max(50), ...body}),
    annotations: WRITE,
    run: async (input, api) => ({summary: 'Posts created.', data: (await api.send<{data: unknown}>('POST', `/workspaces/${enc(await api.workspace())}/posts`, input)).data}),
  });

  def({
    name: 'plunk_update_post',
    title: 'Update a post',
    doc: {purpose: 'Change a post: text, time, queue, status, labels, media or network options. Only the fields you send change.', notFor: 'Publishing now (use `plunk_publish_post`).', returns: '`post` and `action` (what the change did: saved, scheduled, approval asked...).'},
    input: z.object({postId, content: z.string().nullable().optional(), status: status.optional(), scheduled_at: when, queue, queue_slot: z.string().optional(), label_ids: labelIds, media, meta}),
    annotations: UPDATE,
    run: async ({postId: id, ...rest}, api) => ({summary: 'Post updated.', data: (await api.send<{data: unknown}>('PUT', `/workspaces/${enc(await api.workspace())}/posts/${enc(id)}`, rest)).data}),
  });

  def({
    name: 'plunk_publish_post',
    title: 'Publish or schedule a post',
    doc: {purpose: 'Publish a draft now, at a time or through the channel queue.', returns: 'The post. A member who needs approval asks for it instead.', triggers: '"publish this draft", "schedule it for Monday"'},
    input: z.object({postId, scheduled_at: when, queue}),
    annotations: WRITE,
    run: async ({postId: id, scheduled_at, queue: position}, api) => ({
      summary: 'Post sent to publishing.',
      data: (await api.send<{data: unknown}>('PUT', `/workspaces/${enc(await api.workspace())}/posts/${enc(id)}`, {status: scheduled_at || position ? 'scheduled' : 'publishing', scheduled_at, queue: position})).data,
    }),
  });

  def({
    name: 'plunk_delete_post',
    title: 'Delete a post',
    doc: {purpose: 'Delete a post that has not been published (a published post is not removed from the network).'},
    input: z.object({postId}),
    annotations: DESTRUCTIVE,
    run: async (input, api) => {
      await api.send('DELETE', `/workspaces/${enc(await api.workspace())}/posts/${enc(input.postId)}`);
      return {summary: 'Post deleted.'};
    },
  });

  def({
    name: 'plunk_approve_post',
    title: 'Approve a post',
    doc: {purpose: 'Approve a post that asked for approval: it is scheduled at its time or the new one, or published now.', notFor: 'Members who need approval themselves: they cannot approve.', returns: '`post` and `action`.'},
    input: z.object({postId, scheduled_at: when, publish_now: z.boolean().optional().describe('Publish at once instead of at the requested time.')}),
    annotations: WRITE,
    run: async ({postId: id, ...rest}, api) => ({summary: 'Post approved.', data: (await api.send<{data: unknown}>('POST', `/workspaces/${enc(await api.workspace())}/posts/${enc(id)}/approve`, rest)).data}),
  });

  def({
    name: 'plunk_reject_post',
    title: 'Reject a post',
    doc: {purpose: 'Send a post that asked for approval back to drafts and tell the person who asked.'},
    input: z.object({postId}),
    annotations: WRITE,
    run: async (input, api) => ({summary: 'Post rejected.', data: (await api.send<{data: unknown}>('POST', `/workspaces/${enc(await api.workspace())}/posts/${enc(input.postId)}/reject`, {})).data}),
  });

  def({
    name: 'plunk_set_post_recurrence',
    title: 'Repeat a post',
    doc: {purpose: 'Make a scheduled post repeat: every `interval` days, weeks, months or years, `times` more times.', returns: 'The post with its recurrence. Only who publishes directly may set it.'},
    input: z.object({postId, interval: z.number().int().min(1).describe('Every N units.'), frequency: z.enum(['day', 'week', 'month', 'year']), times: z.number().int().min(1).describe('How many more times.')}),
    annotations: UPDATE,
    run: async ({postId: id, interval, frequency, times}, api) => ({summary: 'Recurrence set.', data: (await api.send<{data: unknown}>('PUT', `/workspaces/${enc(await api.workspace())}/posts/${enc(id)}/recurrence`, {interval, frequency, times})).data}),
  });

  def({
    name: 'plunk_clear_post_recurrence',
    title: 'Stop repeating a post',
    doc: {purpose: 'Remove the recurrence of a post. Posts already created stay.'},
    input: z.object({postId}),
    annotations: DESTRUCTIVE,
    run: async (input, api) => ({summary: 'Recurrence removed.', data: (await api.send<{data: unknown}>('DELETE', `/workspaces/${enc(await api.workspace())}/posts/${enc(input.postId)}/recurrence`)).data}),
  });

  def({
    name: 'plunk_list_post_notes',
    title: 'List the notes of a post',
    doc: {purpose: 'The internal notes of a post (comments between teammates), newest first, with mentions and reactions.', returns: 'Notes and `nextCursor`.'},
    input: z.object({postId, cursor}),
    annotations: READ_ONLY,
    run: async ({postId: id, cursor: next}, api) => {
      const res = await api.get<{data: {data: unknown[]; nextCursor: string | null}}>(`/workspaces/${enc(await api.workspace())}/posts/${enc(id)}/notes`, {cursor: next});
      return {summary: `${res.data.data.length} note(s).`, data: res.data, cursor: res.data.nextCursor};
    },
  });

  def({
    name: 'plunk_create_post_note',
    title: 'Add a note to a post',
    doc: {purpose: 'Write a note on a post. Mention people with `@[user:<id>]` (ids from `plunk_list_post_mentionables`) or everyone with `@[everyone]`; they are told by e-mail and in the inbox.'},
    input: z.object({postId, body: z.string().min(1).max(2000)}),
    annotations: WRITE,
    run: async ({postId: id, body: text}, api) => ({summary: 'Note added.', data: (await api.send<{data: unknown}>('POST', `/workspaces/${enc(await api.workspace())}/posts/${enc(id)}/notes`, {body: text})).data}),
  });

  def({
    name: 'plunk_update_post_note',
    title: 'Edit a note',
    doc: {purpose: 'Change the text of your own note. Only the people the edit newly mentions are told.'},
    input: z.object({postId, noteId: z.string(), body: z.string().min(1).max(2000)}),
    annotations: UPDATE,
    run: async ({postId: id, noteId, body: text}, api) => ({summary: 'Note updated.', data: (await api.send<{data: unknown}>('PUT', `/workspaces/${enc(await api.workspace())}/posts/${enc(id)}/notes/${enc(noteId)}`, {body: text})).data}),
  });

  def({
    name: 'plunk_delete_post_note',
    title: 'Delete a note',
    doc: {purpose: 'Delete your own note.'},
    input: z.object({postId, noteId: z.string()}),
    annotations: DESTRUCTIVE,
    run: async (input, api) => {
      await api.send('DELETE', `/workspaces/${enc(await api.workspace())}/posts/${enc(input.postId)}/notes/${enc(input.noteId)}`);
      return {summary: 'Note deleted.'};
    },
  });

  def({
    name: 'plunk_list_post_mentionables',
    title: 'List who can be mentioned in a post note',
    doc: {purpose: 'The people who can be mentioned in the notes of a post (the ones who can see it).'},
    input: z.object({postId}),
    annotations: READ_ONLY,
    run: async (input, api) => ({summary: 'People who can be mentioned.', data: (await api.get<{data: unknown}>(`/workspaces/${enc(await api.workspace())}/posts/${enc(input.postId)}/mentionables`)).data}),
  });

  def({
    name: 'plunk_react_to_post_note',
    title: 'React to a note',
    doc: {purpose: 'Add (or with `remove`, take back) your emoji reaction on a note. One reaction per person.'},
    input: z.object({postId, noteId: z.string(), emoji: z.string().describe('One emoji.'), remove: z.boolean().optional()}),
    annotations: UPDATE,
    run: async ({postId: id, noteId, emoji, remove}, api) => ({
      summary: remove ? 'Reaction removed.' : 'Reaction added.',
      data: (await api.send<{data: unknown}>(remove ? 'DELETE' : 'PUT', `/workspaces/${enc(await api.workspace())}/posts/${enc(id)}/notes/${enc(noteId)}/reaction`, {emoji})).data,
    }),
  });

  def({
    name: 'plunk_request_media_upload',
    title: 'Ask for a media upload',
    doc: {
      purpose: 'Start the upload of an image or video for a post: returns a signed URL to PUT the file to (the Plunk server never receives the bytes) and a `token`.',
      returns: 'The upload ticket. After the PUT, call `plunk_complete_media_upload` with the token to get the media item for `plunk_create_post`.',
    },
    input: z.object({filename: z.string().max(255), contentType: z.string().describe('MIME type, for example `image/jpeg`.'), size: z.number().int().positive().describe('Bytes.'), width: z.number().int().optional(), height: z.number().int().optional(), duration: z.number().optional()}),
    annotations: WRITE,
    run: async (input, api) => ({summary: 'Upload ticket.', data: (await api.send<{data: unknown}>('POST', `/workspaces/${enc(await api.workspace())}/media/uploads`, input)).data}),
  });

  def({
    name: 'plunk_complete_media_upload',
    title: 'Finish a media upload',
    doc: {purpose: 'Confirm a file was uploaded to the signed URL and get the media item to attach to a post (`media`).'},
    input: z.object({token: z.string().describe('Token of `plunk_request_media_upload`.')}),
    annotations: WRITE,
    run: async (input, api) => ({summary: 'Media ready.', data: (await api.send<{data: unknown}>('POST', `/workspaces/${enc(await api.workspace())}/media/uploads/${enc(input.token)}/complete`, {})).data}),
  });
}
