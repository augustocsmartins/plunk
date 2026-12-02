import {Controller, Delete, Get, Middleware, Post, Put} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {createSignature, deleteSignature, listSignatures, updateSignature} from '../services/library/WorkspaceLibrary.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/**
 * Signatures of a workspace (TryPost `WorkspaceSignatureController`): any member lists, creates, edits and deletes (`createPost` ability).
 * The Inertia redirects and the JSON the composer reads when it creates a signature without leaving the post (`expectsJson`).
 */
@Controller('workspaces')
export class WorkspaceSignatures {
  @Get(':workspaceId/signatures')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async index(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    return res.set('Cache-Control', 'no-store').json({success: true, data: await listSignatures(workspaceId, req.query)});
  }

  @Post(':workspaceId/signatures')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async store(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    return res.status(201).json({success: true, data: await createSignature(workspaceId, req.body)});
  }

  @Put(':workspaceId/signatures/:signatureId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async update(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    return res.json({success: true, data: await updateSignature(workspaceId, req.params.signatureId as string, req.body)});
  }

  @Delete(':workspaceId/signatures/:signatureId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async destroy(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    await deleteSignature(workspaceId, req.params.signatureId as string);
    return res.status(204).end();
  }
}
