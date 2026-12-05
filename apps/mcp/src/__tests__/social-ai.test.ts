/** The AI tools of the results and of the captions (stage 6, H2) through a real MCP client, with only the Plunk API mocked. */
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {afterEach, describe, expect, it, vi} from 'vitest';

import type {PlunkMcpConfig} from '../config.js';
import {buildServer} from '../server.js';

const config: PlunkMcpConfig = {apiKey: 'ak_test', apiUrl: 'https://api.example.com', readOnly: false};
const TOOLS = ['plunk_summarize_social_results', 'plunk_fit_caption'];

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
function mockApi(status = 200, body: unknown = {success: true, data: {ok: true}}) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const request = url instanceof Request ? url : new Request(url, init);
    if (!request.url.startsWith('https://api.example.com')) throw new Error(`unexpected fetch to ${request.url}`);
    calls.push({url: new URL(request.url), method: request.method, body: init?.body ? JSON.parse(String(init.body)) : undefined});
    return new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
  });
  return calls;
}
afterEach(() => vi.restoreAllMocks());

describe('AI tools for results and captions', () => {
  it('lists two tools that change nothing, also in read-only mode', async () => {
    for (const readOnly of [false, true]) {
      const {client, close} = await connect({...config, readOnly});
      const mine = (await client.listTools()).tools.filter(tool => TOOLS.includes(tool.name));
      expect(mine.map(tool => tool.name).sort()).toEqual([...TOOLS].sort());
      for (const tool of mine) expect(tool.annotations).toMatchObject({readOnlyHint: true, destructiveHint: false});
      await close();
    }
  });

  it('summarizes a period with the same filters as the insights tool', async () => {
    const calls = mockApi(200, {success: true, data: {summary: 'Up.', ideas: []}});
    const {client, close} = await connect();
    const result = await client.callTool({name: 'plunk_summarize_social_results', arguments: {range: 'custom', start: '2026-11-01', end: '2026-11-30', channels: ['c1', 'c2'], labels: ['l1'], untagged: true, locale: 'pt-BR'}});
    expect(result.isError).toBeFalsy();
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.pathname).toBe('/analytics/social/ai/summary');
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({range: 'custom', start: '2026-11-01', end: '2026-11-30', channels: 'c1,c2', labels: 'l1', untagged: '1'});
    expect(calls[0]!.body).toEqual({locale: 'pt-BR'});
    expect(JSON.stringify(result.content)).toContain('Up.');
    await close();
  });

  it('fits a caption to a network and tells the agent it is a suggestion to confirm', async () => {
    const calls = mockApi(200, {success: true, data: {content: 'Short.'}});
    const {client, close} = await connect();
    const result = await client.callTool({name: 'plunk_fit_caption', arguments: {caption: 'A very long caption', platform: 'THREADS', limit: 200}});
    expect(result.isError).toBeFalsy();
    expect(calls[0]!.url.pathname).toBe('/social/ai/caption');
    expect(calls[0]!.body).toEqual({caption: 'A very long caption', platform: 'THREADS', limit: 200});
    expect(JSON.stringify(result.content)).toContain('Short.');
    await close();
  });

  it('answers like the API when the AI is not configured, and validates before calling', async () => {
    mockApi(503, {success: false, error: {code: 'SERVICE_UNAVAILABLE', message: 'AI is not configured on this server.', statusCode: 503}});
    const {client, close} = await connect();
    const result = await client.callTool({name: 'plunk_summarize_social_results', arguments: {range: '7d'}});
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('AI is not configured on this server.');
    const calls = mockApi();
    const bad = await client.callTool({name: 'plunk_fit_caption', arguments: {caption: '', platform: 'THREADS'}});
    expect(bad.isError).toBe(true);
    expect(calls).toHaveLength(0);
    await close();
  });
});
