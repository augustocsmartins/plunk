import {Controller, Get, Middleware} from '@overnightjs/core';
import type {InsightsExportFormat} from '@plunk/types';
import type {NextFunction, Request, Response} from 'express';

import {prisma} from '../database/prisma.js';
import {NotFound, ValidationError} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {buildExport, EXPORT_FORMATS, exportContent, exportStatus, fitsInline, queueExport} from '../services/analytics/InsightsExport.js';
import {isDateString, RANGE_PRESETS} from '../services/analytics/InsightsRange.js';
import {
  loadChannelInsights,
  loadChannelPublications,
  loadChannelSeries,
  loadPostingActivity,
  loadPostingStreak,
  loadPublicationAnalytics,
  loadWorkspaceReport,
  type ReportOptions,
  seriesTotal,
} from '../services/analytics/InsightsReport.js';
import {RANK_SORTS} from '../services/analytics/InsightsQueries.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const guard = [isAuthenticated, requireWorkspaceMember];
const workspaceOf = (req: Request): string => req.params.workspaceId as string;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A list given as `a,b` or repeated (`a=1&a=2`). */
const listOf = (value: unknown): string[] => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []).map(v => String(v).trim()).filter(Boolean);

/**
 * The query of every results screen (TryPost `AnalyticsReportRequest`): `range` 7d|30d|mtd|custom, `start`/`end` (custom), `channels`,
 * `labels`, `untagged`, `types`, counted in the installation's time zone (a `tz` sent by a client is ignored).
 */
export function parseReportQuery(req: Request): ReportOptions {
  const errors: Array<{field: string; message: string; code: string}> = [];
  const q = req.query;
  if (q.range !== undefined && !RANGE_PRESETS.includes(q.range as never)) errors.push({field: 'range', message: `range must be one of ${RANGE_PRESETS.join(', ')}`, code: 'invalid_enum'});
  if (q.range === 'custom') {
    for (const field of ['start', 'end'] as const) if (!isDateString(q[field])) errors.push({field, message: `${field} must be a YYYY-MM-DD date`, code: 'invalid_date'});
  }
  const labels = listOf(q.labels);
  if (labels.some(label => !UUID.test(label))) errors.push({field: 'labels', message: 'labels must be ids', code: 'invalid_uuid'});
  const channels = listOf(q.channels);
  if (channels.some(channel => !UUID.test(channel))) errors.push({field: 'channels', message: 'channels must be ids', code: 'invalid_uuid'});
  if (errors.length > 0) throw new ValidationError(errors);
  const week = Number(q.weekStart);
  return {
    range: q.range,
    start: q.start,
    end: q.end,
    channels,
    labels,
    untagged: q.untagged === '1' || q.untagged === 'true',
    contentTypes: listOf(q.types),
    weekStartsOn: Number.isInteger(week) && week >= 0 && week <= 6 ? week : 0,
  };
}

const noStore = (res: Response) => res.set('Cache-Control', 'no-store');

/**
 * Results of the social networks: the workspace report, a channel's insights, a post's metrics and the exports. Any member of the
 * workspace reads them. Reports are cached for a minute and aggregated by the database; large exports are built by a job.
 */
@Controller('workspaces')
export class SocialInsights {
  @Get(':workspaceId/insights')
  @Middleware(guard)
  @CatchAsync
  public async report(req: Request, res: Response, _next: NextFunction) {
    return noStore(res).json({success: true, data: await loadWorkspaceReport(workspaceOf(req), parseReportQuery(req))});
  }

  @Get(':workspaceId/insights/activity')
  @Middleware(guard)
  @CatchAsync
  public async activity(req: Request, res: Response, _next: NextFunction) {
    return noStore(res).json({success: true, data: await loadPostingActivity(workspaceOf(req), parseReportQuery(req))});
  }

  @Get(':workspaceId/insights/streak')
  @Middleware(guard)
  @CatchAsync
  public async streak(req: Request, res: Response, _next: NextFunction) {
    const options = parseReportQuery(req);
    return noStore(res).json({success: true, data: await loadPostingStreak(workspaceOf(req), options)});
  }

  @Get(':workspaceId/insights/export/:format')
  @Middleware(guard)
  @CatchAsync
  public async exportReport(req: Request, res: Response, _next: NextFunction) {
    const format = req.params.format as InsightsExportFormat;
    if (!EXPORT_FORMATS.includes(format)) throw new NotFound('Export format');
    return this.deliver(req, res, workspaceOf(req), format, parseReportQuery(req));
  }

  @Get(':workspaceId/insights/exports/:exportId')
  @Middleware(guard)
  @CatchAsync
  public async exportProgress(req: Request, res: Response, _next: NextFunction) {
    const status = await exportStatus(workspaceOf(req), req.params.exportId as string);
    if (!status) throw new NotFound('Export');
    return noStore(res).json({success: true, data: status});
  }

  @Get(':workspaceId/insights/exports/:exportId/download')
  @Middleware(guard)
  @CatchAsync
  public async exportDownload(req: Request, res: Response, _next: NextFunction) {
    const content = await exportContent(workspaceOf(req), req.params.exportId as string);
    if (!content) throw new NotFound('Export');
    return res.set({'Content-Type': content.contentType, 'Content-Disposition': `attachment; filename="${content.filename}"`, 'Cache-Control': 'no-store'}).send(content.text);
  }

  @Get(':workspaceId/insights/publications/:publicationId')
  @Middleware(guard)
  @CatchAsync
  public async publication(req: Request, res: Response, _next: NextFunction) {
    const data = await loadPublicationAnalytics(workspaceOf(req), {publicationId: req.params.publicationId as string});
    if (!data) throw new NotFound('Publication');
    return noStore(res).json({success: true, data});
  }

  /** The metrics of a Plunk post (the band under a published post). */
  @Get(':workspaceId/posts/:postId/metrics')
  @Middleware(guard)
  @CatchAsync
  public async postMetrics(req: Request, res: Response, _next: NextFunction) {
    const data = await loadPublicationAnalytics(workspaceOf(req), {postId: req.params.postId as string});
    if (!data) throw new NotFound('Post');
    return noStore(res).json({success: true, data});
  }

  @Get(':workspaceId/social-channels/:accountId/insights')
  @Middleware(guard)
  @CatchAsync
  public async channel(req: Request, res: Response, _next: NextFunction) {
    const data = await loadChannelInsights(workspaceOf(req), req.params.accountId as string, parseReportQuery(req));
    if (!data) throw new NotFound('Social channel');
    return noStore(res).json({success: true, data});
  }

  @Get(':workspaceId/social-channels/:accountId/insights/publications')
  @Middleware(guard)
  @CatchAsync
  public async channelPublications(req: Request, res: Response, _next: NextFunction) {
    const sort = typeof req.query.sort === 'string' ? req.query.sort : undefined;
    if (sort !== undefined && !(sort in RANK_SORTS)) throw new ValidationError([{field: 'sort', message: `sort must be one of ${Object.keys(RANK_SORTS).join(', ')}`, code: 'invalid_enum'}]);
    const data = await loadChannelPublications(workspaceOf(req), req.params.accountId as string, {...parseReportQuery(req), sort});
    if (!data) throw new NotFound('Social channel');
    return noStore(res).json({success: true, data});
  }

  @Get(':workspaceId/social-channels/:accountId/insights/series')
  @Middleware(guard)
  @CatchAsync
  public async channelSeries(req: Request, res: Response, _next: NextFunction) {
    const data = await loadChannelSeries(workspaceOf(req), req.params.accountId as string, parseReportQuery(req));
    if (!data) throw new NotFound('Social channel');
    return noStore(res).json({success: true, data: {...data, totals: Object.fromEntries(['posts', 'followers', 'net_followers', 'reach', 'views', 'impressions', 'profile_visits'].map(key => [key, seriesTotal(data.points, key as 'posts')]))}});
  }

  @Get(':workspaceId/social-channels/:accountId/insights/export/:format')
  @Middleware(guard)
  @CatchAsync
  public async channelExport(req: Request, res: Response, _next: NextFunction) {
    const format = req.params.format as InsightsExportFormat;
    if (!EXPORT_FORMATS.includes(format)) throw new NotFound('Export format');
    // Another workspace's channel is not found; it never turns into an empty export.
    const channel = await prisma.socialAccount.findFirst({where: {id: req.params.accountId as string, workspaceId: workspaceOf(req)}, select: {id: true}});
    if (!channel) throw new NotFound('Social channel');
    return this.deliver(req, res, workspaceOf(req), format, {...parseReportQuery(req), channels: [channel.id]});
  }

  /** A small export streams back at once; a larger one is queued and answered with its progress (`202`). */
  private async deliver(_req: Request, res: Response, workspaceId: string, format: InsightsExportFormat, options: ReportOptions) {
    const request = {workspaceId, options, format};
    if (await fitsInline(workspaceId, request)) {
      const built = await buildExport(request);
      return res.set({'Content-Type': built.contentType, 'Content-Disposition': `attachment; filename="${built.filename}"`, 'Cache-Control': 'no-store'}).send(built.text);
    }
    return res.status(202).json({success: true, data: await queueExport(request)});
  }
}
