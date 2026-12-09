import {Controller, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {isAuthenticated} from '../middleware/auth.js';
import {aiCaptionRateLimit, aiResultsRateLimit} from '../middleware/rateLimit.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {isAiEnabled} from '../services/ai/AiService.js';
import {requireAiAllowed, requireAiConfigured} from '../services/ai/AiErrors.js';
import {fitCaption, parseCaptionRequest} from '../services/ai/CaptionRequest.js';
import {summarizeResults} from '../services/ai/ResultsSummary.js';
import {CatchAsync} from '../utils/asyncHandler.js';
import {requestLocale} from './PostAi.js';
import {parseReportQuery} from './SocialInsights.js';

export const bodyOf = (req: Request): Record<string, unknown> => (req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {});

/** The summary of a period (`POST insights/ai/summary`, the period and filters of the results screens in the query); shared with the key-only route. */
export async function respondSummary(workspaceId: string, req: Request, res: Response) {
  requireAiConfigured();
  const options = parseReportQuery(req);
  await requireAiAllowed(workspaceId);
  return res.json({success: true, data: await summarizeResults(workspaceId, options, requestLocale(req))});
}

/**
 * A caption fitted to a network (`POST posts/ai/caption`); shared with the key-only route. Without an AI key on the server the
 * deterministic cut at a word still answers, with `ai: false` so the caller knows no model was used.
 */
export async function respondCaption(workspaceId: string, req: Request, res: Response) {
  const request = parseCaptionRequest(bodyOf(req));
  await requireAiAllowed(workspaceId);
  if (!isAiEnabled()) return res.json({success: true, data: {content: await fitCaption(request), ai: false}});
  return res.json({success: true, data: {content: await fitCaption(request)}});
}

/**
 * AI for the results and for repurposed captions (stage 6, H2; design 5.2). They only suggest: nothing is saved or published here. The
 * summary reads the report the results screens read (cached, aggregated by the database) and sends only aggregated numbers and the top
 * posts to the provider (decision D3). Every member may use them; an API key of the workspace reaches them as well.
 */
@Controller('workspaces')
export class ResultsAi {
  @Post(':workspaceId/insights/ai/summary')
  @Middleware([isAuthenticated, requireWorkspaceMember, aiResultsRateLimit])
  @CatchAsync
  public async summary(req: Request, res: Response, _next: NextFunction) {
    return respondSummary(req.params.workspaceId as string, req, res);
  }

  @Post(':workspaceId/posts/ai/caption')
  @Middleware([isAuthenticated, requireWorkspaceMember, aiCaptionRateLimit])
  @CatchAsync
  public async caption(req: Request, res: Response, _next: NextFunction) {
    return respondCaption(req.params.workspaceId as string, req, res);
  }
}
