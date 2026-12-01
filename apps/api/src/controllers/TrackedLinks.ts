import {Controller, Get} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {resolveInstagramTrackedRedirect} from '../services/social/InstagramTrackedLinkService.js';
import {CatchAsync} from '../utils/asyncHandler.js';

@Controller('r')
export class TrackedLinks {
  @Get(':slug')
  @CatchAsync
  public async redirect(req: Request, res: Response, _next: NextFunction) {
    const slug = req.params.slug as string;
    const destination = await resolveInstagramTrackedRedirect(
      slug,
      req.method === 'GET'
        ? {
            recipientToken: typeof req.query.r === 'string' ? req.query.r : undefined,
            ip: req.ip,
            userAgent: req.get('user-agent'),
            referrer: req.get('referer'),
          }
        : undefined,
    );

    res.set({'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'});
    return destination ? res.redirect(302, destination) : res.status(404).end();
  }
}
