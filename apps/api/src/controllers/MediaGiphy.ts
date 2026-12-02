import {Controller, Get, Middleware} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {HttpException} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {giphyRateLimit} from '../middleware/rateLimit.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {Giphy, type GifPage} from '../services/media/sources/Giphy.js';
import {CatchAsync} from '../utils/asyncHandler.js';
import {pickerPage} from './MediaSources.js';

const respond = (res: Response, page: GifPage | null) => {
  if (page === null) throw new HttpException(503, 'GIPHY is not available right now. Please try again in a moment.');
  return res.status(200).json({success: true, data: page});
};

/** The composer's GIPHY picker: search and trending GIFs. The GIF a user picks is imported through the media import queue like the other sources (TryPost `GiphyController`). */
@Controller('workspaces')
export class MediaGiphy {
  @Get(':workspaceId/media/giphy/search')
  @Middleware([isAuthenticated, requireWorkspaceMember, giphyRateLimit])
  @CatchAsync
  public async search(req: Request, res: Response, _next: NextFunction) {
    const {query, page} = pickerPage(req, true);
    return respond(res, await Giphy.search(query, page));
  }

  @Get(':workspaceId/media/giphy/trending')
  @Middleware([isAuthenticated, requireWorkspaceMember, giphyRateLimit])
  @CatchAsync
  public async trending(req: Request, res: Response, _next: NextFunction) {
    return respond(res, await Giphy.trending(pickerPage(req, false).page));
  }
}
