import {vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {resetTransport, setResolver, setTransport, type Transport} from '../SafeHttp.js';
import {webhooksQueue} from '../../Stage6Queues.js';

export const prisma = getPrismaClient();

export interface Sent {
  address: string;
  url: string;
  body: string;
  headers: Record<string, string>;
  timeoutMs: number;
  maxBytes: number;
}

export interface Net {
  sent: Sent[];
  queued: Array<{name: string; data: Record<string, unknown>; opts: Record<string, unknown>}>;
  reply: {status: number; body: string} | Error;
}

/** Wires a public-looking resolver, a recording transport and a recording queue. */
export function wireNet(): Net {
  const net: Net = {sent: [], queued: [], reply: {status: 200, body: 'ok'}};
  setResolver(async () => '93.184.216.34');
  const transport: Transport = async ({endpoint, body, headers, timeoutMs, maxBytes}) => {
    net.sent.push({address: endpoint.address, url: endpoint.url.toString(), body, headers, timeoutMs, maxBytes});
    if (net.reply instanceof Error) throw net.reply;
    return net.reply;
  };
  setTransport(transport);
  vi.spyOn(webhooksQueue, 'add').mockImplementation((async (name: string, data: Record<string, unknown>, opts: Record<string, unknown>) => {
    net.queued.push({name, data, opts});
    return {} as never;
  }) as never);
  return net;
}

export function unwire(): void {
  resetTransport();
  vi.restoreAllMocks();
}

export async function scene(role: 'ADMIN' | 'MEMBER' | 'OWNER' = 'ADMIN') {
  const {user, workspace} = await factories.createUserWithWorkspace();
  if (role !== 'ADMIN') await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role}});
  return {user, workspace};
}

export const hook = (workspaceId: string, overrides: Record<string, unknown> = {}) =>
  prisma.outboundWebhook.create({data: {workspaceId, endpoint: 'https://hooks.example.com/in', events: ['post.published'], status: 'enabled', signingSecret: 'whsec_test', ...overrides}});
