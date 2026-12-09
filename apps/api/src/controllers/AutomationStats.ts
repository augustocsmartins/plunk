import {Controller, Get, Middleware, Put} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {NotFound} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {listDmLogs, loadDashboardStats, loadWorkflowReportStats} from '../services/analytics/LinkStats.js';
import {reportShareState, updateReportShare} from '../services/analytics/ReportPage.js';
import {prisma} from '../database/prisma.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const guard = [isAuthenticated, requireWorkspaceMember];
const workspaceOf = (req: Request): string => req.params.workspaceId as string;
const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' && value !== 'all' ? value : undefined);

/**
 * Results of the Instagram automations (OpenReply `dashboard/stats`, `logs` and the campaign report page). Any member of the
 * workspace reads them. Lists are cursor pages without a total; totals are cached for a minute (see `LinkStats`).
 */
@Controller('workspaces')
export class AutomationStats {
  @Get(':workspaceId/instagram/stats')
  @Middleware(guard)
  @CatchAsync
  public async dashboard(req: Request, res: Response, _next: NextFunction) {
    const data = await loadDashboardStats(
      {workspaceId: workspaceOf(req), socialAccountId: text(req.query.socialAccountId), workflowId: text(req.query.workflowId)},
      {timeZone: text(req.query.tz)},
    );
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Get(':workspaceId/instagram/dm-logs')
  @Middleware(guard)
  @CatchAsync
  public async logs(req: Request, res: Response, _next: NextFunction) {
    const data = await listDmLogs(
      {workspaceId: workspaceOf(req), socialAccountId: text(req.query.socialAccountId), workflowId: text(req.query.workflowId)},
      {status: text(req.query.status), limit: Number(req.query.limit ?? 20), cursor: text(req.query.cursor)},
    );
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Get(':workspaceId/instagram/workflows/:workflowId/stats')
  @Middleware(guard)
  @CatchAsync
  public async workflow(req: Request, res: Response, _next: NextFunction) {
    const workflow = await prisma.workflow.findFirst({
      where: {id: req.params.workflowId as string, workspaceId: workspaceOf(req), triggerType: 'INSTAGRAM'},
      select: {id: true, reportShareSlug: true, reportShareEnabled: true},
    });
    if (!workflow) throw new NotFound('Workflow');
    const stats = await loadWorkflowReportStats({workspaceId: workspaceOf(req), workflowId: workflow.id}, {timeZone: text(req.query.tz)});
    return res.set('Cache-Control', 'no-store').json({success: true, data: {...stats, share: reportShareState(workflow)}});
  }

  @Put(':workspaceId/instagram/workflows/:workflowId/report-share')
  @Middleware(guard)
  @CatchAsync
  public async share(req: Request, res: Response, _next: NextFunction) {
    const body = (req.body ?? {}) as {enabled?: unknown; regenerate?: unknown};
    const data = await updateReportShare(workspaceOf(req), req.params.workflowId as string, {
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      regenerate: body.regenerate === true,
    });
    return res.json({success: true, data});
  }
}
