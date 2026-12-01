import {Controller, Delete, Get, Middleware, Post, Put} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {createLabel, deleteLabel, listLabels, updateLabel} from '../services/library/WorkspaceLibrary.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/**
 * Labels of a workspace (TryPost `WorkspaceLabelController`): any member lists, creates, edits and deletes (`createPost` ability).
 * The Inertia redirects and the `createdLabel` flash become the JSON the page and the filter popover read.
 */
@Controller('workspaces')
export class WorkspaceLabels {
  @Get(':workspaceId/labels')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async index(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    return res.set('Cache-Control', 'no-store').json({success: true, data: await listLabels(workspaceId, req.query)});
  }

  @Post(':workspaceId/labels')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async store(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    return res.status(201).json({success: true, data: await createLabel(workspaceId, req.body)});
  }

  @Put(':workspaceId/labels/:labelId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async update(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    return res.json({success: true, data: await updateLabel(workspaceId, req.params.labelId as string, req.body)});
  }

  @Delete(':workspaceId/labels/:labelId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async destroy(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    await deleteLabel(workspaceId, req.params.labelId as string);
    return res.status(204).end();
  }
}
