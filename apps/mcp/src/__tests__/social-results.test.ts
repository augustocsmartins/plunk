/** The results tools through a real MCP client against the real server, with only the Plunk API mocked. */
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {afterEach, describe, expect, it, vi} from 'vitest';

import type {PlunkMcpConfig} from '../config.js';
import {buildServer} from '../server.js';

const config: PlunkMcpConfig = {apiKey: 'sk_test', apiUrl: 'https://api.example.com', readOnly: false};
const TOOLS = ['plunk_get_social_insights', 'plunk_get_channel_insights', 'plunk_list_channel_publications', 'plunk_get_post_metrics'];

async function connect(cfg: PlunkMcpConfig = config) {
  const handler = createMcpHandler(() => buildServer(cfg));
  const transport = new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), {fetch: (url: string | URL | Request, init?: RequestInit) => handler.fetch(new Request(url, init))});
  const client = new Client({name: 'test-harness', version: '1.0.0'});
  await client.connect(transport);
  return {client, close: async () => { await client.close(); await handler.close(); }};
}

function mockApi(body: unknown = {success: true, data: {ok: true}}) {
  const calls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    const target = String(url instanceof Request ? url.url : url);
    if (!target.startsWith('https://api.example.com')) throw new Error(`unexpected fetch to ${target}`);
    calls.push(target);
    return new Response(JSON.stringify(body), {status: 200, headers: {'Content-Type': 'application/json'}});
  });
  return calls;
}

afterEach(() => vi.restoreAllMocks());

describe('social results tools', () => {
  it('lists four read-only tools, also in read-only mode', async () => {
    for (const readOnly of [false, true]) {
      const {client, close} = await connect({...config, readOnly});
      const {tools} = await client.listTools();
      const mine = tools.filter(tool => TOOLS.includes(tool.name));
      expect(mine.map(tool => tool.name).sort()).toEqual([...TOOLS].sort());
      for (const tool of mine) expect(tool.annotations).toMatchObject({readOnlyHint: true, destructiveHint: false});
      await close();
    }
  });

  it('reads the workspace report with the period and the filters', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    const result = await client.callTool({name: 'plunk_get_social_insights', arguments: {range: 'custom', start: '2026-11-01', end: '2026-11-30', channels: ['c1', 'c2'], labels: ['l1'], untagged: true}});
    expect(result.isError).toBeFalsy();
    const url = new URL(calls[0]!);
    expect(url.pathname).toBe('/analytics/social');
    expect(Object.fromEntries(url.searchParams)).toEqual({range: 'custom', start: '2026-11-01', end: '2026-11-30', channels: 'c1,c2', labels: 'l1', untagged: '1'});
    await close();
  });

  it('reads a channel, its best posts and a post\'s metrics from their routes', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    await client.callTool({name: 'plunk_get_channel_insights', arguments: {channelId: 'c 1'}});
    await client.callTool({name: 'plunk_list_channel_publications', arguments: {channelId: 'c1', sort: 'comments', limit: 5}});
    await client.callTool({name: 'plunk_get_post_metrics', arguments: {publicationId: 'p1'}});
    expect(calls.map(call => new URL(call).pathname)).toEqual(['/analytics/social/channels/c%201', '/analytics/social/channels/c1/publications', '/analytics/social/publications/p1']);
    expect(new URL(calls[1]!).searchParams.get('sort')).toBe('comments');
    expect(new URL(calls[1]!).searchParams.get('limit')).toBe('5');
    await close();
  });

  it('turns an API error into a readable tool error', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({success: false, error: {code: 'NOT_FOUND', message: 'Social channel not found', statusCode: 404}}), {status: 404, headers: {'Content-Type': 'application/json'}}));
    const {client, close} = await connect();
    const result = await client.callTool({name: 'plunk_get_channel_insights', arguments: {channelId: 'x'}});
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('Social channel not found');
    await close();
  });
});
