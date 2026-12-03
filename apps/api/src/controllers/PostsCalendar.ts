import {Controller, Get, Middleware} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {buildCalendarPage} from '../services/posts/CalendarPage.js';
import {pendingViewerOf} from '../services/posts/PostApproval.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/**
 * Data of the calendar for the all-channels page and for one channel, in the display zone the client asks for (`tz`). Session only; every
 * member reads. Ported from TryPost `PostController::calendar` and `ChannelController::calendar`; the page itself is the web app's.
 */
@Controller('workspaces')
export class PostsCalendar {
  private async render(req: Request, res: Response, channelId: string | null) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    const viewerId = await pendingViewerOf(workspaceId, res.locals.auth.userId);
    const view = typeof req.query.view === 'string' ? req.query.view : undefined;
    const data = await buildCalendarPage({workspaceId, channelId, view, viewerId, query: req.query});
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Get(':workspaceId/publish/calendar')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async all(req: Request, res: Response, _next: NextFunction) {
    return this.render(req, res, null);
  }

  @Get(':workspaceId/social-channels/:accountId/publish/calendar')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async channel(req: Request, res: Response, _next: NextFunction) {
    return this.render(req, res, req.params.accountId as string);
  }
}
