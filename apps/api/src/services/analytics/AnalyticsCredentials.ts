/**
 * The token and API base a result read uses, per network: the same resolvers the publishers use (`NetworkCredentials`), so a
 * rotating refresh token is renewed once and the Page/user token is the one that publishes. A token that cannot be used is an
 * `authentication` failure; an outage is `transient` (TryPost `AnalyticsAccessToken`).
 */
import type {SocialAccount} from '@plunk/db';

import {loadInstagramConfig} from '../../app/instagramConfig.js';
import {redis} from '../../database/redis.js';
import {GraphClient, type GraphClientOptions} from '../publishing/GraphClient.js';
import {FACEBOOK_CREDENTIALS, PINTEREST_CREDENTIALS, THREADS_CREDENTIALS, TIKTOK_CREDENTIALS, YOUTUBE_CREDENTIALS} from '../publishing/NetworkCredentials.js';
import type {PublishCredentials} from '../publishing/NetworkPublisher.js';
import {resolvePublishCredentials} from '../publishing/PublishCredentials.js';
import {PlatformUnavailableError, TokenExpiredError} from '../publishing/PublishErrors.js';
import {AnalyticsCollectionError} from './AnalyticsErrors.js';
import type {CollectorContext} from './collectors/types.js';

export interface ContextOptions {
  fetch?: typeof globalThis.fetch;
  now?: Date;
  client?: GraphClientOptions;
}

async function credentialsFor(account: SocialAccount, options: ContextOptions): Promise<PublishCredentials> {
  const rules = {...(options.fetch ? {fetch: options.fetch} : {}), ...(options.now ? {now: options.now} : {})};
  const configured = <C>(config: C | null): C => {
    if (config === null) throw new AnalyticsCollectionError('unsupported', `${account.platform} is not configured on this install`);
    return config;
  };
  switch (account.platform) {
    case 'INSTAGRAM':
      return resolvePublishCredentials(account, configured(loadInstagramConfig()), rules);
    case 'FACEBOOK':
      return FACEBOOK_CREDENTIALS.resolve(account, configured(FACEBOOK_CREDENTIALS.config()), rules);
    case 'THREADS':
      return THREADS_CREDENTIALS.resolve(account, configured(THREADS_CREDENTIALS.config()), rules);
    case 'TIKTOK':
      return TIKTOK_CREDENTIALS.resolve(account, configured(TIKTOK_CREDENTIALS.config()), rules);
    case 'YOUTUBE':
      return YOUTUBE_CREDENTIALS.resolve(account, configured(YOUTUBE_CREDENTIALS.config()), rules);
    case 'PINTEREST':
      return PINTEREST_CREDENTIALS.resolve(account, configured(PINTEREST_CREDENTIALS.config()), rules);
    default:
      throw AnalyticsCollectionError.unsupported(account.platform);
  }
}

/** Redis-backed cache for the collectors (the YouTube uploads playlist, per-video counts). */
const redisCache: NonNullable<CollectorContext['cache']> = {
  get: async key => redis.get(key).catch(() => null),
  set: async (key, value, ttl) => void (await redis.set(key, value, 'EX', ttl).catch(() => undefined)),
};

export async function resolveCollectorContext(account: SocialAccount, options: ContextOptions = {}): Promise<CollectorContext> {
  let credentials: PublishCredentials;
  try {
    credentials = await credentialsFor(account, options);
  } catch (error) {
    if (error instanceof TokenExpiredError) throw new AnalyticsCollectionError('authentication', error.message);
    if (error instanceof PlatformUnavailableError) throw new AnalyticsCollectionError('transient', error.message);
    throw error;
  }
  return {client: new GraphClient(credentials.accessToken, options.client ?? (options.fetch ? {fetch: options.fetch} : {})), baseUrl: credentials.baseUrl, now: options.now ?? new Date(), cache: redisCache};
}

export type ContextResolver = (account: SocialAccount) => Promise<CollectorContext>;
