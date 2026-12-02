import {randomUUID} from 'node:crypto';

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {decryptSocialToken, encryptSocialToken} from '../../social/socialTokenCrypto.js';
import {CREATOR_INFO_TIMEOUT_MS, EMPTY_CREATOR_INFO, TikTokCreatorInfoError, TikTokCreatorInfoService} from '../../social/TikTokCreatorInfo.js';
import {GRAPH_TIMEOUT_MS} from '../GraphClient.js';

const prisma = getPrismaClient();
const KEY = 'a'.repeat(64);
const API = 'https://open.tiktokapis.com/v2';
const CREATOR_INFO = `${API}/post/publish/creator_info/query/`;
const FULL = {
  creator_nickname: 'Paulo',
  creator_username: 'paulocastellano',
  creator_avatar_url: 'https://cdn.tiktok.com/avatar.jpg',
  privacy_level_options: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'],
  comment_disabled: false,
  duet_disabled: true,
  stitch_disabled: true,
  max_video_post_duration_sec: 600,
};

interface Call {url: string; init?: RequestInit}
type Handler = (call: Call) => Response | Promise<Response>;

function scripted(routes: Record<string, Handler | Response>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const call = {url: String(input), init};
    calls.push(call);
    const route = routes[call.url];
    if (route === undefined) return Response.json({error: {code: 'unscripted'}}, {status: 404});
    return typeof route === 'function' ? route(call) : route.clone();
  });
  return {fetch: fetch as unknown as typeof globalThis.fetch, calls, count: (url: string) => calls.filter(call => call.url === url).length};
}

const answer = (body: unknown, status = 200, headers?: Record<string, string>) => Response.json(body, {status, headers});

async function channel(overrides: Record<string, unknown> = {}) {
  const {workspace} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({
    data: {
      workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: `tt-${randomUUID()}`, username: 'tiktoker',
      accessToken: encryptSocialToken('tiktok-token', KEY), refreshToken: encryptSocialToken('tiktok-refresh', KEY),
      tokenExpiresAt: new Date(Date.now() + 86_400_000), scopes: ['video.publish'], ...overrides,
    } as never,
  });
  return {workspace, account};
}

beforeEach(() => {
  vi.stubEnv('TIKTOK_CLIENT_ID', 'tiktokclient');
  vi.stubEnv('TIKTOK_CLIENT_SECRET', 'tiktok-secret');
  vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', KEY);
  vi.stubEnv('API_URI', 'https://api.example.com');
  vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
});
afterEach(() => vi.unstubAllEnvs());

const failure = async (promise: Promise<unknown>): Promise<TikTokCreatorInfoError> => {
  const error = await promise.then(() => null, caught => caught as unknown);
  expect(error).toBeInstanceOf(TikTokCreatorInfoError);
  return error as TikTokCreatorInfoError;
};

// Ported from TryPost: tests/Feature/Services/Social/TikTokCreatorInfoTest.php and the service side of Parity/TikTokCreatorInfoParityTest.php.
describe('reading the creator info', () => {
  it('returns the full creator payload from the answer', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({data: FULL})});
    expect(await TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch})).toEqual(FULL);
  });

  it('sends an empty JSON object as the request body, with the connection token', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({data: {}})});
    await TikTokCreatorInfoService.fetch(workspace.id, account.id, {fetch: tiktok.fetch});
    const {init} = tiktok.calls[0]!;
    expect(init!.method).toBe('POST');
    expect(init!.body).toBe('{}');
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer tiktok-token');
  });

  it('answers an empty payload to the composer when the API fails', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({error: 'unauthorized'}, 401)});
    expect(await TikTokCreatorInfoService.fetch(workspace.id, account.id, {fetch: tiktok.fetch})).toEqual(EMPTY_CREATOR_INFO);
    expect(EMPTY_CREATOR_INFO).toEqual({creator_nickname: null, creator_username: null, creator_avatar_url: null, privacy_level_options: [], comment_disabled: false, duet_disabled: false, stitch_disabled: false, max_video_post_duration_sec: null});
  });

  it('refreshes the token before calling when it has expired', async () => {
    const {workspace, account} = await channel({tokenExpiresAt: new Date(Date.now() - 60_000)});
    const tiktok = scripted({
      [`${API}/oauth/token/`]: answer({access_token: 'new-token', refresh_token: 'new-refresh', expires_in: 3600}),
      [CREATOR_INFO]: answer({data: {privacy_level_options: ['PUBLIC_TO_EVERYONE']}}),
    });
    await TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch});
    expect(tiktok.count(`${API}/oauth/token/`)).toBe(1);
    expect((tiktok.calls.at(-1)!.init!.headers as Record<string, string>).Authorization).toBe('Bearer new-token');
    const stored = await prisma.socialAccount.findUniqueOrThrow({where: {id: account.id}});
    expect(decryptSocialToken(stored.accessToken!, KEY)).toBe('new-token');
  });

  it('drops the unknown privacy options creator info returns', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({data: {privacy_level_options: ['PUBLIC_TO_EVERYONE', 'EVERYONE', 'SELF_ONLY']}})});
    expect((await TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch})).privacy_level_options).toEqual(['PUBLIC_TO_EVERYONE', 'SELF_ONLY']);
  });

  it.each(['spam_risk_too_many_posts', 'reached_active_user_cap'])('reads a refusal TikTok reports with HTTP 200 from error.code (%s), as a limit', async code => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({data: {}, error: {code, message: 'Limit', log_id: 'log123'}})});
    expect((await failure(TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch}))).status).toBe(429);
  });

  it('answers that a creator banned from posting, with HTTP 200, cannot post', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({data: {}, error: {code: 'spam_risk_user_banned_from_posting', message: 'Banned'}})});
    expect((await TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch})).privacy_level_options).toEqual([]);
  });

  it('takes an ok error code with data as a successful answer', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({data: {privacy_level_options: ['SELF_ONLY']}, error: {code: 'ok', message: '', log_id: 'log123'}})});
    expect((await TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch})).privacy_level_options).toEqual(['SELF_ONLY']);
  });

  it('keeps the answer five minutes, so the composer and the API read the same info with one call to TikTok', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({data: FULL})});
    const first = await TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch});
    const second = await TikTokCreatorInfoService.fetch(workspace.id, account.id, {fetch: tiktok.fetch});
    expect(second).toEqual(first);
    expect(tiktok.count(CREATOR_INFO)).toBe(1);
  });
});

describe('how patient the read is', () => {
  it('asks a rate-limited TikTok once, not three times as a publish does', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({error: {code: 'rate_limit_exceeded'}}, 429)});
    await failure(TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch}));
    expect(tiktok.count(CREATOR_INFO)).toBe(1);
  });

  it('gives up after a few seconds, while publishing keeps its 120 s', () => {
    expect(CREATOR_INFO_TIMEOUT_MS).toBe(5000);
    expect(GRAPH_TIMEOUT_MS).toBe(120_000);
  });

  it('hands the request an abort signal of that length', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({data: {}})});
    await TikTokCreatorInfoService.fetch(workspace.id, account.id, {fetch: tiktok.fetch});
    expect(tiktok.calls[0]!.init!.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('what is never cached or never taken for "cannot post"', () => {
  it.each([
    ['daily post cap', 'spam_risk_too_many_posts', 403],
    ['active user quota', 'reached_active_user_cap', 403],
    ['rate limit', 'rate_limit_exceeded', 429],
  ])('answers a limit (%s) as 429, never as a creator who cannot post, and does not keep it', async (_name, code, status) => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({error: {code, message: 'Limit'}}, status)});
    const error = await failure(TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch}));
    expect(error).toMatchObject({status: 429, message: 'TikTok posting limit reached; scheduled posts will retry automatically.', retryAfterSeconds: null});
    await failure(TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch}));
    expect(tiktok.count(CREATOR_INFO)).toBe(2);
  });

  it('carries the reset time TikTok gave for a limit', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({error: {code: 'rate_limit_exceeded'}}, 429, {'Retry-After': '120'})});
    const error = await failure(TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch}));
    expect(error.retryAfterSeconds).toBeGreaterThanOrEqual(119);
    expect(error.retryAfterSeconds).toBeLessThanOrEqual(120);
  });

  it('answers a TikTok that fails as 502, never as a creator who cannot post, and does not keep it', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({error: {code: 'internal_error'}}, 500)});
    expect(await failure(TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch}))).toMatchObject({status: 502, message: "TikTok didn't answer. Try again in a moment."});
    await failure(TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch}));
    expect(tiktok.count(CREATOR_INFO)).toBe(2);
  });

  it('answers a TikTok that times out as 503', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: () => Promise.reject(new TypeError('fetch failed'))});
    expect(await failure(TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch}))).toMatchObject({status: 503, message: "TikTok didn't answer. Try again in a moment."});
  });

  it('does not keep the answer for a creator banned from posting', async () => {
    const {workspace, account} = await channel();
    const tiktok = scripted({[CREATOR_INFO]: answer({error: {code: 'spam_risk_user_banned_from_posting'}}, 403)});
    await TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch});
    await TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch});
    expect(tiktok.count(CREATOR_INFO)).toBe(2);
  });

  it('asks for a reconnect when the token cannot be renewed, and sends nothing to creator info', async () => {
    const {workspace, account} = await channel({tokenExpiresAt: new Date(Date.now() - 60_000)});
    const tiktok = scripted({[`${API}/oauth/token/`]: answer({error: 'invalid_grant'}, 400)});
    expect(await failure(TikTokCreatorInfoService.fetchOrFail(workspace.id, account.id, {fetch: tiktok.fetch}))).toMatchObject({status: 422});
    expect(tiktok.count(CREATOR_INFO)).toBe(0);
  });

  it('answers a refused channel, not a failure, when the account is not TikTok or is another workspace\'s', async () => {
    const {workspace} = await channel();
    const other = await channel();
    const pinterest = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'PINTEREST', platformUserId: `pin-${randomUUID()}`, accessToken: 'enc'} as never});
    const tiktok = scripted({[CREATOR_INFO]: answer({data: FULL})});
    await expect(TikTokCreatorInfoService.fetchOrFail(workspace.id, pinterest.id, {fetch: tiktok.fetch})).rejects.toMatchObject({code: 422});
    await expect(TikTokCreatorInfoService.fetchOrFail(workspace.id, other.account.id, {fetch: tiktok.fetch})).rejects.toMatchObject({code: 404});
    expect(tiktok.calls).toHaveLength(0);
  });
});
