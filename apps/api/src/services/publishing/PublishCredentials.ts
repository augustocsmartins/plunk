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
import {decryptSocialToken, encryptSocialToken} from '../social/socialTokenCrypto.js';
import {PlatformUnavailableError, TokenExpiredError} from './PublishErrors.js';

const DAY_MS = 24 * 60 * 60_000;

export interface PublishCredentials {
  accessToken: string;
  baseUrl: string;
}

type PublishAccount = Pick<SocialAccount, 'id' | 'metaLogin' | 'meta' | 'accessToken' | 'tokenExpiresAt' | 'platformUserId'>;

export function graphBaseUrl(config: InstagramConfig, account: Pick<SocialAccount, 'metaLogin'>): string {
  return account.metaLogin === 'UNIFIED'
    ? `${FACEBOOK_GRAPH_URL}/${config.facebook?.graphApiVersion ?? config.graphApiVersion}`
    : `${INSTAGRAM_GRAPH_URL}/${config.graphApiVersion}`;
}

/** The adapter's failures as the job understands them: a refused credential or an outage. */
function asPublishFailure(error: unknown): unknown {
  if (!(error instanceof InstagramAdapterError)) return error;
  if (error.code === 'TOKEN_REJECTED') return new TokenExpiredError('Instagram access token is invalid or expired', error.metaCode === undefined ? null : String(error.metaCode));
  if (['UPSTREAM_UNAVAILABLE', 'NETWORK_ERROR', 'TIMEOUT', 'RATE_LIMITED', 'DELIVERY_UNCONFIRMED'].includes(error.code)) {
    return new PlatformUnavailableError(`Instagram API returned ${error.httpStatus ?? 'an error'} during verification`, {httpStatus: error.httpStatus ?? null});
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
  return count === 1;
}
