import {Controller, Get, Middleware} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {buildBoardColumn, buildBoardPage} from '../services/posts/BoardPage.js';
import {pendingViewerOf} from '../services/posts/PostApproval.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/**
 * Data of the board (columns by status, label or channel) for the all-channels page and for one channel, and one column on its own for its
 * next page. Session only; every member reads. Ported from TryPost `PostController::board`, `ChannelController::board` and `BuildBoardPageProps`.
 */
@Controller('workspaces')
export class PostsBoard {
  private async access(req: Request, res: Response): Promise<{workspaceId: string; viewerId: string | null}> {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    return {workspaceId, viewerId: await pendingViewerOf(workspaceId, res.locals.auth.userId)};
  }

  @Get(':workspaceId/publish/board')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async all(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, viewerId} = await this.access(req, res);
    return res.set('Cache-Control', 'no-store').json({success: true, data: await buildBoardPage({workspaceId, viewerId, channelId: null, query: req.query})});
  }

  @Get(':workspaceId/publish/board/columns/:key')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async allColumn(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, viewerId} = await this.access(req, res);
    return res.set('Cache-Control', 'no-store').json({success: true, data: await buildBoardColumn({workspaceId, viewerId, channelId: null, query: req.query, key: req.params.key as string})});
  }

  @Get(':workspaceId/social-channels/:accountId/publish/board')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async channel(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, viewerId} = await this.access(req, res);
    return res.set('Cache-Control', 'no-store').json({success: true, data: await buildBoardPage({workspaceId, viewerId, channelId: req.params.accountId as string, query: req.query})});
  }

  @Get(':workspaceId/social-channels/:accountId/publish/board/columns/:key')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async channelColumn(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, viewerId} = await this.access(req, res);
    return res.set('Cache-Control', 'no-store').json({success: true, data: await buildBoardColumn({workspaceId, viewerId, channelId: req.params.accountId as string, query: req.query, key: req.params.key as string})});
  }
}
