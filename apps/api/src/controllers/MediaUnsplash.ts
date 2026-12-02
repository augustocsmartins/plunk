import {Controller, Get, Middleware} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {HttpException} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {unsplashRateLimit} from '../middleware/rateLimit.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {Unsplash} from '../services/media/sources/Unsplash.js';
import {CatchAsync} from '../utils/asyncHandler.js';
import {pickerPage} from './MediaSources.js';

const unavailable = () => new HttpException(503, 'Unsplash is not available right now. Please try again in a moment.');

/** Unsplash search and trending for the composer's picker (TryPost `UnsplashController`). */
@Controller('workspaces')
export class MediaUnsplash {
  @Get(':workspaceId/media/unsplash/search')
  @Middleware([isAuthenticated, requireWorkspaceMember, unsplashRateLimit])
  @CatchAsync
  public async search(req: Request, res: Response, _next: NextFunction) {
    const {query, page} = pickerPage(req, true);
    const results = await Unsplash.search(query, page);
    if (results === null) throw unavailable();
    return res.status(200).json({success: true, data: results});
  }

  @Get(':workspaceId/media/unsplash/trending')
  @Middleware([isAuthenticated, requireWorkspaceMember, unsplashRateLimit])
  @CatchAsync
  public async trending(req: Request, res: Response, _next: NextFunction) {
    const photos = await Unsplash.trending(pickerPage(req, false).page);
    if (photos === null) throw unavailable();
    return res.status(200).json({success: true, data: {results: photos}});
  }
}
