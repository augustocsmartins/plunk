import {Controller, Get, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {NotFound, ValidationError} from '../exceptions/index.js';
import {requireAuth, requireEmailVerified} from '../middleware/auth.js';
import {aiResultsRateLimit} from '../middleware/rateLimit.js';
import {RANK_SORTS} from '../services/analytics/InsightsQueries.js';
import {loadChannelInsights, loadChannelPublications, loadPublicationAnalytics, loadWorkspaceReport} from '../services/analytics/InsightsReport.js';
import {CatchAsync} from '../utils/asyncHandler.js';
import {respondSummary} from './ResultsAi.js';
import {parseReportQuery} from './SocialInsights.js';

const guard = [requireAuth, requireEmailVerified];

/**
 * The results of the social networks for the API key and the MCP (TryPost `GET /analytics`, `/analytics/publications/{id}`,
 * `/channels/{id}/insights`, `/channels/{id}/insights/publications`): the workspace comes from the key, not from the path. The pages
 * of the dashboard read the same services through `SocialInsights`.
 */
@Controller('analytics/social')
export class SocialInsightsApi {
  @Get('')
  @Middleware(guard)
  @CatchAsync
  public async report(req: Request, res: Response, _next: NextFunction) {
    return res.status(200).json({success: true, data: await loadWorkspaceReport(res.locals.auth.workspaceId as string, parseReportQuery(req))});
  }

  /** The AI summary of the period (stage 6, H2): the same function as `POST /workspaces/:id/insights/ai/summary`, for the key's workspace. */
  @Post('ai/summary')
  @Middleware([...guard, aiResultsRateLimit])
  @CatchAsync
  public async aiSummary(req: Request, res: Response, _next: NextFunction) {
    return respondSummary(res.locals.auth.workspaceId as string, req, res);
  }

  @Get('publications/:publicationId')
  @Middleware(guard)
  @CatchAsync
  public async publication(req: Request, res: Response, _next: NextFunction) {
    const data = await loadPublicationAnalytics(res.locals.auth.workspaceId as string, {publicationId: req.params.publicationId as string});
    if (!data) throw new NotFound('Publication');
    return res.status(200).json({success: true, data});
  }

  @Get('channels/:accountId')
  @Middleware(guard)
  @CatchAsync
  public async channel(req: Request, res: Response, _next: NextFunction) {
    const data = await loadChannelInsights(res.locals.auth.workspaceId as string, req.params.accountId as string, parseReportQuery(req));
    if (!data) throw new NotFound('Social channel');
    return res.status(200).json({success: true, data});
  }

  @Get('channels/:accountId/publications')
  @Middleware(guard)
  @CatchAsync
  public async channelPublications(req: Request, res: Response, _next: NextFunction) {
    const sort = typeof req.query.sort === 'string' ? req.query.sort : undefined;
    if (sort !== undefined && !(sort in RANK_SORTS)) throw new ValidationError([{field: 'sort', message: `sort must be one of ${Object.keys(RANK_SORTS).join(', ')}`, code: 'invalid_enum'}]);
    const limit = Number(req.query.limit);
    const data = await loadChannelPublications(res.locals.auth.workspaceId as string, req.params.accountId as string, {...parseReportQuery(req), sort, limit: Number.isInteger(limit) ? limit : undefined});
    if (!data) throw new NotFound('Social channel');
    return res.status(200).json({success: true, data});
  }
}
