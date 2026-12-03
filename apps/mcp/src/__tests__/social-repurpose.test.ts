/** TryPost `RepurposeToolTest` through a real MCP client, with only the Plunk API mocked. */
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {afterEach, describe, expect, it, vi} from 'vitest';

import type {PlunkMcpConfig} from '../config.js';
import {buildServer} from '../server.js';

const config: PlunkMcpConfig = {apiKey: 'ak_test', apiUrl: 'https://api.example.com', readOnly: false};
const READ = ['plunk_list_repurposes', 'plunk_get_repurpose', 'plunk_list_repurpose_items', 'plunk_list_repurpose_source_formats'];
const WRITE = ['plunk_create_repurpose', 'plunk_update_repurpose', 'plunk_activate_repurpose', 'plunk_pause_repurpose', 'plunk_resume_repurpose', 'plunk_disable_repurpose'];
const DESTRUCTIVE = ['plunk_delete_repurpose'];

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
function mockApi(status = 200, body: unknown = {success: true, data: {id: 'r1'}, nextCursor: null}) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const request = url instanceof Request ? url : new Request(url, init);
    if (!request.url.startsWith('https://api.example.com')) throw new Error(`unexpected fetch to ${request.url}`);
    calls.push({url: new URL(request.url), method: request.method, body: init?.body ? JSON.parse(String(init.body)) : undefined});
    return new Response(status === 204 ? null : JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
  });
  return calls;
}
afterEach(() => vi.restoreAllMocks());

const destination = {social_account_id: 'acc-2', content_type: 'instagram_reel', meta: {share_to_feed: true}};

describe('repurpose tools', () => {
  it('lists eleven tools, annotated, and hides all but the reads in read-only mode', async () => {
    const {client, close} = await connect();
    const {tools} = await client.listTools();
    const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
    expect([...READ, ...WRITE, ...DESTRUCTIVE]).toHaveLength(11);
    for (const name of READ) expect(byName[name]?.annotations).toMatchObject({readOnlyHint: true, destructiveHint: false});
    for (const name of WRITE) expect(byName[name]?.annotations).toMatchObject({readOnlyHint: false, destructiveHint: false});
    for (const name of DESTRUCTIVE) expect(byName[name]?.annotations).toMatchObject({destructiveHint: true});
    for (const name of [...READ, ...WRITE, ...DESTRUCTIVE]) expect(byName[name]?.description, name).toMatch(/\*\*Purpose:\*\*/);
    await close();
    const ro = await connect({...config, readOnly: true});
    const names = (await ro.client.listTools()).tools.map(tool => tool.name);
    expect(READ.every(name => names.includes(name))).toBe(true);
    expect([...WRITE, ...DESTRUCTIVE].some(name => names.includes(name))).toBe(false);
    await ro.close();
  });

  it('creates with the watched format, the mode and the destination meta, and updates by replacing the destinations', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    await client.callTool({name: 'plunk_create_repurpose', arguments: {source_social_account_id: 'acc-1', source_format: 'video', publish_mode: 'draft', destinations: [destination]}});
    expect(calls[0]).toMatchObject({method: 'POST', body: {source_social_account_id: 'acc-1', source_format: 'video', publish_mode: 'draft', destinations: [destination]}});
    expect(calls[0]!.url.pathname).toBe('/social/repurposes');
    await client.callTool({name: 'plunk_update_repurpose', arguments: {repurposeId: 'r1', destinations: [destination]}});
    expect(calls[1]).toMatchObject({method: 'PUT', body: {destinations: [destination]}});
    expect(calls[1]!.url.pathname).toBe('/social/repurposes/r1');
    await close();
  });

  it('activate, pause, resume and disable move the status through the action routes; get and delete use the id', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    for (const action of ['activate', 'pause', 'resume', 'disable']) await client.callTool({name: `plunk_${action}_repurpose`, arguments: {repurposeId: 'r 1'}});
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual(['POST /social/repurposes/r%201/activate', 'POST /social/repurposes/r%201/pause', 'POST /social/repurposes/r%201/resume', 'POST /social/repurposes/r%201/disable']);
    await client.callTool({name: 'plunk_get_repurpose', arguments: {repurposeId: 'r1'}});
    expect(calls[4]).toMatchObject({method: 'GET'});
    mockApi(204);
    const deleted = await client.callTool({name: 'plunk_delete_repurpose', arguments: {repurposeId: 'r1'}});
    expect(JSON.stringify(deleted.content)).toContain('deleted');
    await close();
  });

  it('the list and items tools page with a cursor; the source formats tool lists what can be watched', async () => {
    const calls = mockApi(200, {success: true, data: [{id: 'a'}], nextCursor: 'next'});
    const {client, close} = await connect();
    const listed = await client.callTool({name: 'plunk_list_repurposes', arguments: {limit: 1}});
    expect(JSON.stringify(listed.content)).toContain('next');
    await client.callTool({name: 'plunk_list_repurpose_items', arguments: {repurposeId: 'r1', cursor: 'c1'}});
    expect(calls[1]!.url.pathname).toBe('/social/repurposes/r1/items');
    expect(calls[1]!.url.searchParams.get('cursor')).toBe('c1');
    await client.callTool({name: 'plunk_list_repurpose_source_formats', arguments: {}});
    expect(calls[2]!.url.pathname).toBe('/social/repurposes/source-formats');
    await close();
  });

  it('an API refusal reaches the agent as an error with its message (another workspace, a source that is not usable, a transition not offered)', async () => {
    mockApi(422, {success: false, message: 'The account to watch is not connected. Reconnect it first.', errors: [{field: 'source_social_account_id', code: 'source_unusable', message: 'x'}]});
    const {client, close} = await connect();
    const result = await client.callTool({name: 'plunk_activate_repurpose', arguments: {repurposeId: 'r1'}});
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('not connected');
    await close();
  });
});
