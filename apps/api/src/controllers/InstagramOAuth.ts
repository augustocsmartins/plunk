import {Controller, Get} from '@overnightjs/core';
import type {InstagramLoginMethod, SocialChannelResult} from '@plunk/types';
import type {Request, Response} from 'express';
import signale from 'signale';

import {loadInstagramConfig} from '../app/instagramConfig.js';
import {prisma} from '../database/prisma.js';
import {InstagramAdapter} from '../services/social/InstagramAdapter.js';
import {decryptSocialToken} from '../services/social/socialTokenCrypto.js';
import {InstagramConnectionSelection} from '../services/social/InstagramConnectionSelection.js';
import {InstagramConnectionError, InstagramFacebookOAuth} from '../services/social/InstagramFacebookOAuth.js';
import {InstagramOAuthState} from '../services/social/InstagramOAuthState.js';
import {SocialAccountService} from '../services/social/SocialAccountService.js';
import {CatchAsync} from '../utils/asyncHandler.js';

@Controller('instagram')
export class InstagramOAuth {
  @Get('callback')
  @CatchAsync
  public callback(req: Request, res: Response) {
    return finishCallback(req, res, 'INSTAGRAM');
  }

  @Get('facebook/callback')
  @CatchAsync
  public facebookCallback(req: Request, res: Response) {
    return finishCallback(req, res, 'UNIFIED');
  }
}

/** Both Meta redirects bind the user, workspace, permissions and provider to the one-time state. */
async function finishCallback(req: Request, res: Response, method: InstagramLoginMethod) {
  const config = loadInstagramConfig();
  const callbackUri = method === 'UNIFIED' ? config?.facebook?.redirectUri : config?.appId && config.redirectUri;
  if (!config || !callbackUri) return res.status(404).json({success: false, error: 'Instagram is disabled'});

  const url = new URL(config.dashboardSettingsUrl);
  const redirect = (result: SocialChannelResult | 'select') => {
    url.searchParams.set('socialResult', result);
    return res.redirect(url.toString());
  };

  const payload = await InstagramOAuthState.consume(req, res, callbackUri.startsWith('https://'));
  if (!payload || payload.provider || (payload.method ?? 'INSTAGRAM') !== method) return redirect('error');

  const membership = await prisma.membership.findUnique({
    where: {userId_workspaceId: {userId: payload.userId, workspaceId: payload.workspaceId}},
  });
  if (!membership || (membership.role !== 'ADMIN' && membership.role !== 'OWNER')) return redirect('error');

  url.searchParams.set('workspaceId', payload.workspaceId);
  if (payload.method) {
    url.searchParams.set('socialMethod', method);
    if (payload.accountId) url.searchParams.set('socialAccount', payload.accountId);
  }

  const {code, error} = req.query;
  if (typeof error === 'string') return redirect('cancelled');
  if (typeof code !== 'string' || !code) return redirect('error');

  try {
    // Existing API clients that omit the method keep the direct completion contract.
    if (!payload.method) return redirect(await SocialAccountService.completeInstagram(config, payload, code));

    if (method === 'UNIFIED' && payload.accountId) {
      const target = await prisma.socialAccount.findFirst({where: {id: payload.accountId, workspaceId: payload.workspaceId, platform: 'INSTAGRAM'}});
      const meta = target?.meta && typeof target.meta === 'object' && !Array.isArray(target.meta) ? target.meta : {};
      if (target?.metaLogin === 'INSTAGRAM' && target.accessToken && !meta.appScopedId) {
        try {
          const identity = await new InstagramAdapter(config).verifyConnection(decryptSocialToken(target.accessToken, config.tokenEncryptionKey));
          if (identity.meta.appScopedId === target.platformUserId && identity.platformUserId !== target.platformUserId) {
            payload.legacyReconnect = {professionalId: identity.platformUserId, previousId: target.platformUserId, accessToken: target.accessToken};
          }
        } catch {
          // A failed lookup leaves the normal identity check in place.
        }
      }
    }
    const connections = method === 'UNIFIED'
      ? await new InstagramFacebookOAuth(config.facebook!).discover(code, async ids => {
        const existing = await prisma.socialAccount.findMany({
          where: {workspaceId: payload.workspaceId, platform: 'INSTAGRAM', platformUserId: {in: ids}},
          select: {id: true, platformUserId: true, metaLogin: true},
        });
        return new Set(ids.filter(id => {
          const account = existing.find(item => item.platformUserId === id);
          return payload.accountId ? (account?.id === payload.accountId || (!account && payload.legacyReconnect?.professionalId === id)) : !account || account.metaLogin === 'UNIFIED';
        }));
      }, payload.requestedScopes)
      : [await SocialAccountService.discoverInstagram(config, code)];
    const ticket = await InstagramConnectionSelection.issue(config, payload, method, connections);
    url.searchParams.set('socialConnection', ticket);
    return redirect('select');
  } catch (error) {
    if (error instanceof InstagramConnectionError) url.searchParams.set('socialFailure', error.reason);
    signale.warn('Instagram callback failed', error instanceof Error ? error.name : 'unknown');
    return redirect('error');
  }
}
