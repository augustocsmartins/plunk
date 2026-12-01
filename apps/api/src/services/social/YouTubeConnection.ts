import {randomBytes} from 'node:crypto';

import type {Request, Response} from 'express';
import signale from 'signale';

import {isSocialTokenEncryptionKey} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {redis} from '../../database/redis.js';
import {BadRequest, NotFound} from '../../exceptions/index.js';
import {newChannelDefaults} from './ChannelDefaults.js';
import {InstagramOAuthState, type InstagramOAuthPayload} from './InstagramOAuthState.js';
import {YOUTUBE_SCOPE, YouTubeAdapter} from './YouTubeAdapter.js';
import {encryptSocialToken} from './socialTokenCrypto.js';

const PLATFORM = 'YOUTUBE';
const OFFER_TTL_SECONDS = 900;
const CANCELLED = ['access_denied', 'user_cancelled_login', 'user_cancelled_authorize'];

export function youtubeConfig() {
  const {YOUTUBE_ENABLED, YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, SOCIAL_TOKEN_ENCRYPTION_KEY, API_URI, DASHBOARD_URI} = process.env;
  const clientId = YOUTUBE_CLIENT_ID?.trim() ?? '';
  const clientSecret = YOUTUBE_CLIENT_SECRET?.trim() ?? '';
  if (YOUTUBE_ENABLED === 'false' || !clientId || !clientSecret || !isSocialTokenEncryptionKey(SOCIAL_TOKEN_ENCRYPTION_KEY ?? '')) return null;
  try {
    const api = new URL(API_URI!); const dashboard = new URL(DASHBOARD_URI!);
    if (!['http:', 'https:'].includes(api.protocol) || !['http:', 'https:'].includes(dashboard.protocol)) return null;
    return {
      clientId, clientSecret,
      redirectUri: new URL('/youtube/callback', api).href,
      dashboardUrl: new URL('/settings?tab=social', dashboard).href,
      tokenEncryptionKey: SOCIAL_TOKEN_ENCRYPTION_KEY!,
      scopes: process.env.YOUTUBE_SCOPES?.split(/[\s,]+/).filter(Boolean),
    };
  } catch { return null; }
}
export type YouTubeConfig = NonNullable<ReturnType<typeof youtubeConfig>>;

type Owner = {userId: string; workspaceId: string};
type Channel = {platformUserId: string; username: string; displayName: string | null; avatarUrl: string | null};
/** One Google login serves every channel it owns, so they share the credentials. */
type Offer = {
  payload: InstagramOAuthPayload; channels: Channel[];
  accessToken: string; refreshToken: string | null; tokenExpiresAt: string; scopes: string[];
};
const key = (ticket: string) => `social:oauth:youtube:selection:${ticket}`;
const ownerKey = (owner: Owner) => `social:oauth:youtube:owner:${owner.workspaceId}:${owner.userId}`;
const isAdmin = (role: string | undefined) => role === 'ADMIN' || role === 'OWNER';

export function youtubeAdapter(config: YouTubeConfig) {
  return new YouTubeAdapter(config);
}

async function load(ticket: string, owner: Owner) {
  if (!/^[a-f0-9]{64}$/.test(ticket)) throw new NotFound('YouTube connection');
  const raw = await redis.get(key(ticket));
  if (!raw) throw new NotFound('YouTube connection');
  const offer = JSON.parse(raw) as Offer;
  if (offer.payload.userId !== owner.userId || offer.payload.workspaceId !== owner.workspaceId) throw new NotFound('YouTube connection');
  if (offer.payload.accountId) {
    const account = await prisma.socialAccount.findFirst({where: {id: offer.payload.accountId, workspaceId: owner.workspaceId, platform: PLATFORM}, select: {id: true}});
    if (!account) offer.payload.accountId = null;
  }
  return {raw, offer};
}

/** The offered channels: those this Workspace already holds are locked; a reconnect offers only its own card. */
async function standing(offer: Offer) {
  const existing = await prisma.socialAccount.findMany({where: {
    workspaceId: offer.payload.workspaceId, platform: PLATFORM, platformUserId: {in: offer.channels.map(channel => channel.platformUserId)},
  }});
  return offer.channels.flatMap(channel => {
    const account = existing.find(candidate => candidate.platformUserId === channel.platformUserId);
    if (offer.payload.accountId && account?.id !== offer.payload.accountId) return [];
    return [{channel, locked: !offer.payload.accountId && !!account}];
  });
}

export const YouTubeConnection = {
  /** Issues the OAuth state and returns the Google consent URL. A new start discards the channels an abandoned one offered. */
  async start(res: Response, config: YouTubeConfig, payload: InstagramOAuthPayload) {
    await redis.eval("local old = redis.call('GET', KEYS[1]); if old then redis.call('DEL', ARGV[1] .. old); redis.call('DEL', KEYS[1]); end; return 1", 1, ownerKey(payload), 'social:oauth:youtube:selection:');
    const adapter = youtubeAdapter(config);
    const state = await InstagramOAuthState.issue(res, {...payload, provider: PLATFORM, requestedScopes: adapter.requestedScopes()}, config.redirectUri.startsWith('https:'));
    return adapter.getAuthorizationUrl(state);
  },

  async callback(req: Request, res: Response, config: YouTubeConfig) {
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
    if (typeof req.query.error === 'string' && CANCELLED.includes(req.query.error)) return redirect('cancelled');
    if (typeof req.query.error === 'string' || typeof req.query.code !== 'string' || !req.query.code) return redirect('error', 'error_connecting');

    const restart = async () => res.redirect(await YouTubeConnection.start(res, config, {...payload, accountId: await reconnectTarget(payload)}));
    try {
      const adapter = youtubeAdapter(config);
      const authorization = await adapter.exchangeCode(req.query.code);
      const requested = payload.requestedScopes ?? null;
      const granted = authorization.scopes ?? requested;
      // Consent sessions started before the requested scopes were saved restart when Google reports no grant.
      if (!granted) return await restart();
      if (!YOUTUBE_SCOPE.UPLOAD.some(scope => granted.includes(scope))) return redirect('error', 'publish_permission_missing');

      const channels = await adapter.fetchChannels(authorization.accessToken);
      if (!channels.length) return redirect('error', 'no_youtube_channels');

      const accountId = await reconnectTarget(payload);
      const offer: Offer = {
        payload: {...payload, accountId},
        channels: channels.map(channel => ({
          platformUserId: channel.id,
          username: (channel.customUrl ?? channel.id).replace(/^@+/, ''),
          displayName: channel.title, avatarUrl: channel.thumbnail,
        })),
        accessToken: encryptSocialToken(authorization.accessToken, config.tokenEncryptionKey),
        refreshToken: authorization.refreshToken && encryptSocialToken(authorization.refreshToken, config.tokenEncryptionKey),
        tokenExpiresAt: authorization.tokenExpiresAt.toISOString(), scopes: granted,
      };
      if (!(await standing(offer)).length) return redirect('error', 'channel_not_found');

      const ticket = randomBytes(32).toString('hex');
      await redis.multi().set(key(ticket), JSON.stringify(offer), 'EX', OFFER_TTL_SECONDS).set(ownerKey(payload), ticket, 'EX', OFFER_TTL_SECONDS).exec();
      url.searchParams.set('socialConnection', ticket);
      return redirect('select');
    } catch (error) {
      signale.warn('YouTube callback failed', error instanceof Error ? error.name : 'unknown');
      return redirect('error', 'error_connecting');
    }
  },

  async view(ticket: string, owner: Owner) {
    const {offer} = await load(ticket, owner);
    return {accountId: offer.payload.accountId, identities: (await standing(offer)).map(({channel: c, locked}) => ({
      id: c.platformUserId, username: c.username, displayName: c.displayName, avatarUrl: c.avatarUrl, locked,
    }))};
  },

  async finish(_config: YouTubeConfig, ticket: string, owner: Owner, ids: string[]) {
    const {raw, offer} = await load(ticket, owner);
    const available = await standing(offer);
    const unique = new Set(ids);
    const chosen = available.filter(({channel, locked}) => !locked && unique.has(channel.platformUserId));
    if (!ids.length || unique.size !== ids.length || chosen.length !== ids.length) throw new BadRequest('Invalid YouTube channel selection');
    const consumed = await redis.eval("if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0", 1, key(ticket), raw);
    if (consumed !== 1) throw new NotFound('YouTube connection');
    await prisma.$transaction(async tx => {
      const membership = await tx.membership.findUnique({where: {userId_workspaceId: owner}});
      if (!isAdmin(membership?.role)) throw new NotFound('YouTube connection');
      for (const {channel: c} of chosen) {
        const where = {workspaceId_platform_platformUserId: {workspaceId: owner.workspaceId, platform: PLATFORM, platformUserId: c.platformUserId}};
        const old = await tx.socialAccount.findUnique({where});
        if ((offer.payload.accountId && old?.id !== offer.payload.accountId) || (!offer.payload.accountId && old)) throw new BadRequest('YouTube channel already connected');
        const now = new Date();
        const data = {
          username: c.username, displayName: c.displayName, avatarUrl: c.avatarUrl, accessToken: offer.accessToken, refreshToken: offer.refreshToken,
          tokenExpiresAt: new Date(offer.tokenExpiresAt), scopes: offer.scopes, meta: {channelId: c.platformUserId, tokenRefreshedAt: now.toISOString()},
          status: 'CONNECTED' as const, errorMessage: null, disconnectedAt: null, lastVerifiedAt: now,
        };
        const fresh = old ? {} : await newChannelDefaults(tx, owner.workspaceId, PLATFORM);
        await tx.socialAccount.upsert({
          where,
          create: {...data, ...fresh, workspaceId: owner.workspaceId, platform: PLATFORM, platformUserId: c.platformUserId, connectedAt: now},
          update: {...data, ...(old?.status === 'CONNECTED' ? {} : {connectedAt: now})},
        });
      }
    });
  },
};

/** The card being reconnected, only while it still belongs to this Workspace and network. */
async function reconnectTarget(payload: InstagramOAuthPayload): Promise<string | null> {
  if (!payload.accountId) return null;
  const account = await prisma.socialAccount.findFirst({where: {id: payload.accountId, workspaceId: payload.workspaceId, platform: PLATFORM}, select: {id: true}});
  return account?.id ?? null;
}
