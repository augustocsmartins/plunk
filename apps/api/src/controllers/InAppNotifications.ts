import {Controller, Get, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {isAuthenticated} from '../middleware/auth.js';
import {listInbox, markAllRead, markRead, toInAppDto, unreadCount} from '../services/notifications/InAppInbox.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/** The inbox of the signed-in member (decision D6): the notifications that are also e-mailed, kept 90 days. */
@Controller('users')
export class InAppNotifications {
  @Get('@me/notifications')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async index(req: Request, res: Response, _next: NextFunction) {
    const page = await listInbox(res.locals.auth.userId as string, {cursor: req.query.cursor as string | undefined, limit: req.query.limit, unread: req.query.unread === '1' || req.query.unread === 'true'});
    return res.set('Cache-Control', 'no-store').json({success: true, data: page.items.map(toInAppDto), nextCursor: page.nextCursor});
  }

  @Get('@me/notifications/unread-count')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async unread(_req: Request, res: Response, _next: NextFunction) {
    return res.set('Cache-Control', 'no-store').json({success: true, data: {count: await unreadCount(res.locals.auth.userId as string)}});
  }

  @Post('@me/notifications/read-all')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async readAll(_req: Request, res: Response, _next: NextFunction) {
    return res.json({success: true, data: {updated: await markAllRead(res.locals.auth.userId as string)}});
  }

  @Post('@me/notifications/:notificationId/read')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async read(req: Request, res: Response, _next: NextFunction) {
    await markRead(res.locals.auth.userId as string, req.params.notificationId as string);
    return res.json({success: true, data: {read: true}});
  }
}
