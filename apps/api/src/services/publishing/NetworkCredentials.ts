/**
 * The credential rules of the six stage 5 networks, wired to their adapters and configuration (task A2). A network block takes its entry
 * as the factory's `config`/`resolveCredentials`/`verifyCredentials`. `options.fetch` lets a test script the provider.
 */
import type {SocialAccount} from '@plunk/db';

import {facebookConfig} from '../social/FacebookConnection.js';
import {PINTEREST_API_URL, PinterestAdapter} from '../social/PinterestAdapter.js';
import {pinterestConfig} from '../social/PinterestConnection.js';
import {telegramConfig} from '../social/TelegramConnection.js';
import {THREADS_GRAPH_URL, ThreadsAdapter} from '../social/ThreadsAdapter.js';
import {threadsConfig} from '../social/ThreadsConnection.js';
import {TIKTOK_API_URL, TikTokAdapter} from '../social/TikTokAdapter.js';
import {tiktokConfig} from '../social/TikTokConnection.js';
import {YOUTUBE_API_URL, YouTubeAdapter} from '../social/YouTubeAdapter.js';
import {youtubeConfig} from '../social/YouTubeConnection.js';
import type {PublishCredentials} from './NetworkPublisher.js';
import {
  type CredentialOptions,
  resolveFacebookCredentials,
  resolveRefreshableCredentials,
  resolveTelegramCredentials,
  resolveThreadsCredentials,
  verifyFacebookCredentials,
  verifyRefreshableCredentials,
  verifyTelegramCredentials,
  verifyThreadsCredentials,
} from './PublishCredentials.js';

/** What a factory takes from here: how the install configures the network and how its credential is resolved and verified. */
export interface CredentialRules<Config> {
  config(): Config | null;
  resolve(account: SocialAccount, config: Config, options?: CredentialOptions): Promise<PublishCredentials>;
  verify(account: SocialAccount, config: Config, options?: CredentialOptions): Promise<void>;
}

const adapterOptions = (options: CredentialOptions) => (options.fetch ? {fetch: options.fetch} : {});

export const FACEBOOK_CREDENTIALS: CredentialRules<NonNullable<ReturnType<typeof facebookConfig>>> = {
  config: facebookConfig,
  resolve: async (account, config, options = {}) => resolveFacebookCredentials(account, config, options),
  verify: (account, config, options = {}) => verifyFacebookCredentials(account, config, options),
};

export const THREADS_CREDENTIALS: CredentialRules<NonNullable<ReturnType<typeof threadsConfig>>> = {
  config: threadsConfig,
  resolve: (account, config, options = {}) => resolveThreadsCredentials(account, config, new ThreadsAdapter(config, adapterOptions(options)), THREADS_GRAPH_URL, options),
  verify: (account, config, options = {}) => verifyThreadsCredentials(account, config, new ThreadsAdapter(config, adapterOptions(options))),
};

export const TIKTOK_CREDENTIALS: CredentialRules<NonNullable<ReturnType<typeof tiktokConfig>>> = {
  config: tiktokConfig,
  resolve: (account, config, options = {}) => resolveRefreshableCredentials(account, config, new TikTokAdapter(config, adapterOptions(options)), 'TikTok', TIKTOK_API_URL, options),
  verify: (account, config, options = {}) => verifyRefreshableCredentials(account, config, new TikTokAdapter(config, adapterOptions(options)), 'TikTok', options),
};

export const YOUTUBE_CREDENTIALS: CredentialRules<NonNullable<ReturnType<typeof youtubeConfig>>> = {
  config: youtubeConfig,
  resolve: (account, config, options = {}) => resolveRefreshableCredentials(account, config, new YouTubeAdapter(config, adapterOptions(options)), 'YouTube', YOUTUBE_API_URL, options),
  verify: (account, config, options = {}) => verifyRefreshableCredentials(account, config, new YouTubeAdapter(config, adapterOptions(options)), 'YouTube', options),
};

export const PINTEREST_CREDENTIALS: CredentialRules<NonNullable<ReturnType<typeof pinterestConfig>>> = {
  config: pinterestConfig,
  resolve: (account, config, options = {}) => resolveRefreshableCredentials(account, config, new PinterestAdapter(config, adapterOptions(options)), 'Pinterest', PINTEREST_API_URL, options),
  verify: (account, config, options = {}) => verifyRefreshableCredentials(account, config, new PinterestAdapter(config, adapterOptions(options)), 'Pinterest', options),
};

export const TELEGRAM_CREDENTIALS: CredentialRules<NonNullable<ReturnType<typeof telegramConfig>>> = {
  config: telegramConfig,
  resolve: async () => resolveTelegramCredentials(),
  verify: (account, _config, options = {}) => verifyTelegramCredentials(account, options),
};
