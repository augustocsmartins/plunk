/** The social post, channel, label, signature and idea tools (TryPost `ToolDocumentationTest`, `ToolAnnotationsTest`, `ToolListPaginationTest`, `PostToolTest`, `LabelToolTest`, `SignatureToolTest`, `SocialAccountToolTest`, `PlatformToolTest`, `WorkspaceToolTest`, `PostApprovalToolTest`) through a real MCP client, with only the Plunk API mocked. */
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {afterEach, describe, expect, it, vi} from 'vitest';

import type {PlunkMcpConfig} from '../config.js';
import {buildServer} from '../server.js';

const config: PlunkMcpConfig = {apiKey: 'ak_social', apiUrl: 'https://api.example.com', readOnly: false};
const WS = 'ws-1';

async function connect(cfg: PlunkMcpConfig = config) {
  const handler = createMcpHandler(() => buildServer(cfg));
  const transport = new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), {fetch: (url: string | URL | Request, init?: RequestInit) => handler.fetch(new Request(url, init))});
  const client = new Client({name: 'test-harness', version: '1.0.0'});
  await client.connect(transport);
  return {client, close: async () => { await client.close(); await handler.close(); }};
}

interface Call {
  url: URL;
  method: string;
  body: unknown;
}
function mockApi(answer: (call: Call) => unknown = () => ({success: true, data: {ok: true}})) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const request = url instanceof Request ? url : new Request(url, init);
    const call = {url: new URL(request.url), method: request.method, body: init?.body ? JSON.parse(String(init.body)) : undefined};
    if (call.url.pathname === '/social/workspace') return new Response(JSON.stringify({success: true, data: {id: WS}}), {status: 200, headers: {'Content-Type': 'application/json'}});
    calls.push(call);
    return new Response(JSON.stringify(answer(call)), {status: 200, headers: {'Content-Type': 'application/json'}});
  });
  return calls;
}
const line = (call: Call) => `${call.method} ${call.url.pathname}`;
afterEach(() => vi.restoreAllMocks());

const READ_ONLY_TOOLS = ['plunk_list_posts', 'plunk_get_post', 'plunk_list_post_notes', 'plunk_list_post_mentionables', 'plunk_get_workspace', 'plunk_list_content_types', 'plunk_list_social_channels', 'plunk_get_posting_schedule', 'plunk_list_free_slots', 'plunk_list_pinterest_boards', 'plunk_list_labels', 'plunk_list_signatures', 'plunk_list_ideas', 'plunk_get_idea'];
const DESTRUCTIVE_TOOLS = ['plunk_delete_post', 'plunk_clear_post_recurrence', 'plunk_delete_post_note', 'plunk_delete_label', 'plunk_delete_signature', 'plunk_delete_ideas'];

describe('documentation and annotations', () => {
  it('describes every social tool with a Purpose and annotates reads, writes and deletes', async () => {
    const {client, close} = await connect();
    const {tools} = await client.listTools();
    const social = tools.filter(tool => /^plunk_(.*(post|label|signature|idea|channel|slot|board|workspace|content_types|media|queue|schedule).*)$/.test(tool.name) && !/campaign|social_insights|channel_insights|channel_publications|post_metrics|webhook|api_key|email|contact|workflow/.test(tool.name));
    expect(social.length).toBeGreaterThanOrEqual(40);
    for (const tool of social) {
      expect(tool.description, tool.name).toMatch(/^\*\*Purpose:\*\* /);
      expect(tool.annotations, tool.name).toBeDefined();
      expect(typeof tool.annotations?.readOnlyHint, tool.name).toBe('boolean');
      expect(typeof tool.annotations?.destructiveHint, tool.name).toBe('boolean');
    }
    const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
    for (const name of READ_ONLY_TOOLS) expect(byName[name]?.annotations, name).toMatchObject({readOnlyHint: true, destructiveHint: false});
    for (const name of DESTRUCTIVE_TOOLS) expect(byName[name]?.annotations, name).toMatchObject({readOnlyHint: false, destructiveHint: true});
    expect(byName.plunk_create_post?.annotations).toMatchObject({readOnlyHint: false, destructiveHint: false});
    await close();
  });

  it('hides everything that changes data in read-only mode', async () => {
    const {client, close} = await connect({...config, readOnly: true});
    const names = (await client.listTools()).tools.map(tool => tool.name);
    for (const name of READ_ONLY_TOOLS) expect(names, name).toContain(name);
    for (const name of [...DESTRUCTIVE_TOOLS, 'plunk_create_post', 'plunk_update_post', 'plunk_approve_post', 'plunk_request_media_upload']) expect(names).not.toContain(name);
    await close();
  });

  it('pages lists with a cursor and a limit of at most 100', async () => {
    const {client, close} = await connect();
    const tool = (await client.listTools()).tools.find(item => item.name === 'plunk_list_labels')!;
    const props = (tool.inputSchema as {properties: Record<string, {maximum?: number}>}).properties;
    expect(Object.keys(props)).toEqual(expect.arrayContaining(['cursor', 'limit']));
    expect(props.limit?.maximum).toBe(100);
    await close();
  });
});

describe('posts', () => {
  it('lists a tab with filters and hands the next cursor to the agent', async () => {
    const calls = mockApi(() => ({success: true, data: {posts: {data: [{id: 'p1'}], nextCursor: 'next-1'}}}));
    const {client, close} = await connect();
    const result = await client.callTool({name: 'plunk_list_posts', arguments: {tab: 'drafts', channels: ['c1', 'c2'], labels: ['l1'], untagged: true, limit: 20}});
    expect(line(calls[0]!)).toBe(`GET /workspaces/${WS}/publish/list`);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({tab: 'drafts', only: 'posts', channels: 'c1,c2', labels: 'l1', untagged: '1', limit: '20'});
    expect(JSON.stringify(result.content)).toContain('More results exist');
    expect(JSON.stringify(result.content)).toContain('next-1');
    await close();
  });

  it('creates a post for one channel and for several, and publishes, edits, approves and deletes', async () => {
    const calls = mockApi(call => (call.method === 'POST' && call.url.pathname.endsWith('/posts') ? {success: true, data: [{id: 'p1'}]} : {success: true, data: {ok: true}}));
    const {client, close} = await connect();
    await client.callTool({name: 'plunk_create_post', arguments: {social_account_id: 'c1', content_type: 'instagram_reel', content: 'Hi', status: 'scheduled', scheduled_at: '2030-01-01T10:00:00Z', label_ids: ['l1']}});
    await client.callTool({name: 'plunk_create_posts', arguments: {content: 'Hi', status: 'draft', destinations: [{social_account_id: 'c1', content_type: 'instagram_feed'}, {social_account_id: 'c2', content_type: 'facebook_post'}]}});
    await client.callTool({name: 'plunk_update_post', arguments: {postId: 'p1', content: 'New'}});
    await client.callTool({name: 'plunk_publish_post', arguments: {postId: 'p1'}});
    await client.callTool({name: 'plunk_publish_post', arguments: {postId: 'p1', queue: 'next'}});
    await client.callTool({name: 'plunk_approve_post', arguments: {postId: 'p1', publish_now: true}});
    await client.callTool({name: 'plunk_reject_post', arguments: {postId: 'p1'}});
    await client.callTool({name: 'plunk_delete_post', arguments: {postId: 'p1'}});
    expect(calls.map(line)).toEqual([
      `POST /workspaces/${WS}/posts`,
      `POST /workspaces/${WS}/posts`,
      `PUT /workspaces/${WS}/posts/p1`,
      `PUT /workspaces/${WS}/posts/p1`,
      `PUT /workspaces/${WS}/posts/p1`,
      `POST /workspaces/${WS}/posts/p1/approve`,
      `POST /workspaces/${WS}/posts/p1/reject`,
      `DELETE /workspaces/${WS}/posts/p1`,
    ]);
    expect(calls[0]!.body).toEqual({content: 'Hi', status: 'scheduled', scheduled_at: '2030-01-01T10:00:00Z', label_ids: ['l1'], destinations: [{social_account_id: 'c1', content_type: 'instagram_reel'}]});
    expect((calls[1]!.body as {destinations: unknown[]}).destinations).toHaveLength(2);
    expect(calls[3]!.body).toEqual({status: 'publishing'});
    expect(calls[4]!.body).toEqual({status: 'scheduled', queue: 'next'});
    expect(calls[5]!.body).toEqual({publish_now: true});
    await close();
  });

  it('refuses a status the API does not know and a post without a channel', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    expect((await client.callTool({name: 'plunk_create_post', arguments: {social_account_id: 'c1', status: 'published'}})).isError).toBe(true);
    expect((await client.callTool({name: 'plunk_create_post', arguments: {content: 'x'}})).isError).toBe(true);
    expect(calls).toHaveLength(0);
    await close();
  });

  it('sets and clears a recurrence, and works with notes and reactions', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    await client.callTool({name: 'plunk_set_post_recurrence', arguments: {postId: 'p1', interval: 1, frequency: 'week', times: 4}});
    await client.callTool({name: 'plunk_clear_post_recurrence', arguments: {postId: 'p1'}});
    await client.callTool({name: 'plunk_create_post_note', arguments: {postId: 'p1', body: 'Looks good @[everyone]'}});
    await client.callTool({name: 'plunk_react_to_post_note', arguments: {postId: 'p1', noteId: 'n1', emoji: '👍'}});
    await client.callTool({name: 'plunk_react_to_post_note', arguments: {postId: 'p1', noteId: 'n1', emoji: '👍', remove: true}});
    expect(calls.map(line)).toEqual([`PUT /workspaces/${WS}/posts/p1/recurrence`, `DELETE /workspaces/${WS}/posts/p1/recurrence`, `POST /workspaces/${WS}/posts/p1/notes`, `PUT /workspaces/${WS}/posts/p1/notes/n1/reaction`, `DELETE /workspaces/${WS}/posts/p1/notes/n1/reaction`]);
    expect(calls[0]!.body).toEqual({interval: 1, frequency: 'week', times: 4});
    await close();
  });

  it('asks for a media upload and confirms it', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    await client.callTool({name: 'plunk_request_media_upload', arguments: {filename: 'a.jpg', contentType: 'image/jpeg', size: 1000}});
    await client.callTool({name: 'plunk_complete_media_upload', arguments: {token: 't1'}});
    expect(calls.map(line)).toEqual([`POST /workspaces/${WS}/media/uploads`, `POST /workspaces/${WS}/media/uploads/t1/complete`]);
    await close();
  });
});

describe('channels, labels, signatures and ideas', () => {
  it('reads the workspace, the content types, the channels, the schedule and the free slots', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    await client.callTool({name: 'plunk_list_content_types', arguments: {}});
    await client.callTool({name: 'plunk_list_social_channels', arguments: {}});
    await client.callTool({name: 'plunk_get_posting_schedule', arguments: {channelId: 'c1'}});
    await client.callTool({name: 'plunk_list_free_slots', arguments: {channelId: 'c1'}});
    await client.callTool({name: 'plunk_reorder_queue', arguments: {channelId: 'c1', post_ids: ['a', 'b']}});
    await client.callTool({name: 'plunk_move_post_to_slot', arguments: {channelId: 'c1', post_id: 'a', slot_at: '2030-01-01T10:00:00Z'}});
    await client.callTool({name: 'plunk_list_pinterest_boards', arguments: {channelId: 'c1', refresh: true}});
    expect(calls.map(line)).toEqual([
      '/social/content-types',
      `/workspaces/${WS}/social-channels`,
      `/workspaces/${WS}/social-channels/c1/settings`,
      `/workspaces/${WS}/social-channels/c1/queue/slots`,
      `/workspaces/${WS}/social-channels/c1/queue/order`,
      `/workspaces/${WS}/social-channels/c1/queue/slot`,
      `/workspaces/${WS}/social-channels/c1/pinterest/boards`,
    ].map((path, index) => `${['GET', 'GET', 'GET', 'GET', 'PUT', 'PUT', 'GET'][index]} ${path}`));
    expect(calls[6]!.url.searchParams.get('refresh')).toBe('true');
    await close();
  });

  it('manages labels and signatures', async () => {
    const calls = mockApi(() => ({success: true, data: {data: [{id: 'l1'}], nextCursor: null}}));
    const {client, close} = await connect();
    await client.callTool({name: 'plunk_list_labels', arguments: {search: 'pro', limit: 10}});
    await client.callTool({name: 'plunk_create_label', arguments: {name: 'Promo', color: '#ff0000'}});
    await client.callTool({name: 'plunk_update_label', arguments: {labelId: 'l1', name: 'Sale', color: '#00ff00'}});
    await client.callTool({name: 'plunk_delete_label', arguments: {labelId: 'l1'}});
    await client.callTool({name: 'plunk_create_signature', arguments: {name: 'Sign', content: '#hi'}});
    await client.callTool({name: 'plunk_update_signature', arguments: {signatureId: 's1', name: 'Sign', content: '#hello'}});
    await client.callTool({name: 'plunk_delete_signature', arguments: {signatureId: 's1'}});
    expect(calls.map(line)).toEqual([
      `GET /workspaces/${WS}/labels`, `POST /workspaces/${WS}/labels`, `PUT /workspaces/${WS}/labels/l1`, `DELETE /workspaces/${WS}/labels/l1`,
      `POST /workspaces/${WS}/signatures`, `PUT /workspaces/${WS}/signatures/s1`, `DELETE /workspaces/${WS}/signatures/s1`,
    ]);
    expect(calls[2]!.body).toEqual({name: 'Sale', color: '#00ff00'});
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({search: 'pro', limit: '10'});
    await close();
  });

  it('manages ideas', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    await client.callTool({name: 'plunk_list_ideas', arguments: {}});
    await client.callTool({name: 'plunk_list_ideas', arguments: {stage: 'todo', labels: ['l1']}});
    await client.callTool({name: 'plunk_get_idea', arguments: {ideaId: 'i1'}});
    await client.callTool({name: 'plunk_create_idea', arguments: {title: 'T', body: 'B'}});
    await client.callTool({name: 'plunk_update_idea', arguments: {ideaId: 'i1', title: 'T2'}});
    await client.callTool({name: 'plunk_move_idea', arguments: {ideaId: 'i1', idea_stage_id: 's1', after_idea_id: null}});
    await client.callTool({name: 'plunk_duplicate_idea', arguments: {ideaId: 'i1'}});
    await client.callTool({name: 'plunk_delete_ideas', arguments: {idea_ids: ['i1']}});
    expect(calls.map(line)).toEqual([
      `GET /workspaces/${WS}/create/ideas`, `GET /workspaces/${WS}/create/idea-columns/todo`, `GET /workspaces/${WS}/create/ideas/i1`, `POST /workspaces/${WS}/create/ideas`,
      `PUT /workspaces/${WS}/create/ideas/i1`, `PUT /workspaces/${WS}/create/ideas/i1/move`, `POST /workspaces/${WS}/create/ideas/i1/duplicate`, `DELETE /workspaces/${WS}/create/ideas`,
    ]);
    expect(calls[5]!.body).toEqual({idea_stage_id: 's1', after_idea_id: null});
    expect(calls[7]!.body).toEqual({idea_ids: ['i1']});
    await close();
  });

  it('asks the workspace of the key once and sends the key on every call', async () => {
    const seen: string[] = [];
    let workspaceCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const request = url instanceof Request ? url : new Request(url, init);
      seen.push(request.headers.get('authorization') ?? '');
      if (new URL(request.url).pathname === '/social/workspace') workspaceCalls += 1;
      return new Response(JSON.stringify({success: true, data: {id: 'ws-unique', data: [], nextCursor: null}}), {status: 200, headers: {'Content-Type': 'application/json'}});
    });
    const {client, close} = await connect({...config, apiKey: 'ak_once'});
    await client.callTool({name: 'plunk_list_labels', arguments: {}});
    await client.callTool({name: 'plunk_list_signatures', arguments: {}});
    expect(workspaceCalls).toBe(1);
    expect(new Set(seen)).toEqual(new Set(['Bearer ak_once']));
    await close();
  });

  it('turns a refusal of the API into a readable error', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const path = new URL(String(url instanceof Request ? url.url : url)).pathname;
      if (path === '/social/workspace') return new Response(JSON.stringify({success: true, data: {id: WS}}), {status: 200, headers: {'Content-Type': 'application/json'}});
      return new Response(JSON.stringify({success: false, error: {code: 'FORBIDDEN', message: 'Insufficient permissions', statusCode: 403}}), {status: 403, headers: {'Content-Type': 'application/json'}});
    });
    const {client, close} = await connect({...config, apiKey: 'ak_member'});
    const result = await client.callTool({name: 'plunk_approve_post', arguments: {postId: 'p1'}});
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('Insufficient permissions');
    await close();
  });
});
