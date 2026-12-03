/**
 * Shared by the social tool modules (stage 6, block E): the tool descriptions in the **Purpose / NOT for / Returns / Key trigger phrases** form
 * of the other modules (TryPost `ToolDocumentationTest`), the annotations, and one small runner that resolves the workspace of the key once.
 * The posts, channels, labels, signatures and ideas live under `/workspaces/{id}/...`; a key knows only its workspace, so the id comes from
 * `GET /social/workspace` (kept per key).
 */

import type {McpServer, ToolAnnotations} from '@modelcontextprotocol/server';
import * as z from 'zod';

import type {PlunkClient} from '../client.js';

import {jsonResult, paginationHint, register, runTool, type ToolContext, type ToolResult} from './shared.js';

export const READ_ONLY: ToolAnnotations = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false};
export const WRITE: ToolAnnotations = {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true};
export const UPDATE: ToolAnnotations = {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true};
export const DESTRUCTIVE: ToolAnnotations = {readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false};

export const cursor = z.string().optional().describe('`nextCursor` of the previous page.');
export const limit = z.number().int().min(1).max(100).optional().describe('Items per page.');
export const uuid = (what: string) => z.string().describe(`${what} (id).`);

export interface Doc {
  purpose: string;
  notFor?: string;
  returns?: string;
  triggers?: string;
}

export function describeTool({purpose, notFor, returns, triggers}: Doc): string {
  return [`**Purpose:** ${purpose}`, notFor ? `**NOT for:** ${notFor}` : null, returns ? `**Returns:** ${returns}` : null, triggers ? `**Key trigger phrases:** ${triggers}` : null].filter(Boolean).join('\n');
}

export interface Api {
  /** The id of the workspace the key belongs to. */
  workspace(): Promise<string>;
  get<T = unknown>(path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T>;
  send<T = unknown>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T>;
}

const workspaceCache = new Map<string, string>();

export function apiFor(ctx: ToolContext, client: PlunkClient): Api {
  return {
    async workspace() {
      const key = ctx.workspaces.current().apiKey ?? '';
      const known = workspaceCache.get(key);
      if (known) return known;
      const id = (await client.request<{data: {id: string}}>({path: '/social/workspace'})).data.id;
      workspaceCache.set(key, id);
      return id;
    },
    get: (path, query) => client.request({path, query}),
    send: (method, path, body) => client.request({method, path, body}),
  };
}

export type Run<I> = (input: I, api: Api) => Promise<{summary: string; data?: unknown; cursor?: string | null}>;

export interface Spec<S extends z.ZodObject> {
  name: string;
  title: string;
  doc: Doc;
  input: S;
  annotations: ToolAnnotations;
  run: Run<z.infer<S>>;
}

/** Declares one tool; the result carries the summary, the data and, for a page, the hint to read the next one. */
export function defineTool<S extends z.ZodObject>(ctx: ToolContext, client: PlunkClient, spec: Spec<S>): void {
  const api = apiFor(ctx, client);
  register(ctx, spec.name, {title: spec.title, description: describeTool(spec.doc), inputSchema: spec.input, annotations: spec.annotations}, (async (input: z.infer<S>): Promise<ToolResult> =>
    runTool(async () => {
      const out = await spec.run(input, api);
      return jsonResult(`${out.summary}${paginationHint(Boolean(out.cursor), out.cursor)}`, out.data ?? {ok: true});
    })) as never);
}

export const enc = encodeURIComponent;
export type {McpServer};
