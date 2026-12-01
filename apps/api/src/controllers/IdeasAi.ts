import {Controller, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {isAuthenticated} from '../middleware/auth.js';
import {aiIdeasRateLimit} from '../middleware/rateLimit.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {requireAiAllowed, requireAiConfigured} from '../services/ai/AiErrors.js';
import {generateIdea, parseIdeaRequest} from '../services/ai/IdeaGenerator.js';
import {CatchAsync} from '../utils/asyncHandler.js';
import {requestLocale} from './PostAi.js';

/**
 * One content idea from the user's own description of the business. It is returned, never stored: the user decides whether
 * it becomes an idea. Session only; every member may use it. Ported from TryPost `IdeaGenerateController`.
 */
@Controller('workspaces')
export class IdeasAi {
  @Post(':workspaceId/create/ideas/generate')
  @Middleware([isAuthenticated, requireWorkspaceMember, aiIdeasRateLimit])
  @CatchAsync
  public async generate(req: Request, res: Response, _next: NextFunction) {
    requireAiConfigured();
    const workspaceId = req.params.workspaceId as string;
    const request = parseIdeaRequest(req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {});
    await requireAiAllowed(workspaceId);
    return res.json({success: true, data: await generateIdea(request, requestLocale(req))});
  }
}
