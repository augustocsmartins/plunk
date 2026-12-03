import {vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {GraphResponse} from '../../publishing/GraphResponse.js';
import type {CollectorContext} from '../../analytics/collectors/types.js';
import {repurposeQueue} from '../../Stage6Queues.js';

export const prisma = getPrismaClient();

export async function scene(role: 'ADMIN' | 'MEMBER' | 'OWNER' = 'ADMIN') {
  const {user, workspace} = await factories.createUserWithWorkspace();
  if (role !== 'ADMIN') await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role}});
  return {user, workspace};
}

export const channel = (workspaceId: string, platform = 'INSTAGRAM', over: Record<string, unknown> = {}) =>
  prisma.socialAccount.create({data: {workspaceId, platform, platformUserId: `p${Math.random().toString(36).slice(2)}`, username: 'acme', displayName: 'Acme', status: 'CONNECTED', ...over} as never});

export const reel = (accountId: string, over: Record<string, unknown> = {}) => ({social_account_id: accountId, content_type: 'instagram_reel', meta: {}, ...over});

export const makeRepurpose = (workspaceId: string, userId: string | null, sourceId: string | null, over: Record<string, unknown> = {}) =>
  prisma.repurpose.create({data: {workspaceId, userId, sourceSocialAccountId: sourceId, sourceFormat: 'reel', publishMode: 'publish', destinations: [], status: 'draft', ...over} as never});

export const recordRepurposeQueue = () => {
  const queued: Array<{name: string; data: Record<string, unknown>; opts: Record<string, unknown>}> = [];
  vi.spyOn(repurposeQueue, 'add').mockImplementation((async (name: string, data: Record<string, unknown>, opts: Record<string, unknown>) => {
    queued.push({name, data, opts});
    return {} as never;
  }) as never);
  return queued;
};

export type GraphRoute = (path: string, params: Record<string, string>) => {status?: number; body: unknown} | undefined;

/** A Graph client double: `route` answers by path; every call is recorded. */
export function fakeContext(route: GraphRoute, baseUrl = 'https://graph.instagram.com/v25.0') {
  const calls: Array<{path: string; params: Record<string, string>}> = [];
  const context = {
    baseUrl,
    now: new Date(),
    client: {
      get: async (url: string, params: Record<string, string> = {}) => {
        const path = url.replace(`${baseUrl}/`, '');
        calls.push({path, params});
        const reply = route(path, params) ?? {status: 404, body: {error: {message: 'not found'}}};
        return new GraphResponse(reply.status ?? 200, JSON.stringify(reply.body), new Headers());
      },
    },
  } as unknown as CollectorContext;
  return {context, calls, resolve: async () => context};
}
