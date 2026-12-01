import {Controller, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';
import {z} from 'zod';

import {BadRequest} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {completeUpload, requestUpload} from '../services/media/MediaUploads.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const uploadBody = z
  .object({
    filename: z.string().trim().min(1).max(255),
    contentType: z.string().trim().min(1).max(100),
    size: z.number().int().positive(),
    // Measured by the browser; the server never decodes media.
    width: z.number().int().positive().max(100_000).optional(),
    height: z.number().int().positive().max(100_000).optional(),
    duration: z.number().positive().max(86_400).optional(),
  })
  .strict();

/**
 * Direct media upload for the composer. The browser asks for a presigned URL, PUTs the file to the bucket itself
 * (the Plunk server never receives the bytes) and confirms. Session (JWT cookie) only; every member may upload.
 */
@Controller('workspaces')
export class Media {
  @Post(':workspaceId/media/uploads')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async request(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    const parsed = uploadBody.safeParse(req.body ?? {});
    if (!parsed.success) throw new BadRequest('Invalid upload request');
    const ticket = await requestUpload({workspaceId, ...parsed.data});
    return res.status(201).json({success: true, data: ticket});
  }

  @Post(':workspaceId/media/uploads/:token/complete')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async complete(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    return res.status(200).json({success: true, data: await completeUpload(workspaceId, req.params.token as string)});
  }
}
