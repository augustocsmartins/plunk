import {afterEach, beforeEach, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {resetTransport, setResolver, setTransport} from '../../webhooks/SafeHttp.js';
import {resetGetTransport, setGetTransport, type RawResponse} from '../SafeFetch.js';

export const prisma = getPrismaClient();

export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
}

export interface FakeNet {
  /** Every request, as `address url`. */
  requests: string[];
  routes: Map<string, Reply | Error>;
  /** Hosts the resolver answers with a private address. */
  privateHosts: Set<string>;
}

/** A resolver that answers a public address (a private one for `privateHosts`) and a transport that serves `routes` by exact url. */
export function wireFeedNet(): FakeNet {
  const net: FakeNet = {requests: [], routes: new Map(), privateHosts: new Set(['localhost'])};
  setResolver(async host => (net.privateHosts.has(host) ? '10.0.0.5' : '93.184.216.34'));
  setTransport((async () => ({status: 200, body: ''})) as never);
  setGetTransport(async ({endpoint, maxBytes, prefix}): Promise<RawResponse> => {
    const url = endpoint.url.toString();
    net.requests.push(`${endpoint.address} ${url}`);
    const route = net.routes.get(url);
    if (route === undefined) return {status: 404, headers: {}, body: Buffer.alloc(0), truncated: false};
    if (route instanceof Error) throw route;
    const body = Buffer.isBuffer(route.body) ? route.body : Buffer.from(route.body ?? '');
    const truncated = prefix && body.length > maxBytes;
    return {status: route.status ?? 200, headers: route.headers ?? {}, body: truncated ? body.subarray(0, maxBytes) : body, truncated};
  });
  return net;
}

export const unwireFeedNet = (): void => {
  resetGetTransport();
  resetTransport();
  vi.restoreAllMocks();
  vi.useRealTimers();
};

export const useFeedNet = (): {net: () => FakeNet} => {
  let current: FakeNet;
  beforeEach(() => void (current = wireFeedNet()));
  afterEach(unwireFeedNet);
  return {net: () => current};
};

export const rssBody = (title: string, items: Array<{guid?: string; title: string; link?: string; date?: string; image?: string}> = [{guid: 'g1', title: 'One', link: 'https://example.com/one'}], link = 'https://example.com/') =>
  `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>${title}</title><link>${link}</link>${items
    .map(item => `<item>${item.guid ? `<guid>${item.guid}</guid>` : ''}<title>${item.title}</title>${item.link ? `<link>${item.link}</link>` : ''}${item.date ? `<pubDate>${item.date}</pubDate>` : ''}${item.image ? `<media:thumbnail url="${item.image}"/>` : ''}</item>`)
    .join('')}</channel></rss>`;

export async function scene(role: 'ADMIN' | 'MEMBER' | 'OWNER' = 'ADMIN') {
  const {user, workspace} = await factories.createUserWithWorkspace();
  if (role !== 'ADMIN') await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role}});
  return {user, workspace};
}

import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';

import {HttpException} from '../../../exceptions/index.js';
import {jwt} from '../../../middleware/auth.js';
import {rssQueue} from '../../Stage6Queues.js';

export const asUser = (userId: string, workspaceId: string) => ({Cookie: `next_token=${jwt.sign(userId)}`, 'X-Workspace-Id': workspaceId});

/** An express app with the given controllers and the error shape of the API. */
export function appWith(...controllers: object[]) {
  class TestServer extends Server {
    constructor() {
      super();
      this.app.use(json());
      this.app.use(cookieParser());
      this.addControllers(controllers as never);
      this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
        res.status(error instanceof HttpException ? error.code : 500).json({success: false, message: (error as Error).message, errors: (error as {errors?: unknown}).errors});
      });
    }
  }
  return new TestServer().app;
}

/** Records what is queued on the rss queue instead of sending it to Redis. */
export function recordRssQueue(): Array<{name: string; data: Record<string, unknown>; opts: Record<string, unknown>}> {
  const queued: Array<{name: string; data: Record<string, unknown>; opts: Record<string, unknown>}> = [];
  vi.spyOn(rssQueue, 'add').mockImplementation((async (name: string, data: Record<string, unknown>, opts: Record<string, unknown>) => {
    queued.push({name, data, opts});
    return {} as never;
  }) as never);
  return queued;
}

export const makeFeed = (workspaceId: string, over: Record<string, unknown> = {}) => {
  const url = (over.url as string | undefined) ?? `https://example.com/${Math.random().toString(36).slice(2)}.xml`;
  return prisma.rssFeed.create({data: {workspaceId, url, urlHash: rssFeedUrlHash(url), format: 'rss', title: 'Feed', ...over} as never});
};
import {rssFeedUrlHash} from '../RssFeedUrl.js';
