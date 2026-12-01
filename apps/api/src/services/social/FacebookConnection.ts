import {randomBytes} from 'node:crypto';
import type {Request, Response} from 'express';

import {isSocialTokenEncryptionKey} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {redis} from '../../database/redis.js';
import {BadRequest, NotFound} from '../../exceptions/index.js';
import {newChannelDefaults} from './ChannelDefaults.js';
import {InstagramConnectionError, InstagramFacebookOAuth} from './InstagramFacebookOAuth.js';
import {InstagramOAuthState, type InstagramOAuthPayload} from './InstagramOAuthState.js';
import type {SocialConnection} from './SocialAdapter.js';
import {decryptSocialToken, encryptSocialToken} from './socialTokenCrypto.js';

export function facebookConfig() {
  const {FACEBOOK_ENABLED, FACEBOOK_APP_ID, FACEBOOK_APP_SECRET, SOCIAL_TOKEN_ENCRYPTION_KEY, API_URI, DASHBOARD_URI} = process.env;
  if (FACEBOOK_ENABLED === 'false' || !/^\d+$/.test(FACEBOOK_APP_ID ?? '') || !FACEBOOK_APP_SECRET ||
      !isSocialTokenEncryptionKey(SOCIAL_TOKEN_ENCRYPTION_KEY ?? '')) return null;
  try {
    const api = new URL(API_URI!); const dashboard = new URL(DASHBOARD_URI!);
    if (!['http:', 'https:'].includes(api.protocol) || !['http:', 'https:'].includes(dashboard.protocol)) return null;
    const version = process.env.FACEBOOK_GRAPH_API_VERSION || 'v25.0';
    if (!/^v\d+\.\d+$/.test(version)) return null;
    return {appId: FACEBOOK_APP_ID!, appSecret: FACEBOOK_APP_SECRET, graphApiVersion: version,
      redirectUri: new URL('/facebook/callback', api).href,
      dashboardUrl: new URL('/settings?tab=social', dashboard).href,
      tokenEncryptionKey: SOCIAL_TOKEN_ENCRYPTION_KEY!,
      scopes: process.env.FACEBOOK_SCOPES?.split(',').map(s => s.trim()).filter(Boolean)};
  } catch { return null; }
}
type Config = NonNullable<ReturnType<typeof facebookConfig>>;
type Candidate = Omit<SocialConnection, 'tokenExpiresAt'>;
type Offer = {payload: InstagramOAuthPayload; candidates: Candidate[]};
const key = (ticket: string) => `social:oauth:facebook:selection:${ticket}`;
const ownerKey = (owner: {userId: string; workspaceId: string}) => `social:oauth:facebook:owner:${owner.workspaceId}:${owner.userId}`;
async function load(ticket: string, owner: {userId: string; workspaceId: string}) {
  if (!/^[a-f0-9]{64}$/.test(ticket)) throw new NotFound('Facebook connection');
  const raw = await redis.get(key(ticket));
  if (!raw) throw new NotFound('Facebook connection');
  const offer = JSON.parse(raw) as Offer;
  if (offer.payload.userId !== owner.userId || offer.payload.workspaceId !== owner.workspaceId) throw new NotFound('Facebook connection');
  if (offer.payload.accountId) {
    const account = await prisma.socialAccount.findFirst({where: {id: offer.payload.accountId, workspaceId: owner.workspaceId, platform: 'FACEBOOK'}, select: {id: true}});
    if (!account) offer.payload.accountId = null;
  }
  return {raw, offer};
}
async function candidates(offer: Offer) {
  const existing = await prisma.socialAccount.findMany({where: {workspaceId: offer.payload.workspaceId, platform: 'FACEBOOK', platformUserId: {in: offer.candidates.map(c => c.platformUserId)}}});
  return offer.candidates.flatMap(candidate => {
    const account = existing.find(a => a.platformUserId === candidate.platformUserId);
    if (offer.payload.accountId && account?.id !== offer.payload.accountId) return [];
    return [{candidate, locked: !offer.payload.accountId && !!account}];
  });
}
export const FacebookConnection = {
  async start(res: Response, config: Config, payload: InstagramOAuthPayload, switchAccount?: boolean) {
    await redis.eval("local old = redis.call('GET', KEYS[1]); if old then redis.call('DEL', ARGV[1] .. old); redis.call('DEL', KEYS[1]); end; return 1", 1, ownerKey(payload), 'social:oauth:facebook:selection:');
    const oauth = new InstagramFacebookOAuth(config, true);
    const state = await InstagramOAuthState.issue(res, {...payload, provider: 'FACEBOOK', requestedScopes: oauth.requestedScopes()}, config.redirectUri.startsWith('https:'));
    return oauth.getAuthorizationUrl(state, switchAccount);
  },
  async callback(req: Request, res: Response, config: Config) {
    const url = new URL(config.dashboardUrl);
    const redirect = (result: string) => {url.searchParams.set('socialResult', result); return res.redirect(url.href);};
    const payload = await InstagramOAuthState.consume(req, res, config.redirectUri.startsWith('https:'));
    if (!payload || payload.provider !== 'FACEBOOK') return redirect('error');
    const membership = await prisma.membership.findUnique({where: {userId_workspaceId: {userId: payload.userId, workspaceId: payload.workspaceId}}});
    if (!membership || !['ADMIN', 'OWNER'].includes(membership.role)) return redirect('error');
    url.searchParams.set('workspaceId', payload.workspaceId);
    url.searchParams.set('socialPlatform', 'FACEBOOK');
    if (payload.accountId) url.searchParams.set('socialAccount', payload.accountId);
    if (req.query.error_reason === 'user_denied' || req.query.error === 'access_denied') return redirect('cancelled');
    if (typeof req.query.error === 'string') return redirect('error');
    if (typeof req.query.code !== 'string' || !req.query.code) return redirect('error');
    try {
      const found = await new InstagramFacebookOAuth(config, true).discover(req.query.code, undefined, payload.requestedScopes ?? null);
      const offer: Offer = {payload, candidates: found.map(({tokenExpiresAt, ...c}) => ({...c, accessToken: encryptSocialToken(c.accessToken, config.tokenEncryptionKey)}))};
      if (!(await candidates(offer)).length) throw new InstagramConnectionError('page_not_found');
      const ticket = randomBytes(32).toString('hex');
      await redis.multi().set(key(ticket), JSON.stringify(offer), 'EX', 900).set(ownerKey(payload), ticket, 'EX', 900).exec();
      url.searchParams.set('socialConnection', ticket);
      return redirect('select');
    } catch (error) {
      if (error instanceof InstagramConnectionError && error.reason === 'consent_required') {
        const account = payload.accountId ? await prisma.socialAccount.findFirst({where: {id: payload.accountId, workspaceId: payload.workspaceId, platform: 'FACEBOOK'}}) : null;
        return res.redirect(await FacebookConnection.start(res, config, {...payload, accountId: account?.id ?? null}));
      }
      if (error instanceof InstagramConnectionError) url.searchParams.set('socialFailure', error.reason);
      return redirect('error');
    }
  },
  async view(ticket: string, owner: {userId: string; workspaceId: string}) {
    const {offer} = await load(ticket, owner);
    return {accountId: offer.payload.accountId, identities: (await candidates(offer)).map(({candidate: c, locked}) => ({id: c.platformUserId, username: c.username, displayName: c.displayName, avatarUrl: c.avatarUrl, locked}))};
  },
  async finish(config: Config, ticket: string, owner: {userId: string; workspaceId: string}, ids: string[]) {
    const {raw, offer} = await load(ticket, owner);
    const available = await candidates(offer);
    const unique = new Set(ids);
    const chosen = available.filter(({candidate, locked}) => !locked && unique.has(candidate.platformUserId));
    if (!ids.length || unique.size !== ids.length || chosen.length !== ids.length) throw new BadRequest('Invalid Facebook page selection');
    for (const {candidate} of chosen) {
      const url = new URL(`https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(candidate.platformUserId)}`);
      const response = await fetch(url, {headers: {Authorization: `Bearer ${decryptSocialToken(candidate.accessToken, config.tokenEncryptionKey)}`}, signal: AbortSignal.timeout(25000)});
      if (!response.ok) throw new BadRequest('Facebook page unavailable');
    }
    const consumed = await redis.eval("if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0", 1, key(ticket), raw);
    if (consumed !== 1) throw new NotFound('Facebook connection');
    await prisma.$transaction(async tx => {
      const membership = await tx.membership.findUnique({where: {userId_workspaceId: owner}});
      if (!membership || !['ADMIN', 'OWNER'].includes(membership.role)) throw new NotFound('Facebook connection');
      for (const {candidate: c} of chosen) {
        const where = {workspaceId_platform_platformUserId: {workspaceId: owner.workspaceId, platform: 'FACEBOOK', platformUserId: c.platformUserId}};
        const old = await tx.socialAccount.findUnique({where});
        if ((offer.payload.accountId && old?.id !== offer.payload.accountId) || (!offer.payload.accountId && old)) throw new BadRequest('Facebook page already connected');
        const data = {username: c.username, displayName: c.displayName, avatarUrl: c.avatarUrl, accessToken: c.accessToken, refreshToken: null, tokenExpiresAt: null, scopes: c.scopes, meta: c.meta, status: 'CONNECTED' as const, errorMessage: null, disconnectedAt: null, lastVerifiedAt: new Date()};
        const fresh = old ? {} : await newChannelDefaults(tx, owner.workspaceId, 'FACEBOOK');
        await tx.socialAccount.upsert({where, create: {...data, ...fresh, workspaceId: owner.workspaceId, platform: 'FACEBOOK', platformUserId: c.platformUserId}, update: data});
      }
    });
  },
};
