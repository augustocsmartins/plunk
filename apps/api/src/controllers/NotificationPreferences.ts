import {Controller, Get, Middleware, Patch} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {ValidationError} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {getPreferences, PREFERENCE_FIELDS, type PreferenceField, updatePreferences} from '../services/NotificationPreferences.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/** The e-mail switches of the signed-in user (TryPost `NotificationPreferenceController`): each is true or false, on by default. */
@Controller('users')
export class NotificationPreferences {
  @Get('@me/notification-preferences')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async show(_req: Request, res: Response, _next: NextFunction) {
    return res.json({success: true, data: await getPreferences(res.locals.auth.userId as string)});
  }

  /** Only the fields received are validated and changed. */
  @Patch('@me/notification-preferences')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async update(req: Request, res: Response, _next: NextFunction) {
    const body = req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};
    const changes: Partial<Record<PreferenceField, boolean>> = {};
    const errors: Array<{field: string; message: string; code: string}> = [];
    for (const field of PREFERENCE_FIELDS) {
      if (body[field] === undefined) continue;
      if (typeof body[field] === 'boolean') changes[field] = body[field];
      else errors.push({field, message: 'This must be true or false.', code: 'validation.boolean'});
    }
    if (errors.length > 0) throw new ValidationError(errors, errors[0]!.message);
    return res.json({success: true, data: await updatePreferences(res.locals.auth.userId as string, changes)});
  }
}
