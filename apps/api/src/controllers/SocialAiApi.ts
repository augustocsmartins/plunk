import {Controller, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {apiGuard} from '../middleware/publicApi.js';
import {aiAltTextRateLimit, aiAssistRateLimit, aiCaptionRateLimit, aiIdeasRateLimit, aiMessagingRateLimit} from '../middleware/rateLimit.js';
import {CatchAsync} from '../utils/asyncHandler.js';
import {respondAutomation, respondMessage} from './MessagingAi.js';
import {respondAltText, respondAssist} from './PostAi.js';
import {respondIdea} from './IdeasAi.js';
import {respondCaption} from './ResultsAi.js';

/**
 * The AI functions for the API key and the MCP (stage 6, H2 and J1: caption, post assistant, alt text, ideas, e-mail, WhatsApp and automation variations; the inbox reply stays session only): the workspace comes from the key (a user key or the workspace's secret key, like the results routes), not from the path. The results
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

  @Post('ai/assist')
  @Middleware([...apiGuard, aiAssistRateLimit])
  @CatchAsync
  public async assist(req: Request, res: Response, _next: NextFunction) {
    return respondAssist(res.locals.auth.workspaceId as string, req, res);
  }

  @Post('ai/alt-text')
  @Middleware([...apiGuard, aiAltTextRateLimit])
  @CatchAsync
  public async altText(req: Request, res: Response, _next: NextFunction) {
    return respondAltText(res.locals.auth.workspaceId as string, req, res);
  }

  @Post('ai/ideas')
  @Middleware([...apiGuard, aiIdeasRateLimit])
  @CatchAsync
  public async ideas(req: Request, res: Response, _next: NextFunction) {
    return respondIdea(res.locals.auth.workspaceId as string, req, res);
  }

  @Post('ai/email')
  @Middleware([...apiGuard, aiMessagingRateLimit])
  @CatchAsync
  public async email(req: Request, res: Response, _next: NextFunction) {
    return respondMessage('email', res.locals.auth.workspaceId as string, req, res);
  }

  @Post('ai/whatsapp')
  @Middleware([...apiGuard, aiMessagingRateLimit])
  @CatchAsync
  public async whatsapp(req: Request, res: Response, _next: NextFunction) {
    return respondMessage('whatsapp', res.locals.auth.workspaceId as string, req, res);
  }

  @Post('ai/automation-variations')
  @Middleware([...apiGuard, aiMessagingRateLimit])
  @CatchAsync
  public async automationVariations(req: Request, res: Response, _next: NextFunction) {
    return respondAutomation(res.locals.auth.workspaceId as string, req, res);
  }
}
