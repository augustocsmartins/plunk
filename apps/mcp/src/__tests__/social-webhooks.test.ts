/** The webhook and API key tools (TryPost `WebhookToolTest`, `ApiKeyToolTest`, `ToolAnnotationsTest`) through a real MCP client, with only the Plunk API mocked. */
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {afterEach, describe, expect, it, vi} from 'vitest';

import type {PlunkMcpConfig} from '../config.js';
import {buildServer} from '../server.js';

const config: PlunkMcpConfig = {apiKey: 'ak_test', apiUrl: 'https://api.example.com', readOnly: false};
const READ = ['plunk_list_webhooks', 'plunk_get_webhook', 'plunk_list_webhook_logs', 'plunk_list_api_keys'];
const WRITE = ['plunk_create_webhook', 'plunk_update_webhook', 'plunk_send_webhook_test', 'plunk_replay_webhook_log'];
const DESTRUCTIVE = ['plunk_delete_webhook', 'plunk_rotate_webhook_secret', 'plunk_delete_api_key'];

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
  authorization: string | null;
}
function mockApi(status = 200, body: unknown = {success: true, data: {ok: true}, nextCursor: null}) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const request = url instanceof Request ? url : new Request(url, init);
    if (!request.url.startsWith('https://api.example.com')) throw new Error(`unexpected fetch to ${request.url}`);
    calls.push({url: new URL(request.url), method: request.method, body: init?.body ? JSON.parse(String(init.body)) : undefined, authorization: request.headers.get('authorization')});
    return new Response(status === 204 ? null : JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
  });
  return calls;
}
afterEach(() => vi.restoreAllMocks());

describe('webhook and API key tools', () => {
  it('annotates reads, writes and destructive calls, and hides all but the reads in read-only mode', async () => {
    const {client, close} = await connect();
    const {tools} = await client.listTools();
    const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
    for (const name of READ) expect(byName[name]?.annotations).toMatchObject({readOnlyHint: true, destructiveHint: false});
    for (const name of WRITE) expect(byName[name]?.annotations).toMatchObject({readOnlyHint: false, destructiveHint: false});
    for (const name of DESTRUCTIVE) expect(byName[name]?.annotations).toMatchObject({readOnlyHint: false, destructiveHint: true});
    for (const name of [...READ, ...WRITE, ...DESTRUCTIVE]) expect(byName[name]?.description, name).toMatch(/\*\*Purpose:\*\*/);
    await close();
    const ro = await connect({...config, readOnly: true});
    const names = (await ro.client.listTools()).tools.map(tool => tool.name);
    expect(READ.every(name => names.includes(name))).toBe(true);
    expect([...WRITE, ...DESTRUCTIVE].some(name => names.includes(name))).toBe(false);
    await ro.close();
  });

  it('lists with a cursor and signs with the key', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    await client.callTool({name: 'plunk_list_webhooks', arguments: {cursor: 'abc', limit: 10}});
    expect(calls[0]!.url.pathname).toBe('/social/webhooks');
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({cursor: 'abc', limit: '10'});
    expect(calls[0]!.authorization).toBe('Bearer ak_test');
    await close();
  });

  it('creates and updates with the body, and refuses a wildcard event', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    await client.callTool({name: 'plunk_create_webhook', arguments: {endpoint: 'https://hooks.example.com/in', events: ['post.published']}});
    await client.callTool({name: 'plunk_update_webhook', arguments: {webhookId: 'w1', status: 'enabled'}});
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual(['POST /social/webhooks', 'PUT /social/webhooks/w1']);
    expect(calls[0]!.body).toEqual({endpoint: 'https://hooks.example.com/in', events: ['post.published']});
    expect(calls[1]!.body).toEqual({status: 'enabled'});
    const bad = await client.callTool({name: 'plunk_create_webhook', arguments: {endpoint: 'https://hooks.example.com/in', events: ['*']}});
    expect(bad.isError).toBe(true);
    expect(calls).toHaveLength(2);
    await close();
  });

  it('tests, rotates, reads logs, replays and deletes on the routes of the API', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    await client.callTool({name: 'plunk_send_webhook_test', arguments: {webhookId: 'w1'}});
    await client.callTool({name: 'plunk_rotate_webhook_secret', arguments: {webhookId: 'w1'}});
    await client.callTool({name: 'plunk_list_webhook_logs', arguments: {webhookId: 'w1', limit: 5}});
    await client.callTool({name: 'plunk_replay_webhook_log', arguments: {webhookId: 'w1', logId: 'l1'}});
    await client.callTool({name: 'plunk_get_webhook', arguments: {webhookId: 'w 1'}});
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual([
      'POST /social/webhooks/w1/send-test',
      'POST /social/webhooks/w1/rotate-secret',
      'GET /social/webhooks/w1/logs',
      'POST /social/webhooks/w1/logs/l1/replay',
      'GET /social/webhooks/w%201',
    ]);
    await close();
  });

  it('deletes a webhook and revokes an API key (204)', async () => {
    const calls = mockApi(204);
    const {client, close} = await connect();
    expect((await client.callTool({name: 'plunk_delete_webhook', arguments: {webhookId: 'w1'}})).isError).toBeFalsy();
    expect((await client.callTool({name: 'plunk_delete_api_key', arguments: {apiKeyId: 'k1'}})).isError).toBeFalsy();
    expect(calls.map(call => `${call.method} ${call.url.pathname}`)).toEqual(['DELETE /social/webhooks/w1', 'DELETE /api-keys/k1']);
    await close();
  });

  it('lists API keys, and a member key is refused with a readable message', async () => {
    mockApi(403, {success: false, error: {code: 'FORBIDDEN', message: 'You need admin access', statusCode: 403}});
    const {client, close} = await connect();
    const result = await client.callTool({name: 'plunk_list_api_keys', arguments: {}});
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('You need admin access');
    await close();
  });
});
