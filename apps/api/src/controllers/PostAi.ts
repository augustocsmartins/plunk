import {Controller, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {isAuthenticated} from '../middleware/auth.js';
import {aiAltTextRateLimit, aiAssistRateLimit} from '../middleware/rateLimit.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {requireAiAllowed, requireAiConfigured} from '../services/ai/AiErrors.js';
import {resolveLocale} from '../services/ai/AiService.js';
import {generateMediaAltText, resolveAltTextImage} from '../services/ai/MediaAltText.js';
import {assistPostContent, parseAssistRequest} from '../services/ai/PostAssistant.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const bodyOf = (req: Request): Record<string, unknown> => (req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {});

/** The language the suggestion is written in: the one the composer sends (`locale`), else the browser's. Plunk keeps no locale per user. */
export const requestLocale = (req: Request): string => resolveLocale(bodyOf(req).locale ?? req.headers['accept-language']);

/** The post assistant (`POST posts/ai/assist`); shared with the key-only route. */
export async function respondAssist(workspaceId: string, req: Request, res: Response) {
  requireAiConfigured();
  const input = await parseAssistRequest(bodyOf(req), workspaceId);
  await requireAiAllowed(workspaceId);
  return res.json({success: true, data: {content: await assistPostContent(workspaceId, input, requestLocale(req))}});
}

/** The alt text of an image (`POST posts/ai/alt-text`); shared with the key-only route. */
export async function respondAltText(workspaceId: string, req: Request, res: Response) {
  requireAiConfigured();
  const media = await resolveAltTextImage(workspaceId, bodyOf(req).media_id);
  await requireAiAllowed(workspaceId);
  return res.json({success: true, data: {alt_text: await generateMediaAltText(media, requestLocale(req))}});
}

/**
 * AI suggestions of the composer. They only suggest: nothing is saved or published here, the user applies them. Every member
 * may use them, and an API key of the workspace reaches them. Ported from TryPost `PostAiAssistantController` and `MediaAltTextController`.
 */
@Controller('workspaces')
export class PostAi {
  @Post(':workspaceId/posts/ai/assist')
  @Middleware([isAuthenticated, requireWorkspaceMember, aiAssistRateLimit])
  @CatchAsync
  public async assist(req: Request, res: Response, _next: NextFunction) {
    return respondAssist(req.params.workspaceId as string, req, res);
  }

  @Post(':workspaceId/posts/ai/alt-text')
  @Middleware([isAuthenticated, requireWorkspaceMember, aiAltTextRateLimit])
  @CatchAsync
  public async altText(req: Request, res: Response, _next: NextFunction) {
    return respondAltText(req.params.workspaceId as string, req, res);
  }
}
