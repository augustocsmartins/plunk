import {Controller, Get, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';
import {z} from 'zod';

import {BadRequest, NotFound} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {mediaUploadRateLimit} from '../middleware/rateLimit.js';
import {MembershipService} from '../services/MembershipService.js';
import {completeUpload, requestUpload} from '../services/media/MediaUploads.js';
import * as S3Service from '../services/S3Service.js';
import {prisma} from '../database/prisma.js';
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

/** Membership is checked before the rate limit, so outsiders can never spend a workspace's upload budget. */
const requireWorkspaceMember = async (req: Request, res: Response, next: NextFunction) => {
  try {
    await MembershipService.requireAccess(res.locals.auth?.userId, req.params.workspaceId as string);
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Direct media upload for the composer. The browser asks for a presigned URL, PUTs the file to the bucket itself
 * (the Plunk server never receives the bytes) and confirms. Session (JWT cookie) only; every member may upload.
 */
@Controller('workspaces')
export class Media {
  @Post(':workspaceId/media/uploads')
  @Middleware([isAuthenticated, requireWorkspaceMember, mediaUploadRateLimit])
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

  /**
   * An image served from the app's own origin so the media editor can draw it on a canvas and export the result
   * (TryPost `MediaFileController::show`). Rows of other workspaces, non-images and rows whose file is gone are 404.
   */
  @Get(':workspaceId/media/:mediaId/file')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async file(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    const media = await prisma.media.findFirst({where: {id: req.params.mediaId as string, workspaceId}});
    if (!media || media.type !== 'image') throw new NotFound('Media');
    const stored = await S3Service.readObject(media.path);
    if (!stored) throw new NotFound('Media');
    res.set({
      'Content-Type': media.mimeType,
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    stored.body.pipe(res);
  }
}
