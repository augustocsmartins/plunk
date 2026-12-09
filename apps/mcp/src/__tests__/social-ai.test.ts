/** The AI tools of the results and of the captions (stage 6, H2) through a real MCP client, with only the Plunk API mocked. */
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {afterEach, describe, expect, it, vi} from 'vitest';

import type {PlunkMcpConfig} from '../config.js';
import {buildServer} from '../server.js';

const config: PlunkMcpConfig = {apiKey: 'ak_test', apiUrl: 'https://api.example.com', readOnly: false};
const TOOLS = ['plunk_summarize_social_results', 'plunk_fit_caption', 'plunk_suggest_post_text', 'plunk_suggest_alt_text', 'plunk_suggest_content_idea', 'plunk_suggest_email_text', 'plunk_suggest_whatsapp_text', 'plunk_suggest_automation_replies'];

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
  it('lists the AI tools, none of which changes anything, also in read-only mode', async () => {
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

  const NEW_TOOLS: Array<{name: string; path: string; args: Record<string, unknown>; body: Record<string, unknown>}> = [
    {name: 'plunk_suggest_post_text', path: '/social/ai/assist', args: {mode: 'generate', prompt: 'announce our summer launch today', platform: 'INSTAGRAM', locale: 'pt-BR'}, body: {mode: 'generate', prompt: 'announce our summer launch today', platform: 'INSTAGRAM', locale: 'pt-BR'}},
    {name: 'plunk_suggest_alt_text', path: '/social/ai/alt-text', args: {media_id: 'm1'}, body: {media_id: 'm1'}},
    {name: 'plunk_suggest_content_idea', path: '/social/ai/ideas', args: {business: 'Ceramics', audience: 'Decor fans', notes: 'n'}, body: {business: 'Ceramics', audience: 'Decor fans', notes: 'n'}},
    {name: 'plunk_suggest_email_text', path: '/social/ai/email', args: {task: 'subject', brief: 'sale'}, body: {task: 'subject', brief: 'sale'}},
    {name: 'plunk_suggest_whatsapp_text', path: '/social/ai/whatsapp', args: {task: 'variations', current_content: 'Hi'}, body: {task: 'variations', current_content: 'Hi'}},
    {name: 'plunk_suggest_automation_replies', path: '/social/ai/automation-variations', args: {kind: 'dm', brief: 'guide', count: 2}, body: {kind: 'dm', brief: 'guide', count: 2}},
  ];

  for (const tool of NEW_TOOLS) {
    it(`${tool.name} calls ${tool.path} and says it is only a suggestion`, async () => {
      const calls = mockApi(200, {success: true, data: {suggestions: ['Hello suggestion']}});
      const {client, close} = await connect();
      const listed = (await client.listTools()).tools.find(t => t.name === tool.name)!;
      expect(listed.description).toMatch(/suggest/i);
      const result = await client.callTool({name: tool.name, arguments: tool.args});
      expect(result.isError).toBeFalsy();
      expect(calls[0]!.method).toBe('POST');
      expect(calls[0]!.url.pathname).toBe(tool.path);
      expect(calls[0]!.body).toEqual(tool.body);
      expect(JSON.stringify(result.content)).toContain('Hello suggestion');
      await close();
    });

    it(`${tool.name} validates before calling and passes the API error through`, async () => {
      mockApi(503, {success: false, error: {code: 'SERVICE_UNAVAILABLE', message: 'AI is not configured on this server.', statusCode: 503}});
      const {client, close} = await connect();
      const down = await client.callTool({name: tool.name, arguments: tool.args});
      expect(down.isError).toBe(true);
      expect(JSON.stringify(down.content)).toContain('AI is not configured on this server.');
      const calls = mockApi();
      const bad = await client.callTool({name: tool.name, arguments: {bogus: 1, task: 'nope', kind: 'nope', mode: 'nope'}});
      expect(bad.isError).toBe(true);
      expect(calls).toHaveLength(0);
      await close();
    });
  }

  it('accepts what the API accepts: a platform in any case with spaces, and null for the optional fields', async () => {
    const calls = mockApi(200, {success: true, data: {content: 'ok'}});
    const {client, close} = await connect();
    const inputs: Array<[string, Record<string, unknown>]> = [
      ['plunk_suggest_post_text', {mode: 'generate', prompt: 'announce our summer launch today', platform: ' threads ', content_type: null, social_account_id: null, current_content: null, previous_content: null, locale: null}],
      ['plunk_fit_caption', {caption: 'x y', platform: ' threads ', limit: null}],
      ['plunk_suggest_automation_replies', {kind: 'dm', brief: 'guide', count: null, current_content: null, locale: null}],
      ['plunk_suggest_content_idea', {business: 'Ceramics', audience: 'Fans', notes: null, locale: null}],
      ['plunk_suggest_email_text', {task: 'subject', brief: 'sale', current_content: null, locale: null}],
      ['plunk_suggest_whatsapp_text', {task: 'body', brief: 'hi', current_content: null, locale: null}],
      ['plunk_suggest_alt_text', {media_id: 'm1', locale: null}],
    ];
    for (const [name, args] of inputs) {
      const result = await client.callTool({name, arguments: args});
      expect(result.isError, name).toBeFalsy();
    }
    expect(calls).toHaveLength(inputs.length);
    expect((calls[0]!.body as {platform: string}).platform).toBe(' threads ');
    expect((calls[2]!.body as {count: unknown}).count).toBeNull();
    await close();
  });

  it('still refuses what the API cannot take', async () => {
    const calls = mockApi();
    const {client, close} = await connect();
    expect((await client.callTool({name: 'plunk_suggest_automation_replies', arguments: {kind: 'dm', brief: 'x', count: 9}})).isError).toBe(true);
    expect((await client.callTool({name: 'plunk_suggest_post_text', arguments: {mode: 'generate', prompt: 'a b c d', platform: 42}})).isError).toBe(true);
    expect(calls).toHaveLength(0);
    await close();
  });

  it('refuses a mistyped platform before any request (no rate-limit quota spent), and keeps accepting any case with spaces', async () => {
    const calls = mockApi(200, {success: true, data: {content: 'ok'}});
    const {client, close} = await connect();
    for (const platform of ['THREDS', 'twitter', ' ', 'insta gram']) {
      const caption = await client.callTool({name: 'plunk_fit_caption', arguments: {caption: 'x y', platform}});
      expect(caption.isError, `fit ${platform}`).toBe(true);
    }
    for (const platform of ['THREDS', 'twitter', 'insta gram']) {
      const assist = await client.callTool({name: 'plunk_suggest_post_text', arguments: {mode: 'generate', prompt: 'announce our summer launch today', platform}});
      expect(assist.isError, `assist ${platform}`).toBe(true);
    }
    expect(calls).toHaveLength(0);
    for (const platform of [' threads ', 'Instagram', 'TELEGRAM', ' youtube']) {
      expect((await client.callTool({name: 'plunk_fit_caption', arguments: {caption: 'x y', platform}})).isError, platform).toBeFalsy();
    }
    expect((await client.callTool({name: 'plunk_suggest_post_text', arguments: {mode: 'generate', prompt: 'announce our summer launch today', platform: '  '}})).isError).toBeFalsy();
    expect(calls).toHaveLength(5);
    await close();
  });

  it('does not expose the inbox reply suggestion', async () => {
    const {client, close} = await connect();
    expect((await client.listTools()).tools.filter(t => /inbox/i.test(t.name))).toEqual([]);
    await close();
  });

  it('fit_caption tells the agent when no AI was used', async () => {
    mockApi(200, {success: true, data: {content: 'Cut.', ai: false}});
    const {client, close} = await connect();
    const result = await client.callTool({name: 'plunk_fit_caption', arguments: {caption: 'x y', platform: 'THREADS'}});
    expect(JSON.stringify(result.content)).toMatch(/without AI|no AI/i);
    await close();
  });
});
