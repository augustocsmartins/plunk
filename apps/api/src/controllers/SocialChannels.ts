import {Controller, Delete, Get, Middleware, Post} from '@overnightjs/core';
import type {SocialChannelConnectResponse} from '@plunk/types';
import type {NextFunction, Request, Response} from 'express';
import {z} from 'zod';

import {loadInstagramConfig} from '../app/instagramConfig.js';
import {prisma} from '../database/prisma.js';
import {BadRequest, HttpException, NotFound} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {InstagramAdapter} from '../services/social/InstagramAdapter.js';
import {InstagramOAuthState} from '../services/social/InstagramOAuthState.js';
import {SocialAccountService} from '../services/social/SocialAccountService.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const connectBody = z.object({accountId: z.string().min(1).max(64).optional()}).strict();

/** Role check straight from the database (the cached membership can lag a revoked role by a minute). */
async function requireFreshAdmin(userId: string, workspaceId: string): Promise<void> {
  const membership = await prisma.membership.findUnique({where: {userId_workspaceId: {userId, workspaceId}}});
  if (!membership) {
    throw new HttpException(404, 'Workspace not found or you do not have access');
  }
  if (membership.role !== 'ADMIN' && membership.role !== 'OWNER') {
    throw new HttpException(403, 'Insufficient permissions. Admin or owner access required.');
  }
}

/**
 * Social channel management for the dashboard. Session (JWT cookie) only: API keys are not accepted.
 * Members list; OWNER and ADMIN change.
 */
@Controller('workspaces')
export class SocialChannels {
  @Get(':workspaceId/social-channels')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async list(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    return res.status(200).json({success: true, data: await SocialAccountService.list(workspaceId)});
  }

  @Post(':workspaceId/social-channels/instagram/connect')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async connect(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);

    const config = loadInstagramConfig();
    if (!config) {
      throw new NotFound('Instagram integration');
    }

    const parsed = connectBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new BadRequest('Invalid request body');
    }
    const accountId = parsed.data.accountId ?? null;
    if (accountId && !(await SocialAccountService.exists(workspaceId, accountId))) {
      throw new NotFound('Social channel');
    }

    const state = await InstagramOAuthState.issue(
      res,
      {userId, workspaceId, accountId},
      config.redirectUri.startsWith('https://'),
    );
    const data: SocialChannelConnectResponse = {url: new InstagramAdapter(config).getAuthorizationUrl(state)};
    return res.status(200).json({success: true, data});
  }

  @Delete(':workspaceId/social-channels/:accountId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async disconnect(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await requireFreshAdmin(res.locals.auth.userId, workspaceId);
    await SocialAccountService.disconnect(workspaceId, req.params.accountId as string);
    return res.status(204).end();
  }
}
