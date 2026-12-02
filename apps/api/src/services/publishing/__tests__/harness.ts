import {vi} from 'vitest';

import {GraphClient} from '../GraphClient.js';
import {type InstagramPost, InstagramPublisher, type PublishResult} from '../InstagramPublisher.js';
import {MediaTransforms, type MediaTransformConfig} from '../../media/MediaTransforms.js';
import type {PostContext} from '../PublishCheckpoint.js';

export const IG = '17841400000000000';
export const MEDIA_BASE = 'https://media.example.com';
export const INSTAGRAM_BASE = 'https://graph.instagram.com/v25.0';
export const FACEBOOK_BASE = 'https://graph.facebook.com/v25.0';
export const TRANSFORMS: MediaTransformConfig = {transformBaseUrl: MEDIA_BASE, storyComposerUrl: 'https://story.example.workers.dev'};

export interface Call {
  key: string;
  method: string;
  url: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Makes the request fail before an answer, as a dropped connection does. */
  drop?: true;
}

export const ok = (body: unknown, extra: Partial<Reply> = {}): Reply => ({status: 200, body, ...extra});
export const fail = (status: number, body: unknown, headers?: Record<string, string>): Reply => ({status, body, headers});
export const graphError = (code: number, subcode?: number, extra: Record<string, unknown> = {}, status = 400): Reply => ({
  status,
  body: {error: {message: 'Graph said no', code, ...(subcode === undefined ? {} : {error_subcode: subcode}), ...extra}},
});
export const dropped: Reply = {drop: true};

/** A scripted Graph: routes are `METHOD /path` (without the version); a list is consumed in order, the last reply repeats. */
export function scriptedGraph(script: Record<string, Reply | Reply[]>) {
  const calls: Call[] = [];
  const queues = new Map(Object.entries(script).map(([key, replies]) => [key, Array.isArray(replies) ? [...replies] : [replies]]));
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const key = `${method} ${url.pathname.replace(/^\/v[\d.]+/, '')}`;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const raw = typeof init?.body === 'string' ? init.body : '';
    const body = headers['Content-Type'] === 'application/x-www-form-urlencoded' ? Object.fromEntries(new URLSearchParams(raw)) : raw === '' ? {} : (JSON.parse(raw) as Record<string, unknown>);
    calls.push({key, method, url: String(input), query: Object.fromEntries(url.searchParams), headers, body});
    const queue = queues.get(key);
    const reply = queue === undefined ? {status: 404, body: {error: {code: 100, message: `unscripted ${key}`}}} : queue.length > 1 ? queue.shift()! : queue[0]!;
    if (reply.drop) throw new TypeError('fetch failed');
    return new Response(JSON.stringify(reply.body ?? {}), {status: reply.status ?? 200, headers: reply.headers});
  });
  return {fetch, calls, count: (key: string) => calls.filter(call => call.key === key).length, last: (key: string) => calls.filter(call => call.key === key).at(-1)!};
}

export const item = (kind: 'image' | 'video' = 'image', overrides: Record<string, unknown> = {}) => {
  const n = Math.random().toString(36).slice(2, 8);
  const ext = kind === 'image' ? 'jpg' : 'mp4';
  return {
    id: `media-${n}`,
    path: `plunk/w1/${n}.${ext}`,
    url: `${MEDIA_BASE}/plunk/w1/${n}.${ext}`,
    type: kind,
    mime_type: kind === 'image' ? 'image/jpeg' : 'video/mp4',
    original_filename: `${n}.${ext}`,
    size: 1000,
    meta: kind === 'image' ? {width: 1080, height: 1350} : {width: 1080, height: 1920, duration: 20},
    ...overrides,
  };
};

export interface PostOptions {
  contentType?: string;
  content?: string | null;
  media?: unknown[];
  meta?: Record<string, unknown>;
  errorContext?: PostContext | null;
  metaLogin?: 'INSTAGRAM' | 'UNIFIED';
  scopes?: unknown;
}

export const makePost = (options: PostOptions = {}): InstagramPost => ({
  id: 'post-1',
  content: options.content === undefined ? 'Hello world' : options.content,
  contentType: options.contentType ?? 'instagram_feed',
  meta: options.meta ?? {},
  media: options.media ?? [item()],
  errorContext: options.errorContext ?? null,
  account: {platformUserId: IG, platform: 'INSTAGRAM', metaLogin: options.metaLogin ?? 'INSTAGRAM', scopes: options.scopes ?? []},
});

export function publisherFor(graph: ReturnType<typeof scriptedGraph>, options: {baseUrl?: string; token?: string; transforms?: MediaTransformConfig} = {}) {
  const written: PostContext[] = [];
  const logs: Array<{level: string; message: string}> = [];
  const publisher = new InstagramPublisher({
    client: new GraphClient(options.token ?? 'ig-token', {fetch: graph.fetch as unknown as typeof globalThis.fetch, sleep: async () => undefined, retryDelayMs: 0}),
    baseUrl: options.baseUrl ?? INSTAGRAM_BASE,
    transforms: new MediaTransforms(options.transforms ?? TRANSFORMS),
    writeContext: async (_postId, context) => void written.push(JSON.parse(JSON.stringify(context)) as PostContext),
    log: {warn: message => void logs.push({level: 'warn', message}), error: message => void logs.push({level: 'error', message})},
  });
  return {publisher, written, logs};
}

/** The routes of a publish that goes straight through. */
export const happyPath = (extra: Record<string, Reply | Reply[]> = {}): Record<string, Reply | Reply[]> => ({
  [`POST /${IG}/media`]: ok({id: 'container-1'}),
  'GET /container-1': ok({status_code: 'FINISHED'}),
  [`POST /${IG}/media_publish`]: ok({id: 'media-99'}),
  'GET /media-99': ok({permalink: 'https://www.instagram.com/p/abc/'}),
  ...extra,
});

export async function publishWith(post: InstagramPost, script: Record<string, Reply | Reply[]> = happyPath(), options: Parameters<typeof publisherFor>[1] = {}) {
  const graph = scriptedGraph(script);
  const harness = publisherFor(graph, options);
  let result: PublishResult | undefined;
  let error: unknown;
  try {
    result = await harness.publisher.publish(post);
  } catch (caught) {
    error = caught;
  }
  return {graph, result, error, ...harness};
}

export const containerBody = (graph: ReturnType<typeof scriptedGraph>, index = 0): Record<string, unknown> => graph.calls.filter(call => call.key === `POST /${IG}/media`)[index]!.body;
