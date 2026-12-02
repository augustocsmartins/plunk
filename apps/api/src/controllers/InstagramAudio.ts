import {Controller, Get, Middleware} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {prisma} from '../database/prisma.js';
import {NotFound, ValidationError} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {fieldError, messageFor} from '../services/posts/PostErrors.js';
import {scalarParam} from '../services/posts/PublishFilters.js';
import {AUDIO_TYPES, type AudioType, getInstagramAudio, searchInstagramAudio, usesFacebookLogin} from '../services/social/InstagramAudio.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/**
 * Instagram audio for the Reel picker: search and one asset by id. Session only; every member who can post reads. Ported from TryPost
 * `InstagramAudioController`: an account of another network or workspace is a 404, an Instagram Login account is asked to link Facebook.
 */
@Controller('workspaces')
export class InstagramAudio {
  private async account(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    const account = await prisma.socialAccount.findFirst({
      where: {id: req.params.accountId as string, workspaceId, platform: 'INSTAGRAM', status: {not: 'DISCONNECTED'}},
      select: {id: true, workspaceId: true, platform: true, platformUserId: true, metaLogin: true, meta: true, accessToken: true, tokenExpiresAt: true},
    });
    if (!account) throw new NotFound('Social channel');
    if (!usesFacebookLogin(account)) throw new ValidationError([fieldError('q', 'posts.form.instagram.music.requires_facebook')], messageFor('posts.form.instagram.music.requires_facebook'));
    return account;
  }

  @Get(':workspaceId/social-channels/:accountId/instagram/audio')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async index(req: Request, res: Response, _next: NextFunction) {
    const account = await this.account(req, res);
    const q = scalarParam(req.query.q);
    const type = scalarParam(req.query.type);
    if (q !== null && q.length > 100) throw new ValidationError([fieldError('q', 'validation.string')], messageFor('validation.string'));
    if (type !== null && type !== '' && !(AUDIO_TYPES as readonly string[]).includes(type)) throw new ValidationError([fieldError('type', 'validation.in')], messageFor('validation.in'));
    const data = await searchInstagramAudio(account, q, type ? (type as AudioType) : null);
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Get(':workspaceId/social-channels/:accountId/instagram/audio/:audioId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async show(req: Request, res: Response, _next: NextFunction) {
    const account = await this.account(req, res);
    return res.set('Cache-Control', 'no-store').json({success: true, data: await getInstagramAudio(account, req.params.audioId as string)});
  }
}
