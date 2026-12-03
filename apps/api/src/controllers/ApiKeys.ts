import {Controller, Delete, Get, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {adminActor, apiGuard} from '../middleware/publicApi.js';
import {createApiKey, listApiKeys, regenerateApiKey, revokeApiKey, toApiKeyDto} from '../services/ApiKeyService.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/**
 * The API keys of a workspace (TryPost `ApiKeyController`, `routes/api.php` `/api-keys`): the admins list, create, regenerate and
 * revoke. The plain text comes back once, on create and regenerate. The Developer tab of the dashboard and the API use these routes.
 */
@Controller('api-keys')
export class ApiKeys {
  @Get('')
  @Middleware(apiGuard)
  @CatchAsync
  public async index(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await adminActor(res);
    const page = await listApiKeys(workspaceId, {cursor: req.query.cursor as string | undefined, limit: req.query.limit});
    return res.set('Cache-Control', 'no-store').json({success: true, data: page.items.map(key => toApiKeyDto(key)), nextCursor: page.nextCursor});
  }

  @Post('')
  @Middleware(apiGuard)
  @CatchAsync
  public async store(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId} = await adminActor(res);
    const {key, plain} = await createApiKey(workspaceId, userId, req.body);
    return res.status(201).json({success: true, data: {...toApiKeyDto(key), token: plain}});
  }

  @Post(':keyId/regenerate')
  @Middleware(apiGuard)
  @CatchAsync
  public async regenerate(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId} = await adminActor(res);
    const {key, plain} = await regenerateApiKey(workspaceId, userId, req.params.keyId as string);
    return res.status(201).json({success: true, data: {...toApiKeyDto(key), token: plain}});
  }

  @Delete(':keyId')
  @Middleware(apiGuard)
  @CatchAsync
  public async destroy(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await adminActor(res);
    await revokeApiKey(workspaceId, req.params.keyId as string);
    return res.status(204).end();
  }
}
