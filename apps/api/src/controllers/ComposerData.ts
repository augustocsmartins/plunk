import {Controller, Get, Middleware} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {ValidationError} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {composerData, listTakenSlots, MAX_TAKEN_SLOTS_HOURS} from '../services/posts/ComposerData.js';
import {fieldError, messageFor, postValidation} from '../services/posts/PostErrors.js';
import {scalarParam} from '../services/posts/PublishFilters.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const dateParam = (value: unknown, field: string): Date => {
  if (typeof value !== 'string' || value === '') throw postValidation(field, 'validation.required');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw postValidation(field, 'validation.date');
  return date;
};

/**
 * Data the composer reads on open: the workspace bundle (sent again only when its key changed) and the instants already taken on a channel
 * on a picked day. Session only; every member reads. Ported from TryPost `ComposerLiveDataController` and `ComposerAccountDataController::takenSlots`.
 * Pinterest boards already have their route; TikTok creator info comes with stage 5.
 */
@Controller('workspaces')
export class ComposerData {
  @Get(':workspaceId/composer')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async show(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    const key = scalarParam(req.query.key);
    if (key !== null && key.length > 255) throw new ValidationError([fieldError('key', 'validation.string')], messageFor('validation.string'));
    return res.set('Cache-Control', 'no-store').json({success: true, data: await composerData(workspaceId, key)});
  }

  @Get(':workspaceId/composer/channels/:accountId/taken-slots')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async takenSlots(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    const from = dateParam(req.query.from, 'from');
    const to = dateParam(req.query.to, 'to');
    if (to.getTime() <= from.getTime()) throw postValidation('to', 'validation.after');
    if ((to.getTime() - from.getTime()) / 3_600_000 > MAX_TAKEN_SLOTS_HOURS) throw postValidation('to', 'validation.before');
    return res.set('Cache-Control', 'no-store').json({success: true, data: await listTakenSlots(workspaceId, req.params.accountId as string, from, to)});
  }
}
