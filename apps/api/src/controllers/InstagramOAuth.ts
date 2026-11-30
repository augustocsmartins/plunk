import {Controller, Get} from '@overnightjs/core';
import type {SocialChannelResult} from '@plunk/types';
import type {NextFunction, Request, Response} from 'express';
import signale from 'signale';

import {loadInstagramConfig} from '../app/instagramConfig.js';
import {DASHBOARD_URI} from '../app/constants.js';
import {prisma} from '../database/prisma.js';
import {InstagramOAuthState} from '../services/social/InstagramOAuthState.js';
import {SocialAccountService} from '../services/social/SocialAccountService.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/**
 * Instagram OAuth return. It is a browser navigation with no workspace header, so the user, the
 * Workspace and the role come from the one-time state and the database. Always redirects to
 * /settings?tab=social with a fixed result code; the Workspace id is added only once validated.
 */
@Controller('instagram')
export class InstagramOAuth {
  @Get('callback')
  @CatchAsync
  public async callback(req: Request, res: Response, _next: NextFunction) {
    const config = loadInstagramConfig();
    if (!config) {
      return res.status(404).json({success: false, error: 'Instagram is disabled'});
    }

    const redirect = (result: SocialChannelResult, workspaceId?: string) => {
      const url = new URL(config.dashboardSettingsUrl || `${DASHBOARD_URI}/settings?tab=social`);
      if (workspaceId) {
        url.searchParams.set('workspaceId', workspaceId);
      }
      url.searchParams.set('socialResult', result);
      return res.redirect(url.toString());
    };

    const payload = await InstagramOAuthState.consume(req, res, config.redirectUri.startsWith('https://'));
    if (!payload) {
      return redirect('error');
    }

    // Fresh read: the cached membership could still show a role revoked during the consent screen.
    const membership = await prisma.membership.findUnique({
      where: {userId_workspaceId: {userId: payload.userId, workspaceId: payload.workspaceId}},
    });
    if (!membership || (membership.role !== 'ADMIN' && membership.role !== 'OWNER')) {
      return redirect('error');
    }

    const {code, error} = req.query;
    if (typeof error === 'string') {
      return redirect('cancelled', payload.workspaceId);
    }
    if (typeof code !== 'string' || !code) {
      return redirect('error', payload.workspaceId);
    }

    try {
      return redirect(await SocialAccountService.completeInstagram(config, payload, code), payload.workspaceId);
    } catch (e) {
      signale.error('Instagram callback failed', e instanceof Error ? e.name : 'unknown');
      return redirect('error', payload.workspaceId);
    }
  }
}
