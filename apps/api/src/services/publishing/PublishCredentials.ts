/**
 * The token and Graph endpoint a publish uses, for both Instagram connections (`metaLogin`): Instagram Login publishes
 * through `graph.instagram.com` with the Instagram user token, Facebook Login through `graph.facebook.com` with the Page
 * token. The existing adapter picks the credential and refreshes or verifies it (TryPost `needsProactiveTokenRefresh`,
 * `ConnectionVerifier`).
 */
import type {SocialAccount} from '@plunk/db';

import type {InstagramConfig} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {
  FACEBOOK_GRAPH_URL,
  INSTAGRAM_GRAPH_URL,
  InstagramAdapterError,
  type InstagramAdapterOptions,
  instagramAdapterForAccount,
} from '../social/InstagramAdapter.js';
import {notifyAccountDisconnected} from '../notifications/Notifications.js';
import {isTransientGraphFailure} from '../social/MetaGraphError.js';
import {TelegramApi} from '../social/TelegramApi.js';
import {decryptSocialToken, encryptSocialToken} from '../social/socialTokenCrypto.js';
import {PlatformUnavailableError, TokenExpiredError} from './PublishErrors.js';

const DAY_MS = 24 * 60 * 60_000;

export type {PublishCredentials} from './NetworkPublisher.js';
import type {PublishCredentials} from './NetworkPublisher.js';

export type PublishAccount = Pick<SocialAccount, 'id' | 'metaLogin' | 'meta' | 'accessToken' | 'tokenExpiresAt' | 'platformUserId'>;

export function graphBaseUrl(config: InstagramConfig, account: Pick<SocialAccount, 'metaLogin'>): string {
  return account.metaLogin === 'UNIFIED'
    ? `${FACEBOOK_GRAPH_URL}/${config.facebook?.graphApiVersion ?? config.graphApiVersion}`
    : `${INSTAGRAM_GRAPH_URL}/${config.graphApiVersion}`;
}

/** The adapter's failures as the job understands them: a refused credential or an outage. */
function asPublishFailure(error: unknown, label = 'Instagram'): unknown {
  if (!(error instanceof InstagramAdapterError)) return error;
  if (error.code === 'TOKEN_REJECTED') return new TokenExpiredError(`${label} access token is invalid or expired`, error.metaCode === undefined ? null : String(error.metaCode));
  if (['UPSTREAM_UNAVAILABLE', 'NETWORK_ERROR', 'TIMEOUT', 'RATE_LIMITED', 'DELIVERY_UNCONFIRMED'].includes(error.code)) {
    return new PlatformUnavailableError(`${label} API returned ${error.httpStatus ?? 'an error'} during verification`, {httpStatus: error.httpStatus ?? null});
  }
  return error;
}

/**
 * Decrypts the token, refreshing an Instagram Login token that expires within a day first. A Page token (Facebook Login)
 * has no refresh. An expired token is a {@link TokenExpiredError}.
 */
export async function resolvePublishCredentials(
  account: PublishAccount,
  config: InstagramConfig,
  options: InstagramAdapterOptions & {now?: Date} = {},
): Promise<PublishCredentials> {
  if (!account.accessToken) throw new TokenExpiredError('Instagram access token is missing');
  const now = options.now ?? new Date();
  let accessToken = decryptSocialToken(account.accessToken, config.tokenEncryptionKey);
  const expiresAt = account.tokenExpiresAt?.getTime() ?? Infinity;

  if (expiresAt <= now.getTime() + DAY_MS && account.metaLogin === 'INSTAGRAM') {
    const adapter = instagramAdapterForAccount(config, account, options);
    if (!adapter) throw new PlatformUnavailableError('Instagram is not configured');
    try {
      const renewed = await adapter.refreshToken(accessToken);
      const meta = account.meta && typeof account.meta === 'object' && !Array.isArray(account.meta) ? account.meta : {};
      await prisma.socialAccount.updateMany({
        where: {id: account.id, accessToken: account.accessToken},
        data: {accessToken: encryptSocialToken(renewed.accessToken, config.tokenEncryptionKey), tokenExpiresAt: renewed.tokenExpiresAt, meta: {...meta, tokenRefreshedAt: now.toISOString()}},
      });
      accessToken = renewed.accessToken;
    } catch (error) {
      // A token Instagram will not renew yet (issued less than a day ago) still works until it expires.
      const unrenewable = error instanceof InstagramAdapterError && (error.code === 'INVALID_RESPONSE' || error.code === 'REQUEST_REJECTED');
      if (!unrenewable || expiresAt <= now.getTime()) throw asPublishFailure(error);
    }
  } else if (expiresAt <= now.getTime()) {
    throw new TokenExpiredError('Instagram access token is expired');
  }
  return {accessToken, baseUrl: graphBaseUrl(config, account)};
}

/** `ConnectionVerifier::verify`: asks Instagram whether the credential still works. */
export async function verifyPublishCredentials(account: PublishAccount, config: InstagramConfig, options: InstagramAdapterOptions = {}): Promise<void> {
  const adapter = instagramAdapterForAccount(config, account, options);
  if (!adapter) throw new PlatformUnavailableError('Instagram is not configured');
  try {
    if (!account.accessToken) throw new TokenExpiredError('Instagram access token is missing');
    await adapter.verifyConnection(decryptSocialToken(account.accessToken, config.tokenEncryptionKey), {platformUserId: account.platformUserId});
    await prisma.socialAccount.updateMany({where: {id: account.id}, data: {lastVerifiedAt: new Date()}});
  } catch (error) {
    throw asPublishFailure(error);
  }
}

/**
 * `SocialAccount::markAsTokenExpired`: the channel asks to be reconnected. Only a connected channel changes (the update is
 * conditional, so two processes finding the same break do not both announce it); the result says whether this call did it.
 */
export async function markAccountTokenExpired(accountId: string, message: string): Promise<boolean> {
  const {count} = await prisma.socialAccount.updateMany({where: {id: accountId, status: 'CONNECTED'}, data: {status: 'TOKEN_EXPIRED', errorMessage: message.slice(0, 500), webhookSubscribed: false, disconnectedAt: new Date()}});
  if (count === 1) await notifyAccountDisconnected(accountId);
  return count === 1;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The other networks (stage 5, task A2): one resolver per network, the same three questions as Instagram's: which token, which base
// URL, and how to ask the network whether the credential still works.
// ---------------------------------------------------------------------------------------------------------------------------------

/** The part of an install's configuration every network resolver needs. */
export interface NetworkCredentialConfig {
  tokenEncryptionKey: string;
}

export interface CredentialOptions {
  fetch?: typeof globalThis.fetch;
  now?: Date;
}

interface RefreshedTokens {
  accessToken: string;
  refreshToken: string;
  tokenExpiresAt: Date;
}

/** TikTok, YouTube and Pinterest: an access token renewed with a rotating refresh token. */
export interface RefreshableAdapter {
  refreshToken(refreshToken: string): Promise<RefreshedTokens>;
  verifyConnection(accessToken: string): Promise<unknown>;
}

const accountMeta = (meta: unknown): Record<string, unknown> => (meta !== null && typeof meta === 'object' && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {});

function decryptAccessToken(account: PublishAccount, key: string, label: string): string {
  if (!account.accessToken) throw new TokenExpiredError(`${label} access token is missing`);
  return decryptSocialToken(account.accessToken, key);
}

/**
 * A rotating-refresh network (TikTok, YouTube, Pinterest): the token is renewed only once it has expired, so a still valid single-use
 * refresh token is never rotated early (TryPost `needsProactiveTokenRefresh`). Without a refresh token an expired access token is the end.
 */
export async function resolveRefreshableCredentials(
  account: PublishAccount & Pick<SocialAccount, 'refreshToken'>,
  config: NetworkCredentialConfig,
  adapter: RefreshableAdapter,
  label: string,
  baseUrl: string,
  options: CredentialOptions = {},
): Promise<PublishCredentials> {
  const now = options.now ?? new Date();
  let accessToken = decryptAccessToken(account, config.tokenEncryptionKey, label);
  if ((account.tokenExpiresAt?.getTime() ?? Infinity) > now.getTime()) return {accessToken, baseUrl};

  if (!account.refreshToken) throw new TokenExpiredError(`${label} access token is expired`);
  try {
    const renewed = await adapter.refreshToken(decryptSocialToken(account.refreshToken, config.tokenEncryptionKey));
    await prisma.socialAccount.updateMany({
      where: {id: account.id, accessToken: account.accessToken},
      data: {
        accessToken: encryptSocialToken(renewed.accessToken, config.tokenEncryptionKey),
        refreshToken: encryptSocialToken(renewed.refreshToken, config.tokenEncryptionKey),
        tokenExpiresAt: renewed.tokenExpiresAt,
        meta: {...accountMeta(account.meta), tokenRefreshedAt: now.toISOString()},
      },
    });
    accessToken = renewed.accessToken;
  } catch (error) {
    throw asPublishFailure(error, label);
  }
  return {accessToken, baseUrl};
}

/** `ConnectionVerifier` for a rotating-refresh network: a rejection only proves the grant is gone once a renewal has failed too. */
export async function verifyRefreshableCredentials(
  account: PublishAccount & Pick<SocialAccount, 'refreshToken'>,
  config: NetworkCredentialConfig,
  adapter: RefreshableAdapter,
  label: string,
  options: CredentialOptions = {},
): Promise<void> {
  try {
    let accessToken = decryptAccessToken(account, config.tokenEncryptionKey, label);
    try {
      await adapter.verifyConnection(accessToken);
    } catch (error) {
      if (!(error instanceof InstagramAdapterError) || error.code !== 'TOKEN_REJECTED' || !account.refreshToken) throw error;
      const renewed = await adapter.refreshToken(decryptSocialToken(account.refreshToken, config.tokenEncryptionKey));
      await prisma.socialAccount.updateMany({
        where: {id: account.id, accessToken: account.accessToken},
        data: {
          accessToken: encryptSocialToken(renewed.accessToken, config.tokenEncryptionKey),
          refreshToken: encryptSocialToken(renewed.refreshToken, config.tokenEncryptionKey),
          tokenExpiresAt: renewed.tokenExpiresAt,
          meta: {...accountMeta(account.meta), tokenRefreshedAt: (options.now ?? new Date()).toISOString()},
        },
      });
      accessToken = renewed.accessToken;
      await adapter.verifyConnection(accessToken);
    }
    await prisma.socialAccount.updateMany({where: {id: account.id}, data: {lastVerifiedAt: new Date()}});
  } catch (error) {
    throw asPublishFailure(error, label);
  }
}

/** Threads' long-lived token is extended while it is still valid (it cannot be once expired): within 15 minutes of expiring (TryPost `isTokenExpiringSoon`). */
export const THREADS_REFRESH_AHEAD_MS = 15 * 60_000;

export interface ThreadsCredentialAdapter {
  refreshToken(accessToken: string): Promise<{accessToken: string; tokenExpiresAt: Date}>;
  verifyConnection(accessToken: string, expected?: {platformUserId: string}): Promise<unknown>;
}

export async function resolveThreadsCredentials(
  account: PublishAccount,
  config: NetworkCredentialConfig,
  adapter: ThreadsCredentialAdapter,
  baseUrl: string,
  options: CredentialOptions = {},
): Promise<PublishCredentials> {
  const now = options.now ?? new Date();
  let accessToken = decryptAccessToken(account, config.tokenEncryptionKey, 'Threads');
  const expiresAt = account.tokenExpiresAt?.getTime() ?? Infinity;
  if (expiresAt <= now.getTime()) throw new TokenExpiredError('Threads access token is expired');
  if (expiresAt <= now.getTime() + THREADS_REFRESH_AHEAD_MS) {
    try {
      const renewed = await adapter.refreshToken(accessToken);
      await prisma.socialAccount.updateMany({
        where: {id: account.id, accessToken: account.accessToken},
        data: {accessToken: encryptSocialToken(renewed.accessToken, config.tokenEncryptionKey), tokenExpiresAt: renewed.tokenExpiresAt, meta: {...accountMeta(account.meta), tokenRefreshedAt: now.toISOString()}},
      });
      accessToken = renewed.accessToken;
    } catch (error) {
      // A token Threads will not renew yet (issued less than a day ago) still works until it expires.
      const unrenewable = error instanceof InstagramAdapterError && (error.code === 'INVALID_RESPONSE' || error.code === 'REQUEST_REJECTED');
      if (!unrenewable) throw asPublishFailure(error, 'Threads');
    }
  }
  return {accessToken, baseUrl};
}

export async function verifyThreadsCredentials(account: PublishAccount, config: NetworkCredentialConfig, adapter: ThreadsCredentialAdapter): Promise<void> {
  try {
    await adapter.verifyConnection(decryptAccessToken(account, config.tokenEncryptionKey, 'Threads'), {platformUserId: account.platformUserId});
    await prisma.socialAccount.updateMany({where: {id: account.id}, data: {lastVerifiedAt: new Date()}});
  } catch (error) {
    throw asPublishFailure(error, 'Threads');
  }
}

/** Facebook publishes with the Page token, which has no refresh: a token past its expiry is the end. */
export function resolveFacebookCredentials(account: PublishAccount, config: NetworkCredentialConfig & {graphApiVersion: string}, options: CredentialOptions = {}): PublishCredentials {
  const accessToken = decryptAccessToken(account, config.tokenEncryptionKey, 'Facebook');
  if ((account.tokenExpiresAt?.getTime() ?? Infinity) <= (options.now ?? new Date()).getTime()) throw new TokenExpiredError('Facebook access token is expired');
  return {accessToken, baseUrl: `${FACEBOOK_GRAPH_URL}/${config.graphApiVersion}`};
}

/** The Page answers for itself with its own token; Meta's refusal of the token is the only thing that expires the channel. */
export async function verifyFacebookCredentials(account: PublishAccount, config: NetworkCredentialConfig & {graphApiVersion: string}, options: CredentialOptions = {}): Promise<void> {
  const accessToken = decryptAccessToken(account, config.tokenEncryptionKey, 'Facebook');
  let response: Response;
  try {
    const url = new URL(`${FACEBOOK_GRAPH_URL}/${config.graphApiVersion}/${encodeURIComponent(account.platformUserId)}`);
    url.searchParams.set('fields', 'id');
    response = await (options.fetch ?? fetch)(url, {headers: {Authorization: `Bearer ${accessToken}`}, signal: AbortSignal.timeout(10_000)});
  } catch {
    throw new PlatformUnavailableError('Facebook API did not answer during verification');
  }
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) {
    await prisma.socialAccount.updateMany({where: {id: account.id}, data: {lastVerifiedAt: new Date()}});
    return;
  }
  if (isTransientGraphFailure(response.status, body)) throw new PlatformUnavailableError(`Facebook API returned ${response.status} during verification`, {httpStatus: response.status});
  throw new TokenExpiredError('Facebook access token is invalid or expired');
}

/** Telegram has one bot for every channel: its token is the credential, and the chat is the channel's own id. */
export function resolveTelegramCredentials(): PublishCredentials {
  const accessToken = TelegramApi.token();
  if (!accessToken) throw new PlatformUnavailableError('Telegram is not configured');
  return {accessToken, baseUrl: TelegramApi.endpoint('').replace(/\/+$/, '')};
}

/** The bot still reaches the chat: a gone chat or a removed bot expires the channel, a rejected bot token is the operator's problem. */
export async function verifyTelegramCredentials(account: Pick<SocialAccount, 'platformUserId'>, options: CredentialOptions = {}): Promise<void> {
  try {
    await TelegramApi.verifyChat(account.platformUserId, options.fetch);
  } catch (error) {
    throw asPublishFailure(error, 'Telegram');
  }
}
