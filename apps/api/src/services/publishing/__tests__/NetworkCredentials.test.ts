import {randomUUID} from 'node:crypto';

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {InstagramAdapterError} from '../../social/InstagramAdapter.js';
import {decryptSocialToken, encryptSocialToken} from '../../social/socialTokenCrypto.js';
import {
  resolveFacebookCredentials,
  resolveRefreshableCredentials,
  resolveTelegramCredentials,
  resolveThreadsCredentials,
  verifyFacebookCredentials,
  verifyRefreshableCredentials,
  verifyTelegramCredentials,
  verifyThreadsCredentials,
} from '../PublishCredentials.js';
import {PlatformUnavailableError, TokenExpiredError} from '../PublishErrors.js';

const prisma = getPrismaClient();
const KEY = 'ab'.repeat(32);
const config = {tokenEncryptionKey: KEY};
const NOW = new Date('2030-03-10T12:00:00Z');
const HOUR = 3600_000;
let workspaceId: string;

async function account(platform: string, fields: {access?: string | null; refresh?: string | null; expiresAt?: Date | null} = {}) {
  return prisma.socialAccount.create({
    data: {
      workspaceId, platform, platformUserId: `p-${randomUUID()}`, username: 'u', scopes: [],
      accessToken: fields.access === null ? null : encryptSocialToken(fields.access ?? 'access-1', KEY),
      refreshToken: fields.refresh === undefined || fields.refresh === null ? null : encryptSocialToken(fields.refresh, KEY),
      tokenExpiresAt: fields.expiresAt === undefined ? new Date(NOW.getTime() + 5 * HOUR) : fields.expiresAt,
    } as never,
  });
}
const reload = (id: string) => prisma.socialAccount.findUniqueOrThrow({where: {id}});

beforeEach(async () => {
  workspaceId = (await factories.createUserWithWorkspace()).workspace.id;
});
afterEach(() => vi.unstubAllEnvs());

// Ported from TryPost: PublishToSocialPlatformTest ("it retries with token refresh...", token expired cases), the token refresh of each network
// and `needsProactiveTokenRefresh`: rotating refresh tokens renew only once expired, Threads and Instagram renew while still valid.
describe('rotating refresh networks (TikTok, YouTube, Pinterest)', () => {
  const adapter = (overrides: Partial<{refreshToken: () => Promise<unknown>; verifyConnection: () => Promise<unknown>}> = {}) => ({
    refreshToken: vi.fn(async () => ({accessToken: 'access-2', refreshToken: 'refresh-2', tokenExpiresAt: new Date(NOW.getTime() + 24 * HOUR)})),
    verifyConnection: vi.fn(async () => undefined),
    ...overrides,
  }) as never as {refreshToken: ReturnType<typeof vi.fn>; verifyConnection: ReturnType<typeof vi.fn>};

  it('uses a token that has not expired as it is, without touching the refresh token', async () => {
    const row = await account('TIKTOK', {refresh: 'refresh-1'});
    const a = adapter();
    expect(await resolveRefreshableCredentials(row, config, a, 'TikTok', 'https://tiktok.example', {now: NOW})).toEqual({accessToken: 'access-1', baseUrl: 'https://tiktok.example'});
    expect(a.refreshToken).not.toHaveBeenCalled();
  });

  it('renews an expired token with the refresh token and stores both new tokens encrypted', async () => {
    const row = await account('YOUTUBE', {refresh: 'refresh-1', expiresAt: new Date(NOW.getTime() - 1000)});
    const a = adapter();
    const credentials = await resolveRefreshableCredentials(row, config, a, 'YouTube', 'https://yt.example', {now: NOW});
    expect(a.refreshToken).toHaveBeenCalledWith('refresh-1');
    expect(credentials.accessToken).toBe('access-2');
    const stored = await reload(row.id);
    expect(decryptSocialToken(stored.accessToken!, KEY)).toBe('access-2');
    expect(decryptSocialToken(stored.refreshToken!, KEY)).toBe('refresh-2');
    expect(stored.tokenExpiresAt!.getTime()).toBe(NOW.getTime() + 24 * HOUR);
    expect((stored.meta as Record<string, unknown>).tokenRefreshedAt).toBe(NOW.toISOString());
  });

  it('ends at an expired token with no refresh token, and at a missing token', async () => {
    const expired = await account('PINTEREST', {expiresAt: new Date(NOW.getTime() - 1000)});
    await expect(resolveRefreshableCredentials(expired, config, adapter(), 'Pinterest', 'u', {now: NOW})).rejects.toThrow(TokenExpiredError);
    const missing = await account('PINTEREST', {access: null});
    await expect(resolveRefreshableCredentials(missing, config, adapter(), 'Pinterest', 'u', {now: NOW})).rejects.toThrow('Pinterest access token is missing');
  });

  it('turns a refused refresh into an expired token and an outage into a retry', async () => {
    const row = await account('TIKTOK', {refresh: 'refresh-1', expiresAt: new Date(NOW.getTime() - 1000)});
    const rejected = adapter({refreshToken: async () => Promise.reject(new InstagramAdapterError('TOKEN_REJECTED', undefined, undefined, 400))});
    await expect(resolveRefreshableCredentials(row, config, rejected, 'TikTok', 'u', {now: NOW})).rejects.toThrow('TikTok access token is invalid or expired');
    const down = adapter({refreshToken: async () => Promise.reject(new InstagramAdapterError('UPSTREAM_UNAVAILABLE', undefined, undefined, 503))});
    await expect(resolveRefreshableCredentials(row, config, down, 'TikTok', 'u', {now: NOW})).rejects.toBeInstanceOf(PlatformUnavailableError);
  });

  it('verifies the credential, and renews once before believing a rejection', async () => {
    const row = await account('TIKTOK', {refresh: 'refresh-1'});
    const ok = adapter();
    await verifyRefreshableCredentials(row, config, ok, 'TikTok', {now: NOW});
    expect(ok.refreshToken).not.toHaveBeenCalled();
    expect((await reload(row.id)).lastVerifiedAt).toBeInstanceOf(Date);

    const verify = vi.fn().mockRejectedValueOnce(new InstagramAdapterError('TOKEN_REJECTED')).mockResolvedValueOnce(undefined);
    const renewing = adapter({verifyConnection: verify});
    await verifyRefreshableCredentials(row, config, renewing, 'TikTok', {now: NOW});
    expect(renewing.refreshToken).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenLastCalledWith('access-2');

    const dead = adapter({verifyConnection: async () => Promise.reject(new InstagramAdapterError('TOKEN_REJECTED')), refreshToken: async () => Promise.reject(new InstagramAdapterError('TOKEN_REJECTED'))});
    await expect(verifyRefreshableCredentials(row, config, dead, 'TikTok', {now: NOW})).rejects.toBeInstanceOf(TokenExpiredError);
  });
});

describe('Threads', () => {
  const adapter = () => ({
    refreshToken: vi.fn(async () => ({accessToken: 'th-2', tokenExpiresAt: new Date(NOW.getTime() + 60 * 24 * HOUR)})),
    verifyConnection: vi.fn(async () => undefined),
  });

  it('extends a token that expires within 15 minutes and leaves a later one alone', async () => {
    const soon = await account('THREADS', {expiresAt: new Date(NOW.getTime() + 10 * 60_000)});
    const a = adapter();
    expect((await resolveThreadsCredentials(soon, config, a, 'https://graph.threads.net/v1.0', {now: NOW})).accessToken).toBe('th-2');
    expect(decryptSocialToken((await reload(soon.id)).accessToken!, KEY)).toBe('th-2');
    const later = await account('THREADS', {expiresAt: new Date(NOW.getTime() + 2 * HOUR)});
    const b = adapter();
    expect((await resolveThreadsCredentials(later, config, b, 'u', {now: NOW})).accessToken).toBe('access-1');
    expect(b.refreshToken).not.toHaveBeenCalled();
  });

  it('keeps a token Threads will not renew yet, ends at an expired one and at a refused renewal', async () => {
    const soon = await account('THREADS', {expiresAt: new Date(NOW.getTime() + 10 * 60_000)});
    const young = {...adapter(), refreshToken: vi.fn(async () => Promise.reject(new InstagramAdapterError('REQUEST_REJECTED')))};
    expect((await resolveThreadsCredentials(soon, config, young, 'u', {now: NOW})).accessToken).toBe('access-1');
    const expired = await account('THREADS', {expiresAt: new Date(NOW.getTime() - 1000)});
    await expect(resolveThreadsCredentials(expired, config, adapter(), 'u', {now: NOW})).rejects.toThrow('Threads access token is expired');
    const dead = {...adapter(), refreshToken: vi.fn(async () => Promise.reject(new InstagramAdapterError('TOKEN_REJECTED')))};
    await expect(resolveThreadsCredentials(soon, config, dead, 'u', {now: NOW})).rejects.toBeInstanceOf(TokenExpiredError);
  });

  it('verifies the identity of the connected profile', async () => {
    const row = await account('THREADS');
    const a = adapter();
    await verifyThreadsCredentials(row, config, a);
    expect(a.verifyConnection).toHaveBeenCalledWith('access-1', {platformUserId: row.platformUserId});
    const mismatch = {...adapter(), verifyConnection: vi.fn(async () => Promise.reject(new InstagramAdapterError('TOKEN_REJECTED')))};
    await expect(verifyThreadsCredentials(row, config, mismatch)).rejects.toBeInstanceOf(TokenExpiredError);
  });
});

describe('Facebook (Page token, no renewal)', () => {
  const facebook = {...config, graphApiVersion: 'v25.0'};

  it('uses the Page token with the versioned Graph URL and ends at an expired one', async () => {
    const row = await account('FACEBOOK');
    expect(resolveFacebookCredentials(row, facebook, {now: NOW})).toEqual({accessToken: 'access-1', baseUrl: 'https://graph.facebook.com/v25.0'});
    const never = await account('FACEBOOK', {expiresAt: null});
    expect(resolveFacebookCredentials(never, facebook, {now: NOW}).accessToken).toBe('access-1');
    const expired = await account('FACEBOOK', {expiresAt: new Date(NOW.getTime() - 1000)});
    expect(() => resolveFacebookCredentials(expired, facebook, {now: NOW})).toThrow(TokenExpiredError);
  });

  it('asks Meta for the Page and tells a refused token from an outage', async () => {
    const row = await account('FACEBOOK');
    const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), {status})) as unknown as typeof fetch;
    const okFetch = answer(200, {id: row.platformUserId});
    await verifyFacebookCredentials(row, facebook, {fetch: okFetch});
    expect(String((okFetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0])).toContain(`/v25.0/${row.platformUserId}?fields=id`);
    expect((await reload(row.id)).lastVerifiedAt).toBeInstanceOf(Date);
    await expect(verifyFacebookCredentials(row, facebook, {fetch: answer(400, {error: {code: 190, message: 'Invalid OAuth access token.'}})})).rejects.toBeInstanceOf(TokenExpiredError);
    await expect(verifyFacebookCredentials(row, facebook, {fetch: answer(503, {})})).rejects.toBeInstanceOf(PlatformUnavailableError);
    await expect(verifyFacebookCredentials(row, facebook, {fetch: (async () => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch})).rejects.toBeInstanceOf(PlatformUnavailableError);
  });
});

describe('Telegram (the one bot of the install)', () => {
  it('uses the bot token and a base URL for the Bot API, and needs the bot configured', () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '123:abc');
    expect(resolveTelegramCredentials()).toEqual({accessToken: '123:abc', baseUrl: 'https://api.telegram.org/bot123:abc'});
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
    expect(() => resolveTelegramCredentials()).toThrow(PlatformUnavailableError);
  });

  it('expires the channel when the chat is gone, and leaves a rejected bot token to the operator', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '123:abc');
    const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), {status})) as unknown as typeof fetch;
    await verifyTelegramCredentials({platformUserId: '-100123'}, {fetch: reply(200, {ok: true})});
    await expect(verifyTelegramCredentials({platformUserId: '-100123'}, {fetch: reply(403, {ok: false})})).rejects.toBeInstanceOf(TokenExpiredError);
    await expect(verifyTelegramCredentials({platformUserId: '-100123'}, {fetch: reply(401, {ok: false})})).rejects.toMatchObject({code: 'REQUEST_REJECTED'});
    await expect(verifyTelegramCredentials({platformUserId: '-100123'}, {fetch: reply(502, {})})).rejects.toBeInstanceOf(PlatformUnavailableError);
  });
});
