/**
 * What TikTok says about a creator before a post goes out (TryPost `TikTokCreatorInfo`): the visibility choices the creator has, which
 * interactions the creator turned off in TikTok, and the longest video the creator may post. `POST /post/publish/creator_info/query/`
 * with `{}`, kept five minutes per channel in Redis; a failure is never kept.
 *
 * `fetchOrFail` is what the route answers with: a TikTok that did not answer is an error (503 on a timeout, 429 on a limit, 502 on
 * anything else), never a creator who "cannot post". `fetch` is what the composer degrades to: an empty payload. TikTok reports its refusals
 * with HTTP 200 and `error.code` set, so the code is read whatever the status. A creator TikTok bans from posting is an answer: no options.
 */
import {isTikTokPrivacyLevel} from '@plunk/shared';
import type {TikTokCreatorInfo} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {redis} from '../../database/redis.js';
import {ErrorCode, HttpException, NotFound} from '../../exceptions/index.js';
import {messageFor} from '../posts/PostErrors.js';
import {GraphClient, GraphConnectionError} from '../publishing/GraphClient.js';
import type {GraphResponse} from '../publishing/GraphResponse.js';
import {networkLimitReset} from '../publishing/NetworkLimitReset.js';
import {TIKTOK_CREDENTIALS} from '../publishing/NetworkCredentials.js';
import {PlatformUnavailableError, TokenExpiredError} from '../publishing/PublishErrors.js';

const CACHE_TTL_SECONDS = 300;
/** An interactive read gives up after a few seconds, while publishing keeps its patience (TryPost `interactive()`: 5 s against 120 s). */
export const CREATOR_INFO_TIMEOUT_MS = 5000;
const CANNOT_POST_CODES = ['spam_risk_user_banned_from_posting'];
const LIMIT_CODES = ['spam_risk_too_many_posts', 'reached_active_user_cap', 'rate_limit_exceeded'];
export const TIKTOK_RECONNECT_MESSAGE = 'TikTok did not allow this. Reconnect your TikTok account and try again.';

/** What a creator TikTok did not answer for looks like: no choices, nothing turned off, no limit. */
export const EMPTY_CREATOR_INFO: Readonly<TikTokCreatorInfo> = Object.freeze({
  creator_nickname: null,
  creator_username: null,
  creator_avatar_url: null,
  privacy_level_options: [],
  comment_disabled: false,
  duet_disabled: false,
  stitch_disabled: false,
  max_video_post_duration_sec: null,
});

/** TikTok did not give the info: `status` is the answer of the route (429 a limit, 502 a failure, 503 a timeout, 422 a token to reconnect). */
export class TikTokCreatorInfoError extends Error {
  constructor(readonly status: 422 | 429 | 502 | 503, message: string, readonly retryAfterSeconds: number | null = null) {
    super(message);
    this.name = 'TikTokCreatorInfoError';
  }
}

export interface CreatorInfoOptions {
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
}

const cacheKey = (accountId: string) => `tiktok:creator_info:${accountId}`;
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

async function loadAccount(workspaceId: string, accountId: string) {
  const account = await prisma.socialAccount.findFirst({where: {id: accountId, workspaceId}});
  if (!account) throw new NotFound('Social channel');
  if (account.platform !== 'TIKTOK') throw new HttpException(422, 'This channel is not a TikTok account.', ErrorCode.VALIDATION_ERROR);
  return account;
}

/** The creator info of a TikTok answer, or null for a creator who cannot post. A refusal that is not a ban throws. */
function creatorInfoFrom(response: GraphResponse, now: Date): TikTokCreatorInfo | null {
  const code = response.get('error.code');
  const refused = response.failed || (code !== undefined && code !== null && code !== 'ok');
  if (refused) {
    if (typeof code === 'string' && CANNOT_POST_CODES.includes(code)) return null;
    if (typeof code === 'string' && LIMIT_CODES.includes(code)) {
      const resetAt = networkLimitReset(response, now.getTime());
      throw new TikTokCreatorInfoError(429, messageFor('posts.form.tiktok.creator_info_limit_reached'), resetAt === null ? null : Math.ceil((resetAt.getTime() - now.getTime()) / 1000));
    }
    throw new TikTokCreatorInfoError(502, messageFor('posts.form.tiktok.creator_info_unavailable'));
  }
  const data = response.get('data');
  if (!isRecord(data) || Object.keys(data).length === 0) return null;
  const options = Array.isArray(data.privacy_level_options) ? data.privacy_level_options.filter(isTikTokPrivacyLevel) : [];
  const duration = data.max_video_post_duration_sec;
  return {
    creator_nickname: stringOrNull(data.creator_nickname),
    creator_username: stringOrNull(data.creator_username),
    creator_avatar_url: stringOrNull(data.creator_avatar_url),
    privacy_level_options: options,
    comment_disabled: data.comment_disabled === true,
    duet_disabled: data.duet_disabled === true,
    stitch_disabled: data.stitch_disabled === true,
    max_video_post_duration_sec: typeof duration === 'number' ? duration : null,
  };
}

async function fetchFresh(account: Awaited<ReturnType<typeof loadAccount>>, options: CreatorInfoOptions): Promise<TikTokCreatorInfo | null> {
  const config = TIKTOK_CREDENTIALS.config();
  if (config === null) throw new NotFound('TikTok integration');
  let credentials;
  try {
    credentials = await TIKTOK_CREDENTIALS.resolve(account, config, options.fetch === undefined ? {} : {fetch: options.fetch});
  } catch (error) {
    if (error instanceof TokenExpiredError) throw new TikTokCreatorInfoError(422, TIKTOK_RECONNECT_MESSAGE);
    if (error instanceof PlatformUnavailableError) throw new TikTokCreatorInfoError(502, messageFor('posts.form.tiktok.creator_info_unavailable'));
    throw error;
  }
  // One attempt (a limit is asked once, not retried) and a short timeout: this answers a request, it is not a publish that may wait for a limit.
  const client = new GraphClient(credentials.accessToken, {...(options.fetch === undefined ? {} : {fetch: options.fetch}), timeoutMs: CREATOR_INFO_TIMEOUT_MS});
  let response: GraphResponse;
  try {
    response = await client.postJson(`${credentials.baseUrl}/post/publish/creator_info/query/`, {}, 1);
  } catch (error) {
    if (error instanceof GraphConnectionError) throw new TikTokCreatorInfoError(503, messageFor('posts.form.tiktok.creator_info_unavailable'));
    throw error;
  }
  return creatorInfoFrom(response, (options.now ?? (() => new Date()))());
}

async function read(workspaceId: string, accountId: string, options: CreatorInfoOptions = {}): Promise<TikTokCreatorInfo> {
  const account = await loadAccount(workspaceId, accountId);
  const cached = await redis.get(cacheKey(account.id)).catch(() => null);
  if (cached) return JSON.parse(cached) as TikTokCreatorInfo;
  const info = await fetchFresh(account, options);
  if (info === null) return {...EMPTY_CREATOR_INFO};
  await redis.set(cacheKey(account.id), JSON.stringify(info), 'EX', CACHE_TTL_SECONDS).catch(() => undefined);
  return info;
}

export const TikTokCreatorInfoService = {
  /** The info, or a {@link TikTokCreatorInfoError} when TikTok did not answer (what the route reports). */
  fetchOrFail: read,

  /** The info the composer shows: an empty payload when TikTok did not answer (`TikTokCreatorInfo::fetch`). Never kept. */
  async fetch(workspaceId: string, accountId: string, options: CreatorInfoOptions = {}): Promise<TikTokCreatorInfo> {
    try {
      return await read(workspaceId, accountId, options);
    } catch (error) {
      if (error instanceof TikTokCreatorInfoError) return {...EMPTY_CREATOR_INFO};
      throw error;
    }
  },
};
