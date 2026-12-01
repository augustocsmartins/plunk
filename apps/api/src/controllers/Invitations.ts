import {Controller, Middleware, Post} from '@overnightjs/core';
import {InvitationSchemas} from '@plunk/shared';
import type {NextFunction, Request, Response} from 'express';

import {redis} from '../database/redis.js';
import {HttpException, RateLimitError} from '../exceptions/index.js';
import {isAuthenticated, requireEmailVerified} from '../middleware/auth.js';
import {INVALID_INVITATION_MESSAGE, InvitationService} from '../services/InvitationService.js';
import {UserService} from '../services/UserService.js';
import {Keys} from '../services/keys.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/** Public lookups per client address and window. Generous for people, hopeless for token guessing (2^144). */
export const INVITATION_LOOKUP_LIMIT = 30;
export const INVITATION_LOOKUP_WINDOW_SECONDS = 60;

/**
 * Fixed-window limit per client address for the public lookup. The window starts on the first
 * request only (SET NX), so continued traffic cannot keep it open. If Redis is down the request
 * is let through: the token's entropy, not this counter, is what protects the invitation.
 */
export const invitationLookupRateLimit = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ip = req.ip || req.socket.remoteAddress;

    if (ip) {
      const key = Keys.Invitation.lookupByIp(ip);
      const results = await redis.multi().set(key, '0', 'EX', INVITATION_LOOKUP_WINDOW_SECONDS, 'NX').incr(key).exec();
      const count = Number(results?.[1]?.[1] ?? 0);

      if (count > INVITATION_LOOKUP_LIMIT) {
        const ttl = await redis.ttl(key);
        const retryAfter = ttl > 0 ? ttl : 1;
        res.set('Retry-After', String(retryAfter));
        return next(new RateLimitError('Too many requests. Please try again later.', retryAfter));
      }
    }
  } catch {
    // fail open, see above
  }

  return next();
};

@Controller('invitations')
export class Invitations {
  /**
   * Public: what the signup page needs to show for an invitation link.
   * POST /invitations/lookup
   * Body: { token: string }. A POST with the token in the body, never in the path or query:
   * request paths end up in access logs and in the api_requests table.
   * Response data: { email, workspaceName, role }, nothing else. Unknown, revoked, accepted,
   * expired and malformed tokens all answer the same 404.
   */
  @Post('lookup')
  @Middleware([invitationLookupRateLimit])
  @CatchAsync
  private async lookup(req: Request, res: Response, _next: NextFunction) {
    res.set('Cache-Control', 'no-store');

    const parsed = InvitationSchemas.lookup.safeParse(req.body);
    const invitation = parsed.success ? await InvitationService.findValid(parsed.data.token) : null;

    if (!invitation) {
      throw new HttpException(404, INVALID_INVITATION_MESSAGE);
    }

    return res.json({
      success: true,
      data: {email: invitation.email, workspaceName: invitation.workspaceName, role: invitation.role},
    });
  }

  /**
   * Accept an invitation as the logged-in user (existing account, same e-mail).
   * POST /invitations/accept
   * Body: { token: string }
   * Response data: { workspaceId, workspaceName, role }
   */
  @Post('accept')
  @Middleware([isAuthenticated, requireEmailVerified])
  @CatchAsync
  private async accept(req: Request, res: Response, _next: NextFunction) {
    const parsed = InvitationSchemas.accept.safeParse(req.body);

    if (!parsed.success) {
      throw new HttpException(404, INVALID_INVITATION_MESSAGE);
    }

    const user = await UserService.id(res.locals.auth.userId as string);

    if (!user) {
      throw new HttpException(401, 'Not authenticated');
    }

    const accepted = await InvitationService.accept(parsed.data.token, user.id, user.email);

    return res.json({success: true, data: accepted});
  }
}
