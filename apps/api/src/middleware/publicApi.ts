/**
 * Guards of the stage 6 REST API (API keys and the dashboard share the same routes). A request signed with a user API key
 * (`ak_`) is limited to `PUBLIC_API_REQUESTS_PER_MINUTE` a minute for the workspace (TryPost `throttle:api`, 60 a minute); the
 * dashboard, signed with the session, is not counted. The role of the key's owner decides every write (decision D11).
 */
import type {Response} from 'express';

import {MembershipService} from '../services/MembershipService.js';
import {apiKeyRateLimit, requireAuth, requireEmailVerified} from './auth.js';

export const apiGuard = [requireAuth, requireEmailVerified, apiKeyRateLimit];

/** The signed-in user (or the key's owner) and the workspace, once the user is known to belong to it. */
export async function actor(res: Response): Promise<{userId: string; workspaceId: string; role: string; isAdmin: boolean}> {
  const {userId, workspaceId} = res.locals.auth as {userId: string; workspaceId: string};
  const membership = await MembershipService.requireAccess(userId, workspaceId);
  return {userId, workspaceId, role: membership.role, isAdmin: membership.role === 'ADMIN' || membership.role === 'OWNER'};
}

/** `manageTeam` and `manageWebhooks` of TryPost: the admins of the workspace. */
export async function adminActor(res: Response) {
  const {userId, workspaceId} = res.locals.auth as {userId: string; workspaceId: string};
  await MembershipService.requireAdminAccess(userId, workspaceId);
  return {userId, workspaceId};
}
