import {Controller, Get, Middleware} from '@overnightjs/core';
import {contentTypesForNetwork, NETWORKS_ENABLED, type SocialNetwork} from '@plunk/shared';
import type {NextFunction, Request, Response} from 'express';

import {prisma} from '../database/prisma.js';
import {NotFound} from '../exceptions/index.js';
import {actor, apiGuard} from '../middleware/publicApi.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/**
 * What an API key needs to start (TryPost `GET /workspace` and `GET /content-types`): the workspace the key belongs to (its id is in the paths of the
 * posts, channels, labels, signatures and ideas routes) and the networks with their content types. The key's owner reads; no admin needed.
 */
@Controller('social')
export class SocialApi {
  @Get('workspace')
  @Middleware(apiGuard)
  @CatchAsync
  public async workspace(_req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId, role} = await actor(res);
    const workspace = await prisma.workspace.findUnique({where: {id: workspaceId}, select: {id: true, name: true, timezone: true, createdAt: true}});
    if (!workspace) throw new NotFound('Workspace');
    return res.set('Cache-Control', 'no-store').json({success: true, data: {id: workspace.id, name: workspace.name, timezone: workspace.timezone, created_at: workspace.createdAt.toISOString(), user_id: userId, role}});
  }

  @Get('content-types')
  @Middleware(apiGuard)
  @CatchAsync
  public async contentTypes(_req: Request, res: Response, _next: NextFunction) {
    await actor(res);
    const data = (Object.keys(NETWORKS_ENABLED) as SocialNetwork[]).map(platform => ({platform, enabled: NETWORKS_ENABLED[platform], content_types: contentTypesForNetwork(platform)}));
    return res.json({success: true, data});
  }
}
