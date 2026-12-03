/** A scripted provider: routes answer by URL, every request is recorded, and an unscripted request fails the test. */
import {GraphClient} from '../../../publishing/GraphClient.js';
import type {CollectorAccount} from '../../CollectorRegistry.js';
import type {CollectorContext} from '../types.js';

export type Answer = {status?: number; body?: unknown; headers?: Record<string, string>} | ((url: URL, init: RequestInit) => Answer);
export interface Route {
  match: RegExp | string;
  answer: Answer;
  /** Answers once, then the next matching route is used. */
  once?: boolean;
}

export function provider(routes: Route[]) {
  const calls: Array<{url: URL; init: RequestInit}> = [];
  const remaining = [...routes];
  const fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({url, init});
    const target = decodeURIComponent(`${url.origin}${url.pathname}${url.search}`);
    const index = remaining.findIndex(route => (typeof route.match === 'string' ? target.includes(route.match) : route.match.test(target)));
    if (index < 0) throw new Error(`Unscripted request: ${url}`);
    const route = remaining[index]!;
    if (route.once) remaining.splice(index, 1);
    const answer = typeof route.answer === 'function' ? route.answer(url, init) : route.answer;
    return new Response(answer.body === undefined ? '{}' : JSON.stringify(answer.body), {status: answer.status ?? 200, headers: answer.headers});
  }) as typeof globalThis.fetch;
  const context = (baseUrl: string, now = new Date('2026-12-02T12:00:00Z')): CollectorContext => ({client: new GraphClient('token', {fetch, sleep: async () => undefined}), baseUrl, now});
  return {fetch, calls, context, paths: () => calls.map(call => `${call.url.pathname}${call.url.search}`)};
}

export const account = (platform: string, over: Partial<CollectorAccount> = {}): CollectorAccount => ({id: 'acc-1', workspaceId: 'ws-1', platform, platformUserId: '1784', scopes: [], metaLogin: 'INSTAGRAM', ...over});
