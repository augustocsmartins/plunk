import {randomBytes} from 'node:crypto';

import type {Request, Response} from 'express';
import signale from 'signale';

import {isSocialTokenEncryptionKey} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {redis} from '../../database/redis.js';
import {BadRequest, NotFound} from '../../exceptions/index.js';
import {newChannelDefaults} from './ChannelDefaults.js';
import {InstagramOAuthState, type InstagramOAuthPayload} from './InstagramOAuthState.js';
import {TIKTOK_PUBLISH_SCOPE, TikTokAdapter} from './TikTokAdapter.js';
import {encryptSocialToken} from './socialTokenCrypto.js';

const PLATFORM = 'TIKTOK';
const OFFER_TTL_SECONDS = 900;
const CANCELLED = ['access_denied', 'user_cancelled_login', 'user_cancelled_authorize'];

export function tiktokConfig() {
  const {TIKTOK_ENABLED, TIKTOK_CLIENT_ID, TIKTOK_CLIENT_SECRET, SOCIAL_TOKEN_ENCRYPTION_KEY, API_URI, DASHBOARD_URI} = process.env;
  const clientId = TIKTOK_CLIENT_ID?.trim() ?? '';
  const clientSecret = TIKTOK_CLIENT_SECRET?.trim() ?? '';
  if (TIKTOK_ENABLED === 'false' || !clientId || !clientSecret || !isSocialTokenEncryptionKey(SOCIAL_TOKEN_ENCRYPTION_KEY ?? '')) return null;
  try {
    const api = new URL(API_URI!); const dashboard = new URL(DASHBOARD_URI!);
    if (!['http:', 'https:'].includes(api.protocol) || !['http:', 'https:'].includes(dashboard.protocol)) return null;
    return {
      clientId, clientSecret,
      redirectUri: new URL('/tiktok/callback', api).href,
      dashboardUrl: new URL('/settings?tab=social', dashboard).href,
      tokenEncryptionKey: SOCIAL_TOKEN_ENCRYPTION_KEY!,
      scopes: process.env.TIKTOK_SCOPES?.split(/[\s,]+/).filter(Boolean),
    };
  } catch { return null; }
}
export type TikTokConfig = NonNullable<ReturnType<typeof tiktokConfig>>;

type Owner = {userId: string; workspaceId: string};
type Candidate = {
  platformUserId: string; username: string | null; displayName: string | null; avatarUrl: string | null;
  accessToken: string; refreshToken: string | null; tokenExpiresAt: string; scopes: string[];
};
type Offer = {payload: InstagramOAuthPayload; candidate: Candidate};
const key = (ticket: string) => `social:oauth:tiktok:selection:${ticket}`;
const ownerKey = (owner: Owner) => `social:oauth:tiktok:owner:${owner.workspaceId}:${owner.userId}`;
const isAdmin = (role: string | undefined) => role === 'ADMIN' || role === 'OWNER';

export function tiktokAdapter(config: TikTokConfig) {
  return new TikTokAdapter(config);
}

async function load(ticket: string, owner: Owner) {
  if (!/^[a-f0-9]{64}$/.test(ticket)) throw new NotFound('TikTok connection');
  const raw = await redis.get(key(ticket));
  if (!raw) throw new NotFound('TikTok connection');
  const offer = JSON.parse(raw) as Offer;
  if (offer.payload.userId !== owner.userId || offer.payload.workspaceId !== owner.workspaceId) throw new NotFound('TikTok connection');
  if (offer.payload.accountId) {
    const account = await prisma.socialAccount.findFirst({where: {id: offer.payload.accountId, workspaceId: owner.workspaceId, platform: PLATFORM}, select: {id: true}});
    if (!account) offer.payload.accountId = null;
  }
  return {raw, offer};
}

/** The offered profile, locked when this Workspace already holds it and no reconnect is under way. */
async function standing(offer: Offer) {
  const {payload, candidate} = offer;
  const account = await prisma.socialAccount.findUnique({where: {workspaceId_platform_platformUserId: {
    workspaceId: payload.workspaceId, platform: PLATFORM, platformUserId: candidate.platformUserId,
  }}});
  if (payload.accountId) return account?.id === payload.accountId ? {candidate, locked: false} : null;
  return {candidate, locked: !!account};
}

export const TikTokConnection = {
  /** Issues the OAuth state and returns the TikTok consent URL. A new start discards the profile an abandoned one offered. */
  async start(res: Response, config: TikTokConfig, payload: InstagramOAuthPayload) {
    await redis.eval("local old = redis.call('GET', KEYS[1]); if old then redis.call('DEL', ARGV[1] .. old); redis.call('DEL', KEYS[1]); end; return 1", 1, ownerKey(payload), 'social:oauth:tiktok:selection:');
    const adapter = tiktokAdapter(config);
    const state = await InstagramOAuthState.issue(res, {...payload, provider: PLATFORM, requestedScopes: adapter.requestedScopes()}, config.redirectUri.startsWith('https:'));
    return adapter.getAuthorizationUrl(state);
  },

  async callback(req: Request, res: Response, config: TikTokConfig) {
    const url = new URL(config.dashboardUrl);
    const redirect = (result: string, failure?: string) => {
      url.searchParams.set('socialResult', result);
      if (failure) url.searchParams.set('socialFailure', failure);
      return res.redirect(url.href);
    };
    const payload = await InstagramOAuthState.consume(req, res, config.redirectUri.startsWith('https:'));
    if (!payload || payload.provider !== PLATFORM) return redirect('error');
    const membership = await prisma.membership.findUnique({where: {userId_workspaceId: {userId: payload.userId, workspaceId: payload.workspaceId}}});
    if (!isAdmin(membership?.role)) return redirect('error');

    url.searchParams.set('workspaceId', payload.workspaceId);
    url.searchParams.set('socialPlatform', PLATFORM);
    if (payload.accountId) url.searchParams.set('socialAccount', payload.accountId);
    if (typeof req.query.error === 'string' && CANCELLED.includes(req.query.error) || req.query.error_reason === 'user_denied') return redirect('cancelled');
    if (typeof req.query.error === 'string' || typeof req.query.code !== 'string' || !req.query.code) return redirect('error', 'error_connecting');

    const restart = async () => res.redirect(await TikTokConnection.start(res, config, {...payload, accountId: await reconnectTarget(payload)}));
    try {
      const adapter = tiktokAdapter(config);
      const authorization = await adapter.exchangeCode(req.query.code);
      const requested = payload.requestedScopes ?? null;
      const granted = authorization.scopes ?? requested;
      // Consent sessions started before the requested scopes were saved restart when TikTok reports no grant.
      if (!granted) return await restart();
      if (!granted.includes(TIKTOK_PUBLISH_SCOPE)) return redirect('error', 'publish_permission_missing');

      const identity = await adapter.fetchProfile(authorization.accessToken, granted);
      const accountId = await reconnectTarget(payload);
      if (accountId) {
        const target = await prisma.socialAccount.findUnique({where: {id: accountId}, select: {platformUserId: true}});
        if (target?.platformUserId !== identity.platformUserId) return redirect('error', 'wrong_account');
      }

      const offer: Offer = {payload: {...payload, accountId}, candidate: {
        platformUserId: identity.platformUserId, username: identity.username, displayName: identity.displayName, avatarUrl: identity.avatarUrl,
        accessToken: encryptSocialToken(authorization.accessToken, config.tokenEncryptionKey),
        refreshToken: authorization.refreshToken && encryptSocialToken(authorization.refreshToken, config.tokenEncryptionKey),
        tokenExpiresAt: authorization.tokenExpiresAt.toISOString(), scopes: granted,
      }};
      const ticket = randomBytes(32).toString('hex');
      await redis.multi().set(key(ticket), JSON.stringify(offer), 'EX', OFFER_TTL_SECONDS).set(ownerKey(payload), ticket, 'EX', OFFER_TTL_SECONDS).exec();
      url.searchParams.set('socialConnection', ticket);
      return redirect('select');
    } catch (error) {
      signale.warn('TikTok callback failed', error instanceof Error ? error.name : 'unknown');
      return redirect('error', 'error_connecting');
    }
  },

  async view(ticket: string, owner: Owner) {
    const {offer} = await load(ticket, owner);
    const shown = await standing(offer);
    const c = offer.candidate;
    return {accountId: offer.payload.accountId, identities: shown
      ? [{id: c.platformUserId, username: c.username, displayName: c.displayName, avatarUrl: c.avatarUrl, locked: shown.locked}]
      : []};
  },

  async finish(config: TikTokConfig, ticket: string, owner: Owner, ids: string[]) {
    const {raw, offer} = await load(ticket, owner);
    const shown = await standing(offer);
    const unique = new Set(ids);
    const c = offer.candidate;
    if (!shown || shown.locked || ids.length !== 1 || unique.size !== 1 || ids[0] !== c.platformUserId) throw new BadRequest('Invalid TikTok profile selection');
    const consumed = await redis.eval("if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0", 1, key(ticket), raw);
    if (consumed !== 1) throw new NotFound('TikTok connection');
    await prisma.$transaction(async tx => {
      const membership = await tx.membership.findUnique({where: {userId_workspaceId: owner}});
      if (!isAdmin(membership?.role)) throw new NotFound('TikTok connection');
      const where = {workspaceId_platform_platformUserId: {workspaceId: owner.workspaceId, platform: PLATFORM, platformUserId: c.platformUserId}};
      const old = await tx.socialAccount.findUnique({where});
      if ((offer.payload.accountId && old?.id !== offer.payload.accountId) || (!offer.payload.accountId && old)) throw new BadRequest('TikTok profile already connected');
      const now = new Date();
      const data = {
        username: c.username, displayName: c.displayName, avatarUrl: c.avatarUrl, accessToken: c.accessToken, refreshToken: c.refreshToken,
        tokenExpiresAt: new Date(c.tokenExpiresAt), scopes: c.scopes, meta: {tokenRefreshedAt: now.toISOString()},
        status: 'CONNECTED' as const, errorMessage: null, disconnectedAt: null, lastVerifiedAt: now,
      };
      const fresh = old ? {} : await newChannelDefaults(tx, owner.workspaceId, PLATFORM);
      await tx.socialAccount.upsert({
        where,
        create: {...data, ...fresh, workspaceId: owner.workspaceId, platform: PLATFORM, platformUserId: c.platformUserId, connectedAt: now},
        update: {...data, ...(old?.status === 'CONNECTED' ? {} : {connectedAt: now})},
      });
    });
  },
};

/** The card being reconnected, only while it still belongs to this Workspace and network. */
async function reconnectTarget(payload: InstagramOAuthPayload): Promise<string | null> {
  if (!payload.accountId) return null;
  const account = await prisma.socialAccount.findFirst({where: {id: payload.accountId, workspaceId: payload.workspaceId, platform: PLATFORM}, select: {id: true}});
  return account?.id ?? null;
}
