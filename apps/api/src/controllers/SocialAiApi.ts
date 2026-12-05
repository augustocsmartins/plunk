import {Controller, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {apiGuard} from '../middleware/publicApi.js';
import {aiCaptionRateLimit} from '../middleware/rateLimit.js';
import {CatchAsync} from '../utils/asyncHandler.js';
import {respondCaption} from './ResultsAi.js';

/**
 * The caption function of the AI for the API key and the MCP (stage 6, H2): the workspace comes from the key (a user key or the workspace's secret key, like the results routes), not from the path. The results
 * summary is `POST /analytics/social/ai/summary`, next to the results it reads.
 */
@Controller('social')
export class SocialAiApi {
  @Post('ai/caption')
  @Middleware([...apiGuard, aiCaptionRateLimit])
  @CatchAsync
  public async caption(req: Request, res: Response, _next: NextFunction) {
    return respondCaption(res.locals.auth.workspaceId as string, req, res);
  }
}
