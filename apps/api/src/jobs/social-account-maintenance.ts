import {createHash, randomUUID} from 'node:crypto';

import type {Prisma, SocialAccount} from '@plunk/db';
import signale from 'signale';

import {type InstagramConfig, loadInstagramConfig} from '../app/instagramConfig.js';
import {prisma} from '../database/prisma.js';
import {redis} from '../database/redis.js';
import {
  type InstagramTokens,
  instagramAdapterForAccount,
  InstagramAdapterError,
  INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION,
} from '../services/social/InstagramAdapter.js';
import {facebookConfig} from '../services/social/FacebookConnection.js';
import {ThreadsAdapter} from '../services/social/ThreadsAdapter.js';
import {threadsConfig} from '../services/social/ThreadsConnection.js';
import {TikTokAdapter} from '../services/social/TikTokAdapter.js';
import {tiktokConfig} from '../services/social/TikTokConnection.js';
import {PinterestAdapter} from '../services/social/PinterestAdapter.js';
import {pinterestConfig} from '../services/social/PinterestConnection.js';
import {TelegramApi} from '../services/social/TelegramApi.js';
import {telegramConfig} from '../services/social/TelegramConnection.js';
import {YouTubeAdapter} from '../services/social/YouTubeAdapter.js';
import {youtubeConfig} from '../services/social/YouTubeConnection.js';
import {isTransientGraphFailure} from '../services/social/MetaGraphError.js';
import {decryptSocialToken, encryptSocialToken} from '../services/social/socialTokenCrypto.js';

export const SOCIAL_ACCOUNT_MAINTENANCE_INTERVAL_MS = 15 * 60_000;

const DAY_MS = 24 * 60 * 60_000;
const BATCH_SIZE = 50;
// The adapter times out each of the three possible Graph requests after 10 seconds.
const LOCK_MS = 120_000;
const BACKOFF_MS = 2 * SOCIAL_ACCOUNT_MAINTENANCE_INTERVAL_MS;

const RELEASE_LOCK = `
  if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('del', KEYS[1])
  end
  return 0
`;

function dueAccounts(now: number, methods: Array<'INSTAGRAM' | 'UNIFIED'>): Prisma.SocialAccountWhereInput {
  const dayAgo = new Date(now - DAY_MS);
  return {
    platform: {equals: 'INSTAGRAM', mode: 'insensitive'},
    metaLogin: {in: methods},
    status: 'CONNECTED',
    OR: [
      {tokenExpiresAt: {lte: new Date(now)}},
      {
        accessToken: {not: null},
        OR: [
          {tokenExpiresAt: {lte: new Date(now + DAY_MS)}, connectedAt: {lte: dayAgo}},
          {lastVerifiedAt: {lte: dayAgo}},
          {lastVerifiedAt: null},
          {webhookSubscribed: false},
          {webhookSubscriptionRevision: {lt: INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION}},
        ],
      },
    ],
  };
}

async function updateCurrent(account: SocialAccount, data: Prisma.SocialAccountUpdateManyMutationInput) {
  const {count} = await prisma.socialAccount.updateMany({
    where: {
      id: account.id,
      status: 'CONNECTED',
      metaLogin: account.metaLogin,
      platformUserId: account.platformUserId,
      webhookSubscriptionRevision: account.webhookSubscriptionRevision,
      connectedAt: account.connectedAt,
      accessToken: account.accessToken,
      refreshToken: account.refreshToken,
      tokenExpiresAt: account.tokenExpiresAt,
    },
    data,
  });
  return count === 1;
}

async function expire(account: SocialAccount, code: 'TOKEN_EXPIRED' | 'TOKEN_REJECTED' | 'IDENTITY_MISMATCH') {
  await updateCurrent(account, {status: 'TOKEN_EXPIRED', errorMessage: code, webhookSubscribed: false});
}

function accountMeta(account: SocialAccount): Prisma.JsonObject {
  const {meta} = account;
  return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
}

function tokenIssuedAt(account: SocialAccount): number {
  const storedRefresh = accountMeta(account).tokenRefreshedAt;
  const refreshTime = typeof storedRefresh === 'string' ? Date.parse(storedRefresh) : NaN;
  // OAuth records connectedAt for the new token. Health checks also change updatedAt.
  return Math.max(account.connectedAt.getTime(), Number.isFinite(refreshTime) ? refreshTime : 0);
}

/** Continue after temporary failures. Stop when the credential is rejected or the row has changed. */
async function attempt<T>(
  account: SocialAccount,
  operation: 'refresh' | 'verify' | 'subscribe',
  request: () => Promise<T>,
  save: (result: T) => Promise<boolean>,
): Promise<boolean> {
  const credential = createHash('sha256').update(account.accessToken ?? '').digest('hex');
  const key = `social-account-maintenance:retry:${account.id}:${credential}:${operation}`;
  if (Number(await redis.get(key)) > Date.now()) return true;

  let result: T;
  try {
    result = await request();
  } catch (error) {
    const code = error instanceof InstagramAdapterError ? error.code : 'UNKNOWN_ERROR';
    if (code === 'TOKEN_REJECTED' || code === 'IDENTITY_MISMATCH') {
      await expire(account, code);
      return false;
    }

    signale.warn('[SOCIAL ACCOUNT MAINTENANCE]', operation, account.id, code);
    await redis.psetex(key, BACKOFF_MS, String(Date.now() + BACKOFF_MS));
    return true;
  }

  return save(result);
}

interface MaintainedAdapter {
  refreshToken(accessToken: string): Promise<InstagramTokens>;
  verifyConnection(accessToken: string, expected?: {platformUserId: string; appScopedId?: string}): Promise<unknown>;
  subscribeWebhooks?(platformUserId: string, accessToken: string): Promise<void>;
}

async function maintainAccount(account: SocialAccount, adapter: MaintainedAdapter, encryptionKey: string) {
  const now = Date.now();
  const expiresAt = account.tokenExpiresAt?.getTime() ?? Infinity;
  if (expiresAt <= now) {
    await expire(account, 'TOKEN_EXPIRED');
    return;
  }
  if (!account.accessToken) return;

  let accessToken: string;
  try {
    accessToken = decryptSocialToken(account.accessToken, encryptionKey);
  } catch {
    signale.warn('[SOCIAL ACCOUNT MAINTENANCE]', account.id, 'TOKEN_DECRYPTION_FAILED');
    return;
  }

  if ((account.platform === 'THREADS' || account.metaLogin === 'INSTAGRAM') && expiresAt <= now + DAY_MS && tokenIssuedAt(account) <= now - DAY_MS) {
    const proceed = await attempt(
      account,
      'refresh',
      async () => {
        const replacement = await adapter.refreshToken(accessToken);
        const newExpiry = replacement.tokenExpiresAt?.getTime() ?? NaN;
        if (
          !replacement.accessToken?.trim() ||
          !Number.isFinite(newExpiry) ||
          newExpiry <= Math.max(expiresAt, Date.now())
        ) {
          throw new InstagramAdapterError('INVALID_RESPONSE');
        }
        return replacement;
      },
      async replacement => {
        const data = {
          accessToken: encryptSocialToken(replacement.accessToken, encryptionKey),
          refreshToken: null,
          tokenExpiresAt: replacement.tokenExpiresAt,
          meta: {...accountMeta(account), tokenRefreshedAt: new Date().toISOString()},
        };
        if (!(await updateCurrent(account, data))) return false;
        account = {...account, ...data};
        accessToken = replacement.accessToken;
        return true;
      },
    );
    if (!proceed) return;
  }

  if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() <= Date.now()) {
    await expire(account, 'TOKEN_EXPIRED');
    return;
  }

  if (!account.lastVerifiedAt || account.lastVerifiedAt.getTime() <= Date.now() - DAY_MS) {
    const proceed = await attempt(
      account,
      'verify',
      () => {
        const appScopedId = accountMeta(account).appScopedId;
        return adapter.verifyConnection(accessToken, {
          platformUserId: account.platformUserId,
          ...(typeof appScopedId === 'string' ? {appScopedId} : {}),
        });
      },
      () => updateCurrent(account, {lastVerifiedAt: new Date()}),
    );
    if (!proceed) return;
  }

  if (adapter.subscribeWebhooks && (!account.webhookSubscribed || account.webhookSubscriptionRevision < INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION)) {
    const subscribe = adapter.subscribeWebhooks.bind(adapter);
    await attempt(
      account,
      'subscribe',
      () => subscribe(account.platformUserId, accessToken),
      () =>
        updateCurrent(account, {
          webhookSubscribed: true,
          webhookSubscriptionRevision: INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION,
        }),
    );
  }
}

async function maintainFacebookPages() {
  const config = facebookConfig();
  if (!config) return;
  const due: Prisma.SocialAccountWhereInput = {platform: 'FACEBOOK', status: 'CONNECTED', accessToken: {not: null},
    OR: [{lastVerifiedAt: null}, {lastVerifiedAt: {lte: new Date(Date.now() - DAY_MS)}}]};
  let after: string | undefined;
  for (;;) {
    const batch = await prisma.socialAccount.findMany({where: {...due, ...(after ? {id: {gt: after}} : {})}, orderBy: {id: 'asc'}, take: BATCH_SIZE});
    for (const account of batch) {
      after = account.id;
      const lock = `social-account-maintenance:lock:${account.id}`;
      const owner = randomUUID();
      if ((await redis.set(lock, owner, 'PX', LOCK_MS, 'NX')) !== 'OK') continue;
      try {
        const accessToken = decryptSocialToken(account.accessToken!, config.tokenEncryptionKey);
        const url = new URL(`https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(account.platformUserId)}`);
        url.searchParams.set('fields', 'id');
        const response = await fetch(url, {headers: {Authorization: `Bearer ${accessToken}`}, signal: AbortSignal.timeout(10_000)});
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          if (!isTransientGraphFailure(response.status, body)) await expire(account, 'TOKEN_REJECTED');
        } else if (body && typeof body === 'object' && 'id' in body && body.id === account.platformUserId) {
          await updateCurrent(account, {lastVerifiedAt: new Date()});
        }
      } catch {
        // A network or decryption failure cannot prove that Meta rejected the token.
      } finally {
        await redis.eval(RELEASE_LOCK, 1, lock, owner);
      }
    }
    if (batch.length < BATCH_SIZE) return;
  }
}

function dueThreads(now: number): Prisma.SocialAccountWhereInput {
  const dayAgo = new Date(now - DAY_MS);
  return {
    platform: 'THREADS',
    status: 'CONNECTED',
    OR: [
      {tokenExpiresAt: {lte: new Date(now)}},
      {
        accessToken: {not: null},
        OR: [
          {tokenExpiresAt: {lte: new Date(now + DAY_MS)}, connectedAt: {lte: dayAgo}},
          {lastVerifiedAt: {lte: dayAgo}},
          {lastVerifiedAt: null},
        ],
      },
    ],
  };
}

/** Refresh and verify Threads long-lived tokens. A dead token marks the channel for reconnection. */
async function maintainThreads() {
  const config = threadsConfig();
  if (!config) return;
  const adapter = new ThreadsAdapter(config);
  let after: string | undefined;
  for (;;) {
    const batch = await prisma.socialAccount.findMany({
      where: {...dueThreads(Date.now()), ...(after ? {id: {gt: after}} : {})},
      select: {id: true}, orderBy: {id: 'asc'}, take: BATCH_SIZE,
    });
    for (const {id} of batch) {
      after = id;
      const lock = `social-account-maintenance:lock:${id}`;
      const owner = randomUUID();
      if ((await redis.set(lock, owner, 'PX', LOCK_MS, 'NX')) !== 'OK') continue;
      try {
        const account = await prisma.socialAccount.findFirst({where: {...dueThreads(Date.now()), id}});
        if (account) await maintainAccount(account, adapter, config.tokenEncryptionKey);
      } finally {
        await redis.eval(RELEASE_LOCK, 1, lock, owner);
      }
    }
    if (batch.length < BATCH_SIZE) return;
  }
}

// TikTok access tokens last a day and are renewed with a refresh token that outlives them.
const TIKTOK_REFRESH_AHEAD_MS = 60 * 60_000;

// Pinterest access tokens last 30 days and are renewed with a refresh token; a day's notice leaves several sweeps.
const PINTEREST_REFRESH_AHEAD_MS = 24 * 60 * 60_000;

// Google access tokens last an hour, so they are renewed shortly ahead of their end.
const YOUTUBE_REFRESH_AHEAD_MS = 20 * 60_000;

/** A network whose access tokens are renewed with a long-lived refresh token. */
interface RefreshableAdapter {
  refreshToken(refreshToken: string): Promise<{accessToken: string; refreshToken: string; tokenExpiresAt: Date}>;
  verifyConnection(accessToken: string): Promise<unknown>;
}

function dueRefreshable(platform: 'TIKTOK' | 'YOUTUBE' | 'PINTEREST', aheadMs: number, now: number): Prisma.SocialAccountWhereInput {
  return {
    platform,
    status: 'CONNECTED',
    OR: [
      {tokenExpiresAt: {lte: new Date(now + aheadMs)}},
      {accessToken: {not: null}, OR: [{lastVerifiedAt: {lte: new Date(now - DAY_MS)}}, {lastVerifiedAt: null}]},
    ],
  };
}

/**
 * Refresh and verify one TikTok, YouTube or Pinterest account. An expired access token is renewed with the refresh token; a dead refresh
 * token, or a token the network rejects even after a renewal, marks the channel for reconnection.
 */
async function maintainRefreshableAccount(account: SocialAccount, adapter: RefreshableAdapter, encryptionKey: string, aheadMs: number) {
  if (!account.accessToken) return;
  const now = Date.now();
  const expiresAt = account.tokenExpiresAt?.getTime() ?? Infinity;
  let accessToken: string;
  let refreshToken: string | null;
  try {
    accessToken = decryptSocialToken(account.accessToken, encryptionKey);
    refreshToken = account.refreshToken ? decryptSocialToken(account.refreshToken, encryptionKey) : null;
  } catch {
    signale.warn('[SOCIAL ACCOUNT MAINTENANCE]', account.id, 'TOKEN_DECRYPTION_FAILED');
    return;
  }
  if (!refreshToken) {
    if (expiresAt <= now) await expire(account, 'TOKEN_EXPIRED');
    return;
  }

  let renewed = false;
  const refresh = () => attempt(
    account,
    'refresh',
    () => adapter.refreshToken(refreshToken!),
    async replacement => {
      const data = {
        accessToken: encryptSocialToken(replacement.accessToken, encryptionKey),
        refreshToken: encryptSocialToken(replacement.refreshToken, encryptionKey),
        tokenExpiresAt: replacement.tokenExpiresAt,
        meta: {...accountMeta(account), tokenRefreshedAt: new Date().toISOString()},
      };
      if (!(await updateCurrent(account, data))) return false;
      account = {...account, ...data};
      accessToken = replacement.accessToken;
      refreshToken = replacement.refreshToken;
      renewed = true;
      return true;
    },
  );

  if (expiresAt <= now + aheadMs && !(await refresh())) return;
  if (account.lastVerifiedAt && account.lastVerifiedAt.getTime() > now - DAY_MS) return;

  const saveVerified = () => updateCurrent(account, {lastVerifiedAt: new Date()});
  const verify = () => attempt(account, 'verify', () => adapter.verifyConnection(accessToken), saveVerified);
  await attempt(
    account,
    'verify',
    async () => {
      try {
        await adapter.verifyConnection(accessToken);
        return 'ok' as const;
      } catch (error) {
        // A rejection only proves the grant is gone once a renewal has failed too.
        if (!renewed && error instanceof InstagramAdapterError && error.code === 'TOKEN_REJECTED') return 'rejected' as const;
        throw error;
      }
    },
    async outcome => {
      if (outcome === 'ok') return saveVerified();
      if (!(await refresh()) || !renewed) return false;
      return verify();
    },
  );
}

/** Refresh and verify TikTok tokens. A dead token marks the channel for reconnection. */
async function maintainTikTok() {
  const config = tiktokConfig();
  if (config) await maintainRefreshable('TIKTOK', new TikTokAdapter(config), config.tokenEncryptionKey, TIKTOK_REFRESH_AHEAD_MS);
}

/** Refresh and verify YouTube tokens. A dead grant marks the channel for reconnection. */
async function maintainYouTube() {
  const config = youtubeConfig();
  if (config) await maintainRefreshable('YOUTUBE', new YouTubeAdapter(config), config.tokenEncryptionKey, YOUTUBE_REFRESH_AHEAD_MS);
}

/** Refresh and verify Pinterest tokens. A dead grant marks the channel for reconnection. */
async function maintainPinterest() {
  const config = pinterestConfig();
  if (config) await maintainRefreshable('PINTEREST', new PinterestAdapter(config), config.tokenEncryptionKey, PINTEREST_REFRESH_AHEAD_MS);
}

async function maintainRefreshable(platform: 'TIKTOK' | 'YOUTUBE' | 'PINTEREST', adapter: RefreshableAdapter, encryptionKey: string, aheadMs: number) {
  let after: string | undefined;
  for (;;) {
    const batch = await prisma.socialAccount.findMany({
      where: {...dueRefreshable(platform, aheadMs, Date.now()), ...(after ? {id: {gt: after}} : {})},
      select: {id: true}, orderBy: {id: 'asc'}, take: BATCH_SIZE,
    });
    for (const {id} of batch) {
      after = id;
      const lock = `social-account-maintenance:lock:${id}`;
      const owner = randomUUID();
      if ((await redis.set(lock, owner, 'PX', LOCK_MS, 'NX')) !== 'OK') continue;
      try {
        const account = await prisma.socialAccount.findFirst({where: {...dueRefreshable(platform, aheadMs, Date.now()), id}});
        if (account) await maintainRefreshableAccount(account, adapter, encryptionKey, aheadMs);
      } finally {
        await redis.eval(RELEASE_LOCK, 1, lock, owner);
      }
    }
    if (batch.length < BATCH_SIZE) return;
  }
}

/**
 * Verify Telegram channels. They hold no token of their own: the one bot token is shared by every channel, so there is
 * nothing to renew, and a rejection of that token (401) says nothing about a single chat. Only a confirmed dead chat
 * (the bot can no longer read it) marks the channel for reconnection, and it does so on the first answer.
 */
async function maintainTelegram() {
  if (!telegramConfig()) return;
  const due = (): Prisma.SocialAccountWhereInput => ({platform: 'TELEGRAM', status: 'CONNECTED',
    OR: [{lastVerifiedAt: null}, {lastVerifiedAt: {lte: new Date(Date.now() - DAY_MS)}}]});
  let after: string | undefined;
  for (;;) {
    const batch = await prisma.socialAccount.findMany({where: {...due(), ...(after ? {id: {gt: after}} : {})}, orderBy: {id: 'asc'}, take: BATCH_SIZE});
    for (const account of batch) {
      after = account.id;
      const lock = `social-account-maintenance:lock:${account.id}`;
      const owner = randomUUID();
      if ((await redis.set(lock, owner, 'PX', LOCK_MS, 'NX')) !== 'OK') continue;
      try {
        const meta = accountMeta(account);
        const chatId = typeof meta.chatId === 'string' ? meta.chatId : account.platformUserId;
        await attempt(account, 'verify', () => TelegramApi.verifyChat(chatId), () => updateCurrent(account, {lastVerifiedAt: new Date()}));
      } finally {
        await redis.eval(RELEASE_LOCK, 1, lock, owner);
      }
    }
    if (batch.length < BATCH_SIZE) return;
  }
}

/** Sweep due Instagram, Facebook, Threads, TikTok, YouTube, Pinterest and Telegram accounts across configured providers. */
export async function runSocialAccountMaintenance(config = loadInstagramConfig()): Promise<void> {
  await maintainFacebookPages();
  await maintainThreads();
  await maintainTikTok();
  await maintainYouTube();
  await maintainPinterest();
  await maintainTelegram();
  if (!config) return;

  const methods: Array<'INSTAGRAM' | 'UNIFIED'> = [];
  if (config.appId) methods.push('INSTAGRAM');
  if (config.facebook) methods.push('UNIFIED');
  const due = dueAccounts(Date.now(), methods);
  let after: string | undefined;
  for (;;) {
    const batch = await prisma.socialAccount.findMany({
      where: {...due, ...(after ? {id: {gt: after}} : {})},
      select: {id: true},
      orderBy: {id: 'asc'},
      take: BATCH_SIZE,
    });

    for (const {id} of batch) {
      after = id;
      const lock = `social-account-maintenance:lock:${id}`;
      const owner = randomUUID();
      if ((await redis.set(lock, owner, 'PX', LOCK_MS, 'NX')) !== 'OK') continue;

      try {
        // A prior sweep may have already refreshed, verified or subscribed this account.
        const account = await prisma.socialAccount.findFirst({where: {...dueAccounts(Date.now(), methods), id}});
        const adapter = account && instagramAdapterForAccount(config, account);
        if (account && adapter) await maintainAccount(account, adapter, config.tokenEncryptionKey);
      } finally {
        await redis.eval(RELEASE_LOCK, 1, lock, owner);
      }
    }

    if (batch.length < BATCH_SIZE) return;
  }
}
