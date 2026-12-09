import {Controller, Get, Middleware} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {pendingViewerOf} from '../services/posts/PostApproval.js';
import {buildPublishPage} from '../services/posts/PublishPage.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/**
 * Data of the Publish page (queue, drafts and sent tabs) for the all-channels page and for one channel. Session only; every member reads.
 * Ported from TryPost `PostController::index`, `ChannelController::publish` and `BuildPublishPageProps`.
 */
@Controller('workspaces')
export class PostsPublishPage {
  private async render(req: Request, res: Response, channelId: string | null) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    const viewerId = await pendingViewerOf(workspaceId, res.locals.auth.userId);
    return res.set('Cache-Control', 'no-store').json({success: true, data: await buildPublishPage({workspaceId, channelId, viewerId, query: req.query})});
  }

  @Get(':workspaceId/publish/list')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async all(req: Request, res: Response, _next: NextFunction) {
    return this.render(req, res, null);
  }

  @Get(':workspaceId/social-channels/:accountId/publish/list')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async channel(req: Request, res: Response, _next: NextFunction) {
    return this.render(req, res, req.params.accountId as string);
  }
}
