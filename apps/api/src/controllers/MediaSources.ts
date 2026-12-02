import {Controller, Get, Middleware} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {ValidationError} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {sourceMenu} from '../services/media/sources/MediaSources.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/** The `query`/`page` of the Giphy and Unsplash pickers (TryPost `SearchRequest`, `TrendingRequest`). */
export function pickerPage(req: Request, searchTerm: boolean): {query: string; page: number} {
  const errors: Array<{field: string; message: string; code: string}> = [];
  const query = typeof req.query.query === 'string' ? req.query.query : '';
  if (searchTerm && (query.trim() === '' || query.length > 255)) errors.push({field: 'query', message: 'The query is required and at most 255 characters', code: 'invalid_query'});
  const rawPage = req.query.page;
  let page = 1;
  if (rawPage !== undefined) {
    const parsed = typeof rawPage === 'string' && /^\d+$/.test(rawPage) ? Number(rawPage) : NaN;
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) errors.push({field: 'page', message: 'The page must be a whole number from 1 to 100', code: 'invalid_page'});
    else page = parsed;
  }
  if (errors.length > 0) throw new ValidationError(errors, errors[0]!.message);
  return {query: query.trim(), page};
}

/** The sources the composer's media menu lists, in menu order; only those whose keys exist (TryPost's shared `mediaSources` prop). Public identifiers only. */
@Controller('workspaces')
export class MediaSources {
  @Get(':workspaceId/media/sources')
  @Middleware([isAuthenticated, requireWorkspaceMember])
  @CatchAsync
  public async list(_req: Request, res: Response, _next: NextFunction) {
    return res.status(200).json({success: true, data: {sources: sourceMenu()}});
  }
}
