import type {Prisma} from '@plunk/db';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import type {InstagramConfig} from '../../app/instagramConfig.js';
import {
  InstagramAdapter,
  InstagramAdapterError,
  INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION,
} from '../../services/social/InstagramAdapter.js';
import {decryptSocialToken, encryptSocialToken} from '../../services/social/socialTokenCrypto.js';
import {runSocialAccountMaintenance, SOCIAL_ACCOUNT_MAINTENANCE_INTERVAL_MS} from '../social-account-maintenance.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-29T12:00:00Z');
const config: InstagramConfig = {
  appId: '123',
  appSecret: 'test',
  facebookAppSecret: 'test',
  webhookVerifyToken: 'test',
  tokenEncryptionKey: 'ab'.repeat(32),
  graphApiVersion: 'v25.0',
  redirectUri: 'https://dashboard.example/api/instagram/callback',
  webhookUri: 'https://dashboard.example/api/webhooks/incoming/meta',
  dashboardSettingsUrl: 'https://dashboard.example/settings?tab=social',
};

const prisma = getPrismaClient();
const encrypt = (value: string) => encryptSocialToken(value, config.tokenEncryptionKey);
const maintenance = () => runSocialAccountMaintenance(config);
const renewed = (expiresAt = NOW + 60 * DAY) => ({
  accessToken: 'new-token',
  refreshToken: null,
  tokenExpiresAt: new Date(expiresAt),
});

let workspaceId: string;
let professionalId = 100;

function createAccount(overrides: Partial<Prisma.SocialAccountUncheckedCreateInput> = {}) {
  const platformUserId = String(professionalId++);
  return prisma.socialAccount.create({
    data: {
      workspaceId,
      platform: 'instagram',
      platformUserId,
      accessToken: encrypt(`token-${platformUserId}`),
      tokenExpiresAt: new Date(NOW + DAY),
      connectedAt: new Date(NOW - DAY),
      lastVerifiedAt: new Date(NOW),
      webhookSubscribed: true,
      webhookSubscriptionRevision: INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION,
      meta: {appScopedId: '666'},
      ...overrides,
    },
  });
}

function getAccount(id: string) {
  return prisma.socialAccount.findUniqueOrThrow({where: {id}});
}

beforeEach(async () => {
  const {workspace} = await factories.createUserWithWorkspace();
  workspaceId = workspace.id;
  vi.useFakeTimers({toFake: ['Date']});
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('social account maintenance', () => {
  it('verifies a Facebook Page token without trying Instagram token renewal', async () => {
    const row = await createAccount({metaLogin: 'UNIFIED', meta: {pageId: '123'}, lastVerifiedAt: null});
    const refresh = vi.spyOn(InstagramAdapter.prototype, 'refreshToken');
    const verify = vi.spyOn(InstagramAdapter.prototype, 'verifyConnection').mockResolvedValue({
      platformUserId: row.platformUserId, username: null, displayName: null, avatarUrl: null, meta: {},
    });
    await runSocialAccountMaintenance({...config, facebook: {appId: '123', appSecret: 'test', graphApiVersion: 'v25.0', redirectUri: 'https://dashboard.example/callback'}});
    expect(refresh).not.toHaveBeenCalled();
    expect(verify).toHaveBeenCalledOnce();
    expect((await getAccount(row.id)).status).toBe('CONNECTED');
  });

  it('honors both refresh boundaries and persists only an encrypted replacement', async () => {
    const due = await createAccount();
    const tooEarly = await createAccount({tokenExpiresAt: new Date(NOW + DAY + 1)});
    const tooYoung = await createAccount({connectedAt: new Date(NOW - DAY + 1)});
    const refresh = vi.spyOn(InstagramAdapter.prototype, 'refreshToken').mockResolvedValue(renewed());

    await maintenance();

    expect(refresh).toHaveBeenCalledExactlyOnceWith(`token-${due.platformUserId}`);
    const updated = await getAccount(due.id);
    expect(updated.accessToken).not.toBe('new-token');
    expect(decryptSocialToken(updated.accessToken!, config.tokenEncryptionKey)).toBe('new-token');
    expect(updated.refreshToken).toBeNull();
    expect(updated.tokenExpiresAt).toEqual(renewed().tokenExpiresAt);
    expect(updated.connectedAt).toEqual(due.connectedAt);
    expect(updated.meta).toMatchObject({appScopedId: '666'});
    expect((await getAccount(tooEarly.id)).accessToken).toBe(tooEarly.accessToken);
    expect((await getAccount(tooYoung.id)).accessToken).toBe(tooYoung.accessToken);
  });

  it('measures token age from the most recent refresh even when Meta returns a short TTL', async () => {
    const row = await createAccount();
    const refresh = vi.spyOn(InstagramAdapter.prototype, 'refreshToken')
      .mockResolvedValueOnce(renewed(NOW + 2 * DAY - 1))
      .mockResolvedValueOnce(renewed());
    vi.spyOn(InstagramAdapter.prototype, 'verifyConnection').mockResolvedValue({
      platformUserId: row.platformUserId,
      displayName: null,
      username: null,
      avatarUrl: null,
      meta: {appScopedId: '666'},
    });

    await maintenance();
    vi.setSystemTime(NOW + DAY - 1);
    await maintenance();
    expect(refresh).toHaveBeenCalledTimes(1);

    vi.setSystemTime(NOW + DAY);
    await maintenance();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('verifies unverified and day-old accounts through /me and leaves recent checks alone', async () => {
    const due = await createAccount({tokenExpiresAt: null, lastVerifiedAt: new Date(NOW - DAY)});
    const unchecked = await createAccount({tokenExpiresAt: null, lastVerifiedAt: null});
    const recent = await createAccount({tokenExpiresAt: null, lastVerifiedAt: new Date(NOW - DAY + 1)});
    const verify = vi.spyOn(InstagramAdapter.prototype, 'verifyConnection').mockImplementation(async token => ({
      platformUserId: token.slice('token-'.length),
      displayName: null,
      username: null,
      avatarUrl: null,
      meta: {appScopedId: '666'},
    }));

    await maintenance();

    expect(verify).toHaveBeenCalledTimes(2);
    expect((await getAccount(due.id)).lastVerifiedAt).toEqual(new Date(NOW));
    expect((await getAccount(unchecked.id)).lastVerifiedAt).toEqual(new Date(NOW));
    expect((await getAccount(recent.id)).lastVerifiedAt).toEqual(recent.lastVerifiedAt);
  });

  it('expires a token at its exact deadline without attempting a refresh or changing disconnected accounts', async () => {
    const expired = await createAccount({tokenExpiresAt: new Date(NOW), lastVerifiedAt: null});
    const disconnected = await createAccount({status: 'DISCONNECTED', accessToken: null, tokenExpiresAt: null});
    const refresh = vi.spyOn(InstagramAdapter.prototype, 'refreshToken');
    const verify = vi.spyOn(InstagramAdapter.prototype, 'verifyConnection');

    await maintenance();

    expect(refresh).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(await getAccount(expired.id)).toMatchObject({status: 'TOKEN_EXPIRED', webhookSubscribed: false});
    expect(await getAccount(disconnected.id)).toEqual(disconnected);
  });

  it('marks confirmed revocation during either refresh or verification as expired', async () => {
    const refreshDue = await createAccount();
    const checkDue = await createAccount({tokenExpiresAt: null, lastVerifiedAt: null});
    const rejection = new InstagramAdapterError('TOKEN_REJECTED');
    vi.spyOn(InstagramAdapter.prototype, 'refreshToken').mockRejectedValue(rejection);
    vi.spyOn(InstagramAdapter.prototype, 'verifyConnection').mockRejectedValue(rejection);

    await maintenance();

    for (const {id} of [refreshDue, checkDue]) {
      expect(await getAccount(id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED'});
    }
  });

  it.each(['TIMEOUT', 'NETWORK_ERROR', 'RATE_LIMITED', 'UPSTREAM_UNAVAILABLE'] as const)(
    'preserves the state and backs off after %s',
    async code => {
      const row = await createAccount();
      const refresh = vi.spyOn(InstagramAdapter.prototype, 'refreshToken')
        .mockRejectedValue(new InstagramAdapterError(code));

      await maintenance();
      vi.setSystemTime(NOW + SOCIAL_ACCOUNT_MAINTENANCE_INTERVAL_MS);
      await maintenance();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(await getAccount(row.id)).toEqual(row);

      vi.setSystemTime(NOW + 2 * SOCIAL_ACCOUNT_MAINTENANCE_INTERVAL_MS);
      refresh.mockResolvedValue(renewed());
      await maintenance();
      expect(refresh).toHaveBeenCalledTimes(2);
      expect((await getAccount(row.id)).tokenExpiresAt).toEqual(renewed().tokenExpiresAt);
    },
  );

  it('keeps the existing credential after an incomplete refresh response', async () => {
    const row = await createAccount();
    vi.spyOn(InstagramAdapter.prototype, 'refreshToken').mockResolvedValue({...renewed(), accessToken: ''});

    await maintenance();

    expect(await getAccount(row.id)).toEqual(row);
  });

  it('retries a pending webhook subscription independently of refresh and verification', async () => {
    const row = await createAccount({tokenExpiresAt: null, webhookSubscribed: false});
    const subscribe = vi
      .spyOn(InstagramAdapter.prototype, 'subscribeWebhooks')
      .mockRejectedValueOnce(new InstagramAdapterError('UPSTREAM_UNAVAILABLE'))
      .mockResolvedValue(undefined);

    await maintenance();
    expect((await getAccount(row.id)).webhookSubscribed).toBe(false);

    vi.setSystemTime(NOW + 2 * SOCIAL_ACCOUNT_MAINTENANCE_INTERVAL_MS);
    await maintenance();
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(subscribe).toHaveBeenLastCalledWith(row.platformUserId, `token-${row.platformUserId}`);
    expect((await getAccount(row.id)).webhookSubscribed).toBe(true);
  });

  it('upgrades previously subscribed accounts once and persists the revision only after success', async () => {
    const row = await createAccount({tokenExpiresAt: null, webhookSubscriptionRevision: 1});
    const current = await createAccount({tokenExpiresAt: null});
    const subscribe = vi
      .spyOn(InstagramAdapter.prototype, 'subscribeWebhooks')
      .mockRejectedValueOnce(new InstagramAdapterError('UPSTREAM_UNAVAILABLE'))
      .mockResolvedValue(undefined);

    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({webhookSubscribed: true, webhookSubscriptionRevision: 1});

    vi.setSystemTime(NOW + 2 * SOCIAL_ACCOUNT_MAINTENANCE_INTERVAL_MS);
    await maintenance();
    await maintenance();
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(subscribe).toHaveBeenLastCalledWith(row.platformUserId, `token-${row.platformUserId}`);
    expect(await getAccount(row.id)).toMatchObject({
      webhookSubscribed: true,
      webhookSubscriptionRevision: INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION,
    });
    expect(await getAccount(current.id)).toEqual(current);
  });

  it('does not subscribe if verification reports a mismatched account identity', async () => {
    const row = await createAccount({tokenExpiresAt: null, lastVerifiedAt: null, webhookSubscribed: false});
    const verify = vi
      .spyOn(InstagramAdapter.prototype, 'verifyConnection')
      .mockRejectedValue(new InstagramAdapterError('IDENTITY_MISMATCH'));
    const subscribe = vi.spyOn(InstagramAdapter.prototype, 'subscribeWebhooks');

    await maintenance();

    expect(verify).toHaveBeenCalledWith(`token-${row.platformUserId}`, {
      platformUserId: row.platformUserId,
      appScopedId: '666',
    });
    expect(subscribe).not.toHaveBeenCalled();
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'IDENTITY_MISMATCH'});
  });

  it('excludes a second job while the first has a refresh in flight', async () => {
    const row = await createAccount();
    let finish!: (value: ReturnType<typeof renewed>) => void;
    const response = new Promise<ReturnType<typeof renewed>>(resolve => {
      finish = resolve;
    });
    const refresh = vi.spyOn(InstagramAdapter.prototype, 'refreshToken').mockReturnValue(response);

    const first = maintenance();
    try {
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      await maintenance();
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      finish(renewed());
      await first;
    }
    expect((await getAccount(row.id)).tokenExpiresAt).toEqual(renewed().tokenExpiresAt);
  });

  it.each(['reconnection', 'disconnection'] as const)('discards refresh results after %s', async change => {
    const row = await createAccount();
    const newCredential = encrypt('reconnected-token');
    const newExpiry = new Date(NOW + 50 * DAY);
    const replacement = change === 'reconnection'
      ? {accessToken: newCredential, tokenExpiresAt: newExpiry, connectedAt: new Date(NOW)}
      : {status: 'DISCONNECTED' as const, accessToken: null, tokenExpiresAt: null, webhookSubscribed: false};
    vi.spyOn(InstagramAdapter.prototype, 'refreshToken').mockImplementation(async () => {
      await prisma.socialAccount.update({where: {id: row.id}, data: replacement});
      return renewed();
    });

    await maintenance();

    expect(await getAccount(row.id)).toMatchObject(replacement);
  });
});

describe('Facebook Page health', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', config.tokenEncryptionKey);
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it.each([
    [200, {id: 'page-1'}, 'CONNECTED'],
    [400, {error: {code: 190}}, 'TOKEN_EXPIRED'],
    [400, {error: {code: 10}}, 'TOKEN_EXPIRED'],
    [400, {error: {code: 32}}, 'CONNECTED'],
    [400, {error: {code: 80001}}, 'CONNECTED'],
    [500, {error: {code: 190}}, 'CONNECTED'],
  ])('classifies Page verification %s %j', async (status, body, expected) => {
    const row = await createAccount({platform: 'FACEBOOK', platformUserId: 'page-1', accessToken: encrypt('page-token'), tokenExpiresAt: null, lastVerifiedAt: null});
    const fetch = vi.fn().mockResolvedValue(Response.json(body, {status}));
    vi.stubGlobal('fetch', fetch);
    await maintenance();
    expect(fetch).toHaveBeenCalledOnce();
    expect((await getAccount(row.id)).status).toBe(expected);
    if (status === 200) expect((await getAccount(row.id)).lastVerifiedAt).toEqual(new Date(NOW));
  });

  it('does not refresh a Facebook Page token, which does not expire, even when its stored expiry is due', async () => {
    const row = await createAccount({platform: 'FACEBOOK', platformUserId: 'page-1', accessToken: encrypt('page-token'), tokenExpiresAt: new Date(NOW + 1000), lastVerifiedAt: null});
    const refresh = vi.spyOn(InstagramAdapter.prototype, 'refreshToken');
    const fetch = vi.fn().mockResolvedValue(Response.json({id: 'page-1'}));
    vi.stubGlobal('fetch', fetch);
    await maintenance();
    expect(refresh).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
    expect(String(fetch.mock.calls[0]![0])).not.toContain('refresh');
    const updated = await getAccount(row.id);
    expect(updated.accessToken).toBe(row.accessToken);
    expect(updated.status).toBe('CONNECTED');
  });

  it('keeps the connection when Meta returns an unreadable error', async () => {
    const row = await createAccount({platform: 'FACEBOOK', platformUserId: 'page-1', accessToken: encrypt('page-token'), tokenExpiresAt: null, lastVerifiedAt: null});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('unavailable', {status: 400})));
    await maintenance();
    expect((await getAccount(row.id)).status).toBe('CONNECTED');
  });
});

describe('Threads token health', () => {
  const THREADS_AUTH = 'https://graph.threads.net';
  beforeEach(() => {
    vi.stubEnv('THREADS_ENABLED', 'true');
    vi.stubEnv('THREADS_CLIENT_ID', '555');
    vi.stubEnv('THREADS_CLIENT_SECRET', 'threads-secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', config.tokenEncryptionKey);
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  const createThreads = (overrides: Partial<Prisma.SocialAccountUncheckedCreateInput> = {}) => createAccount({
    platform: 'THREADS', platformUserId: '77', accessToken: encrypt('threads-token'), meta: {},
    tokenExpiresAt: new Date(NOW + 30 * DAY), connectedAt: new Date(NOW - 2 * DAY), lastVerifiedAt: null,
    webhookSubscribed: false, webhookSubscriptionRevision: 0, ...overrides,
  });
  const stubFetch = (handler: (url: URL) => Response | Promise<Response>) => {
    const fetch = vi.fn(async (input: URL | string) => handler(new URL(input)));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };
  const refreshOk = (body: object = {access_token: 'new-threads-token', expires_in: 5184000}) => (url: URL) =>
    url.pathname === '/refresh_access_token' ? Response.json(body) : Response.json({id: '77', username: 'brand'});

  it('refreshes threads token before verifying when expired', async () => {
    const row = await createThreads({tokenExpiresAt: new Date(NOW + 2 * 60 * 60 * 1000)});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/refresh_access_token', '/v1.0/me']);
    const refresh = new URL(fetch.mock.calls[0]![0]);
    expect(refresh.origin).toBe(THREADS_AUTH);
    expect(Object.fromEntries(refresh.searchParams)).toEqual({grant_type: 'th_refresh_token', access_token: 'threads-token'});
    expect(new URL(fetch.mock.calls[1]![0]).searchParams.get('access_token')).toBe('new-threads-token');
    const updated = await getAccount(row.id);
    expect(decryptSocialToken(updated.accessToken!, config.tokenEncryptionKey)).toBe('new-threads-token');
    expect(updated).toMatchObject({status: 'CONNECTED', refreshToken: null, lastVerifiedAt: new Date(NOW)});
    expect(updated.tokenExpiresAt).toEqual(new Date(NOW + 60 * DAY));
  });

  it('marks a hard-expired threads token for reconnection without calling Threads', async () => {
    const row = await createThreads({tokenExpiresAt: new Date(NOW - 1000)});
    const fetch = stubFetch(() => Response.json({}));
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_EXPIRED'});
  });

  it('threads refresh records a 60-day expiry when the response omits expires_in', async () => {
    const row = await createThreads({tokenExpiresAt: new Date(NOW + 2 * 60 * 60 * 1000), lastVerifiedAt: new Date(NOW)});
    stubFetch(refreshOk({access_token: 'new-threads-token'}));
    await maintenance();
    const updated = await getAccount(row.id);
    expect(updated.tokenExpiresAt!.getTime()).toBeGreaterThan(NOW + 59 * DAY);
    expect(updated.meta).toMatchObject({tokenRefreshedAt: new Date(NOW).toISOString()});
  });

  it('does not refresh proactively when the token still has time and verifies without one', async () => {
    const row = await createThreads();
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/v1.0/me']);
    expect((await getAccount(row.id)).tokenExpiresAt).toEqual(row.tokenExpiresAt);
  });

  it('never refreshes a token issued less than a day ago', async () => {
    await createThreads({tokenExpiresAt: new Date(NOW + 2 * 60 * 60 * 1000), connectedAt: new Date(NOW - 60 * 60 * 1000), lastVerifiedAt: new Date(NOW)});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['rate limit (400 OAuthException code 17)', () => Response.json({error: {message: 'User request limit reached', type: 'OAuthException', code: 17}}, {status: 400})],
    ['a 5xx', () => new Response('upstream timeout', {status: 503})],
    ['a non-JSON failure body', () => new Response('<html>blocked</html>', {status: 400})],
    ['a rate limit status', () => Response.json({}, {status: 429})],
  ])('threads refresh treats %s as transient, not a dead token', async (_name, failure) => {
    const row = await createThreads({tokenExpiresAt: new Date(NOW + 2 * 60 * 60 * 1000), lastVerifiedAt: new Date(NOW)});
    const fetch = stubFetch(failure);
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken});
    await maintenance();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    ['code 190', {error: {message: 'Error validating access token', type: 'OAuthException', code: 190}}],
    ['non-190 code 100', {error: {message: 'The requested resource does not exist', type: 'OAuthException', code: 100}}],
  ])('threads refresh treats a dead token reported under %s as genuinely expired', async (_name, body) => {
    const row = await createThreads({tokenExpiresAt: new Date(NOW + 2 * 60 * 60 * 1000), lastVerifiedAt: new Date(NOW)});
    const fetch = stubFetch(() => Response.json(body, {status: 400}));
    await maintenance();
    expect(fetch).toHaveBeenCalledOnce();
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED'});
  });

  it('threads refresh keeps the connection when the replacement is not a later expiry', async () => {
    const row = await createThreads({tokenExpiresAt: new Date(NOW + 2 * 60 * 60 * 1000), lastVerifiedAt: new Date(NOW)});
    stubFetch(refreshOk({access_token: 'new', expires_in: 60}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken});
  });

  it('threads verify keeps the connection and records the check on success', async () => {
    const row = await createThreads();
    stubFetch(refreshOk());
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', lastVerifiedAt: new Date(NOW)});
  });

  it.each([
    ['non-190 code 100', Response.json({error: {message: 'The requested resource does not exist', type: 'OAuthException', code: 100}}, {status: 400}), 'TOKEN_EXPIRED'],
    ['code 190', Response.json({error: {code: 190}}, {status: 400}), 'TOKEN_EXPIRED'],
    ['a valid but unrecognized JSON shape', Response.json({data: {id: '123'}}, {status: 400}), 'TOKEN_EXPIRED'],
    ['a 5xx', new Response('upstream timeout', {status: 503}), 'CONNECTED'],
    ['a non-JSON failure body', new Response('<html>blocked</html>', {status: 400}), 'CONNECTED'],
    ['a Meta rate limit (code 4)', Response.json({error: {code: 4}}, {status: 400}), 'CONNECTED'],
    ['a business use case rate limit (code 80002)', Response.json({error: {code: 80002}}, {status: 400}), 'CONNECTED'],
    ['a 429', Response.json({}, {status: 429}), 'CONNECTED'],
  ])('threads verify answered with %s leaves the account %s', async (_name, failure, expected) => {
    const row = await createThreads();
    stubFetch(() => failure.clone());
    await maintenance();
    const updated = await getAccount(row.id);
    expect(updated.status).toBe(expected);
    expect(updated.lastVerifiedAt).toBeNull();
    expect(updated.accessToken).toBe(row.accessToken);
  });

  it('threads verify expires a token that now belongs to another profile', async () => {
    const row = await createThreads();
    stubFetch(() => Response.json({id: '999', username: 'someone'}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'IDENTITY_MISMATCH'});
  });

  it('a network failure during verification keeps the connection', async () => {
    const row = await createThreads();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await maintenance();
    expect((await getAccount(row.id)).status).toBe('CONNECTED');
  });

  it('never promotes a lost or disconnected connection back to connected, and does not call Threads for it', async () => {
    const lost = await createThreads({status: 'TOKEN_EXPIRED', platformUserId: '78'});
    const gone = await createThreads({status: 'DISCONNECTED', accessToken: null, platformUserId: '79', tokenExpiresAt: null});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect((await getAccount(lost.id)).status).toBe('TOKEN_EXPIRED');
    expect((await getAccount(gone.id)).status).toBe('DISCONNECTED');
  });

  it('does nothing for Threads when the network is disabled or unconfigured', async () => {
    vi.stubEnv('THREADS_ENABLED', 'false');
    const row = await createThreads();
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect((await getAccount(row.id)).lastVerifiedAt).toBeNull();
  });

  it('does not subscribe Threads accounts to Instagram webhooks', async () => {
    const row = await createThreads();
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch.mock.calls.every(([url]) => !String(url).includes('subscribed_apps'))).toBe(true);
    expect((await getAccount(row.id)).webhookSubscribed).toBe(false);
  });
});

describe('TikTok token health', () => {
  const HOUR = 60 * 60 * 1000;
  const TOKEN_PATH = '/v2/oauth/token/';
  const INFO_PATH = '/v2/user/info/';
  beforeEach(() => {
    vi.stubEnv('TIKTOK_ENABLED', 'true');
    vi.stubEnv('TIKTOK_CLIENT_ID', 'awclient123');
    vi.stubEnv('TIKTOK_CLIENT_SECRET', 'tiktok-secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', config.tokenEncryptionKey);
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  const createTikTok = (overrides: Partial<Prisma.SocialAccountUncheckedCreateInput> = {}) => createAccount({
    platform: 'TIKTOK', platformUserId: 'tt-77', accessToken: encrypt('tt-token'), refreshToken: encrypt('tt-refresh'), meta: {},
    tokenExpiresAt: new Date(NOW + 12 * HOUR), connectedAt: new Date(NOW - 2 * DAY), lastVerifiedAt: null,
    webhookSubscribed: false, webhookSubscriptionRevision: 0, ...overrides,
  });
  const stubFetch = (handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) => {
    const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => handler(new URL(input), init));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };
  const paths = (fetch: ReturnType<typeof stubFetch>) => fetch.mock.calls.map(([url]) => new URL(url).pathname);
  const refreshOk = (body: object = {access_token: 'tt-new', refresh_token: 'tt-new-refresh', expires_in: 86400}) => (url: URL) =>
    url.pathname === TOKEN_PATH ? Response.json(body) : Response.json({data: {user: {open_id: 'tt-77'}}});

  it('refreshes tiktok token before verifying when expired', async () => {
    const row = await createTikTok({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(paths(fetch)).toEqual([TOKEN_PATH, INFO_PATH]);
    const [refresh, verify] = fetch.mock.calls as Array<[URL, RequestInit]>;
    expect(new URL(refresh[0]).origin).toBe('https://open.tiktokapis.com');
    expect(Object.fromEntries(new URLSearchParams(String(refresh[1].body)))).toEqual({
      grant_type: 'refresh_token', refresh_token: 'tt-refresh', client_key: 'awclient123', client_secret: 'tiktok-secret',
    });
    expect((verify[1].headers as Record<string, string>).Authorization).toBe('Bearer tt-new');
    expect(new URL(verify[0]).searchParams.get('fields')).toBe('open_id,display_name');
    const updated = await getAccount(row.id);
    expect(decryptSocialToken(updated.accessToken!, config.tokenEncryptionKey)).toBe('tt-new');
    expect(decryptSocialToken(updated.refreshToken!, config.tokenEncryptionKey)).toBe('tt-new-refresh');
    expect(updated).toMatchObject({status: 'CONNECTED', lastVerifiedAt: new Date(NOW), tokenExpiresAt: new Date(NOW + DAY)});
    expect(updated.meta).toMatchObject({tokenRefreshedAt: new Date(NOW).toISOString()});
  });

  it('keeps the refresh token when the answer does not rotate it', async () => {
    const row = await createTikTok({tokenExpiresAt: new Date(NOW + HOUR / 2)});
    stubFetch(refreshOk({access_token: 'tt-new', expires_in: 86400}));
    await maintenance();
    const updated = await getAccount(row.id);
    expect(decryptSocialToken(updated.accessToken!, config.tokenEncryptionKey)).toBe('tt-new');
    expect(decryptSocialToken(updated.refreshToken!, config.tokenEncryptionKey)).toBe('tt-refresh');
  });

  it('does not refresh proactively when the token still has time and verifies without one', async () => {
    const row = await createTikTok();
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(paths(fetch)).toEqual([INFO_PATH]);
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken, lastVerifiedAt: new Date(NOW)});
  });

  it('marks an expired token with no refresh token for reconnection without calling TikTok', async () => {
    const row = await createTikTok({tokenExpiresAt: new Date(NOW - 1000), refreshToken: null});
    const fetch = stubFetch(() => Response.json({}));
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_EXPIRED'});
  });

  it.each([200, 400])('a tiktok refresh answered with a dead refresh token error expires the account, whatever the status: %i', async status => {
    const row = await createTikTok({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(() => Response.json({error: 'invalid_grant', error_description: 'Refresh token is invalid or expired.', log_id: '1'}, {status}));
    await maintenance();
    expect(fetch).toHaveBeenCalledOnce();
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED', accessToken: row.accessToken});
  });

  it.each([200, 400])('a tiktok refresh answered with a json scalar stays transient: %i', async status => {
    const row = await createTikTok({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(() => new Response('"unexpected"', {status}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken});
    await maintenance();
    // The refresh backs off after a transient failure instead of being sent again.
    expect(paths(fetch).filter(path => path === TOKEN_PATH)).toHaveLength(1);
  });

  it.each([200, 400])('a tiktok refresh answered with any error but invalid_grant stays transient, whatever the status: %i', async status => {
    for (const error of ['server_error', 'temporarily_unavailable', 'invalid_client', 'invalid_request', 'access_denied']) {
      const row = await createTikTok({tokenExpiresAt: new Date(NOW - HOUR), platformUserId: `tt-${error}-${status}`});
      stubFetch(() => Response.json({error, error_description: 'Something went wrong.', log_id: '1'}, {status}));
      await maintenance();
      expect(await getAccount(row.id), error).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken});
    }
  });

  it.each([
    ['array error on 200', 200, {error: {code: 'x'}, error_description: ['a']}, 'CONNECTED'],
    ['array description on 200', 200, {error: 'server_error', error_description: ['a']}, 'CONNECTED'],
    ['array description on a dead token', 400, {error: 'invalid_grant', error_description: ['a']}, 'TOKEN_EXPIRED'],
    ['array description on a dead token with 200', 200, {error: 'invalid_grant', error_description: ['a']}, 'TOKEN_EXPIRED'],
  ])('a tiktok refresh error body with non-string fields never breaks the classification: %s', async (_name, status, body, expected) => {
    const row = await createTikTok({tokenExpiresAt: new Date(NOW - HOUR)});
    stubFetch(() => Response.json(body, {status}));
    await maintenance();
    expect((await getAccount(row.id)).status).toBe(expected);
  });

  it('tiktok refresh answered with 200 and neither a token nor an error stays transient', async () => {
    const row = await createTikTok({tokenExpiresAt: new Date(NOW - HOUR)});
    stubFetch(() => Response.json({log_id: '20261007182924'}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken});
  });

  it('tiktok verify treats a 5xx as platform unavailable, not a disconnect', async () => {
    const row = await createTikTok();
    stubFetch(() => Response.json({error: {code: 'internal_error'}}, {status: 500}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', lastVerifiedAt: null, accessToken: row.accessToken});
  });

  it.each([['access_token_invalid'], ['access_token_revoked']])('tiktok verify throws TokenExpiredException on a bare 401 from user/info (%s)', async code => {
    const row = await createTikTok();
    const fetch = stubFetch(url => url.pathname === TOKEN_PATH
      ? Response.json({access_token: 'new_token', refresh_token: 'new_refresh_token', expires_in: 86400})
      : Response.json({error: {code}}, {status: 401}));
    await maintenance();
    // The 401 is checked again with a renewed token before the grant is declared gone.
    expect(paths(fetch)).toEqual([INFO_PATH, TOKEN_PATH, INFO_PATH]);
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED'});
  });

  it('a rejected token that a renewal revives connects again', async () => {
    const row = await createTikTok();
    let rejected = true;
    const fetch = stubFetch(url => {
      if (url.pathname === TOKEN_PATH) { rejected = false; return Response.json({access_token: 'tt-new', refresh_token: 'tt-new-refresh', expires_in: 86400}); }
      return rejected ? Response.json({error: {code: 'access_token_invalid'}}, {status: 401}) : Response.json({data: {user: {}}});
    });
    await maintenance();
    expect(paths(fetch)).toEqual([INFO_PATH, TOKEN_PATH, INFO_PATH]);
    const updated = await getAccount(row.id);
    expect(decryptSocialToken(updated.accessToken!, config.tokenEncryptionKey)).toBe('tt-new');
    expect(updated).toMatchObject({status: 'CONNECTED', lastVerifiedAt: new Date(NOW)});
  });

  it('a rejected token whose refresh token is dead expires the account', async () => {
    const row = await createTikTok();
    stubFetch(url => url.pathname === TOKEN_PATH ? Response.json({error: 'invalid_grant'}, {status: 400}) : Response.json({}, {status: 401}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED'});
  });

  it('a rejected token whose renewal fails transiently keeps the connection', async () => {
    const row = await createTikTok();
    stubFetch(url => url.pathname === TOKEN_PATH ? new Response('busy', {status: 503}) : Response.json({}, {status: 401}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken, lastVerifiedAt: null});
  });

  it('a network failure during verification keeps the connection', async () => {
    const row = await createTikTok();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await maintenance();
    expect((await getAccount(row.id)).status).toBe('CONNECTED');
  });

  it('a successful token refresh never promotes a lost connection back to connected, and does not call TikTok for it', async () => {
    const lost = await createTikTok({status: 'TOKEN_EXPIRED', platformUserId: 'tt-78', tokenExpiresAt: new Date(NOW - HOUR)});
    const gone = await createTikTok({status: 'DISCONNECTED', accessToken: null, refreshToken: null, platformUserId: 'tt-79', tokenExpiresAt: null});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect((await getAccount(lost.id)).status).toBe('TOKEN_EXPIRED');
    expect((await getAccount(gone.id)).status).toBe('DISCONNECTED');
  });

  it('does nothing for TikTok when the network is disabled or unconfigured', async () => {
    vi.stubEnv('TIKTOK_ENABLED', 'false');
    const row = await createTikTok({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect((await getAccount(row.id)).lastVerifiedAt).toBeNull();
  });

  it('does not subscribe TikTok accounts to Instagram webhooks', async () => {
    const row = await createTikTok();
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch.mock.calls.every(([url]) => !String(url).includes('subscribed_apps'))).toBe(true);
    expect((await getAccount(row.id)).webhookSubscribed).toBe(false);
  });
});

describe('YouTube token health', () => {
  const HOUR = 60 * 60 * 1000;
  const TOKEN_URL = 'https://oauth2.googleapis.com/token';
  const CHANNELS_PATH = '/youtube/v3/channels';
  beforeEach(() => {
    vi.stubEnv('YOUTUBE_ENABLED', 'true');
    vi.stubEnv('YOUTUBE_CLIENT_ID', 'google-client');
    vi.stubEnv('YOUTUBE_CLIENT_SECRET', 'google-secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', config.tokenEncryptionKey);
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  const createYouTube = (overrides: Partial<Prisma.SocialAccountUncheckedCreateInput> = {}) => createAccount({
    platform: 'YOUTUBE', platformUserId: 'UC_77', accessToken: encrypt('yt-token'), refreshToken: encrypt('yt-refresh'), meta: {},
    tokenExpiresAt: new Date(NOW + HOUR), connectedAt: new Date(NOW - 2 * DAY), lastVerifiedAt: null,
    webhookSubscribed: false, webhookSubscriptionRevision: 0, ...overrides,
  });
  const stubFetch = (handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) => {
    const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => handler(new URL(input), init));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };
  const isToken = (url: URL) => url.href === TOKEN_URL;
  const urls = (fetch: ReturnType<typeof stubFetch>) => fetch.mock.calls.map(([url]) => (isToken(new URL(url)) ? 'token' : new URL(url).pathname));
  const refreshOk = (body: object = {access_token: 'yt-new', expires_in: 3600}) => (url: URL) =>
    isToken(url) ? Response.json(body) : Response.json({items: []});

  it('refreshes youtube token before verifying when expired', async () => {
    const row = await createYouTube({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(urls(fetch)).toEqual(['token', CHANNELS_PATH]);
    const [refresh, verify] = fetch.mock.calls as Array<[URL, RequestInit]>;
    expect(Object.fromEntries(new URLSearchParams(String(refresh[1].body)))).toEqual({
      grant_type: 'refresh_token', refresh_token: 'yt-refresh', client_id: 'google-client', client_secret: 'google-secret',
    });
    expect((verify[1].headers as Record<string, string>).Authorization).toBe('Bearer yt-new');
    expect(Object.fromEntries(new URL(verify[0]).searchParams)).toEqual({part: 'id', mine: 'true'});
    const updated = await getAccount(row.id);
    expect(decryptSocialToken(updated.accessToken!, config.tokenEncryptionKey)).toBe('yt-new');
    // Google does not rotate the refresh token.
    expect(decryptSocialToken(updated.refreshToken!, config.tokenEncryptionKey)).toBe('yt-refresh');
    expect(updated).toMatchObject({status: 'CONNECTED', lastVerifiedAt: new Date(NOW), tokenExpiresAt: new Date(NOW + HOUR)});
    expect(updated.meta).toMatchObject({tokenRefreshedAt: new Date(NOW).toISOString()});
  });

  it('renews a token that is about to end and verifies without renewing one that has time', async () => {
    const soon = await createYouTube({tokenExpiresAt: new Date(NOW + HOUR / 6), platformUserId: 'UC_soon'});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(urls(fetch)).toEqual(['token', CHANNELS_PATH]);
    expect(decryptSocialToken((await getAccount(soon.id)).accessToken!, config.tokenEncryptionKey)).toBe('yt-new');
    const later = await createYouTube();
    const second = stubFetch(refreshOk());
    await maintenance();
    expect(urls(second)).toEqual([CHANNELS_PATH]);
    expect(await getAccount(later.id)).toMatchObject({status: 'CONNECTED', accessToken: later.accessToken, lastVerifiedAt: new Date(NOW)});
  });

  it('marks an expired token with no refresh token for reconnection without calling Google', async () => {
    const row = await createYouTube({tokenExpiresAt: new Date(NOW - 1000), refreshToken: null});
    const fetch = stubFetch(() => Response.json({}));
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_EXPIRED'});
  });

  it.each([400, 401])('a youtube refresh rejected by Google expires the account: %i', async status => {
    const row = await createYouTube({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(() => Response.json({error: 'invalid_grant', error_description: 'Token has been expired or revoked.'}, {status}));
    await maintenance();
    expect(fetch).toHaveBeenCalledOnce();
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED', accessToken: row.accessToken});
  });

  it.each([429, 500, 503])('a youtube refresh answered with %i stays transient and backs off', async status => {
    const row = await createYouTube({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(() => new Response('busy', {status}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken});
    await maintenance();
    expect(urls(fetch).filter(url => url === 'token')).toHaveLength(1);
  });

  it('a youtube refresh that fails to reach Google keeps the connection', async () => {
    const row = await createYouTube({tokenExpiresAt: new Date(NOW - HOUR)});
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('cURL error 7: connection refused')));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken});
  });

  it('youtube refresh answered with 200 and no token stays transient', async () => {
    const row = await createYouTube({tokenExpiresAt: new Date(NOW - HOUR)});
    stubFetch(() => Response.json({expires_in: 3600}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken});
  });

  it('youtube verify treats a 5xx as platform unavailable, not a disconnect', async () => {
    const row = await createYouTube();
    stubFetch(() => Response.json({error: {message: 'Backend Error'}}, {status: 500}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', lastVerifiedAt: null, accessToken: row.accessToken});
  });

  it('youtube verify keeps the connection when Google refuses the lookup without a 401', async () => {
    const row = await createYouTube();
    stubFetch(() => Response.json({error: {message: 'Forbidden'}}, {status: 403}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', lastVerifiedAt: null});
  });

  it('youtube verify throws TokenExpiredException on a bare 401', async () => {
    const row = await createYouTube();
    const fetch = stubFetch(url => isToken(url)
      ? Response.json({error: 'invalid_grant'}, {status: 400})
      : Response.json({error: {message: 'Unauthorized'}}, {status: 401}));
    await maintenance();
    expect(urls(fetch)).toEqual([CHANNELS_PATH, 'token']);
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED'});
  });

  it('a rejected token that a renewal revives connects again', async () => {
    const row = await createYouTube();
    let rejected = true;
    const fetch = stubFetch(url => {
      if (isToken(url)) { rejected = false; return Response.json({access_token: 'yt-new', expires_in: 3600}); }
      return rejected ? Response.json({}, {status: 401}) : Response.json({items: []});
    });
    await maintenance();
    expect(urls(fetch)).toEqual([CHANNELS_PATH, 'token', CHANNELS_PATH]);
    const updated = await getAccount(row.id);
    expect(decryptSocialToken(updated.accessToken!, config.tokenEncryptionKey)).toBe('yt-new');
    expect(updated).toMatchObject({status: 'CONNECTED', lastVerifiedAt: new Date(NOW)});
  });

  it('a rejected token whose renewal fails transiently keeps the connection', async () => {
    const row = await createYouTube();
    stubFetch(url => isToken(url) ? new Response('busy', {status: 503}) : Response.json({}, {status: 401}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken, lastVerifiedAt: null});
  });

  it('a network failure during verification keeps the connection', async () => {
    const row = await createYouTube();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await maintenance();
    expect((await getAccount(row.id)).status).toBe('CONNECTED');
  });

  it('a successful token refresh never promotes a lost connection back to connected, and does not call Google for it', async () => {
    const lost = await createYouTube({status: 'TOKEN_EXPIRED', platformUserId: 'UC_78', tokenExpiresAt: new Date(NOW - HOUR)});
    const gone = await createYouTube({status: 'DISCONNECTED', accessToken: null, refreshToken: null, platformUserId: 'UC_79', tokenExpiresAt: null});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect((await getAccount(lost.id)).status).toBe('TOKEN_EXPIRED');
    expect((await getAccount(gone.id)).status).toBe('DISCONNECTED');
  });

  it('does nothing for YouTube when the network is disabled or unconfigured', async () => {
    vi.stubEnv('YOUTUBE_ENABLED', 'false');
    const row = await createYouTube({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect((await getAccount(row.id)).lastVerifiedAt).toBeNull();
  });

  it('does not touch TikTok accounts and does not subscribe YouTube accounts to Instagram webhooks', async () => {
    const row = await createYouTube();
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch.mock.calls.every(([url]) => !String(url).includes('subscribed_apps') && !String(url).includes('tiktok'))).toBe(true);
    expect((await getAccount(row.id)).webhookSubscribed).toBe(false);
  });
});

describe('Pinterest token health', () => {
  const HOUR = 60 * 60 * 1000;
  const TOKEN_PATH = '/v5/oauth/token';
  const ACCOUNT_PATH = '/v5/user_account';
  beforeEach(() => {
    vi.stubEnv('PINTEREST_ENABLED', 'true');
    vi.stubEnv('PINTEREST_CLIENT_ID', 'pinclient123');
    vi.stubEnv('PINTEREST_CLIENT_SECRET', 'pinterest-secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', config.tokenEncryptionKey);
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  const createPinterest = (overrides: Partial<Prisma.SocialAccountUncheckedCreateInput> = {}) => createAccount({
    platform: 'PINTEREST', platformUserId: 'pin-77', accessToken: encrypt('pin-token'), refreshToken: encrypt('pin-refresh'), meta: {},
    tokenExpiresAt: new Date(NOW + 10 * DAY), connectedAt: new Date(NOW - 2 * DAY), lastVerifiedAt: null,
    webhookSubscribed: false, webhookSubscriptionRevision: 0, ...overrides,
  });
  const stubFetch = (handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) => {
    const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => handler(new URL(input), init));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };
  const paths = (fetch: ReturnType<typeof stubFetch>) => fetch.mock.calls.map(([url]) => new URL(url).pathname);
  const refreshOk = (body: object = {access_token: 'pin-new', refresh_token: 'pin-new-refresh', expires_in: 2592000}) => (url: URL) =>
    url.pathname === TOKEN_PATH ? Response.json(body) : Response.json({username: 'pinner'});

  it('refreshes pinterest token before verifying when expired', async () => {
    const row = await createPinterest({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(paths(fetch)).toEqual([TOKEN_PATH, ACCOUNT_PATH]);
    const [refresh, verify] = fetch.mock.calls as Array<[URL, RequestInit]>;
    expect(new URL(refresh[0]).origin).toBe('https://api.pinterest.com');
    expect((refresh[1].headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from('pinclient123:pinterest-secret').toString('base64')}`);
    expect(Object.fromEntries(new URLSearchParams(String(refresh[1].body)))).toEqual({grant_type: 'refresh_token', refresh_token: 'pin-refresh'});
    expect((verify[1].headers as Record<string, string>).Authorization).toBe('Bearer pin-new');
    const updated = await getAccount(row.id);
    expect(decryptSocialToken(updated.accessToken!, config.tokenEncryptionKey)).toBe('pin-new');
    expect(decryptSocialToken(updated.refreshToken!, config.tokenEncryptionKey)).toBe('pin-new-refresh');
    expect(updated).toMatchObject({status: 'CONNECTED', lastVerifiedAt: new Date(NOW), tokenExpiresAt: new Date(NOW + 30 * DAY)});
    expect(updated.meta).toMatchObject({tokenRefreshedAt: new Date(NOW).toISOString()});
  });

  it('renews a token that ends within a day and keeps the refresh token when the answer does not rotate it', async () => {
    const row = await createPinterest({tokenExpiresAt: new Date(NOW + 12 * HOUR)});
    stubFetch(refreshOk({access_token: 'pin-new', expires_in: 2592000}));
    await maintenance();
    const updated = await getAccount(row.id);
    expect(decryptSocialToken(updated.accessToken!, config.tokenEncryptionKey)).toBe('pin-new');
    expect(decryptSocialToken(updated.refreshToken!, config.tokenEncryptionKey)).toBe('pin-refresh');
  });

  it('does not refresh proactively when the token still has time and verifies without one', async () => {
    const row = await createPinterest();
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(paths(fetch)).toEqual([ACCOUNT_PATH]);
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken, lastVerifiedAt: new Date(NOW)});
  });

  it('marks an expired token with no refresh token for reconnection without calling Pinterest', async () => {
    const row = await createPinterest({tokenExpiresAt: new Date(NOW - 1000), refreshToken: null});
    const fetch = stubFetch(() => Response.json({}));
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_EXPIRED'});
  });

  it.each([400, 401, 403])('a pinterest refresh refused with a %i expires the account', async status => {
    const row = await createPinterest({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(() => Response.json({error: 'invalid_grant'}, {status}));
    await maintenance();
    expect(fetch).toHaveBeenCalledOnce();
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED', accessToken: row.accessToken});
  });

  it.each([429, 500, 503])('a pinterest refresh answered with %i stays transient and backs off', async status => {
    const row = await createPinterest({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(() => new Response('busy', {status}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken});
    await maintenance();
    expect(paths(fetch).filter(path => path === TOKEN_PATH)).toHaveLength(1);
  });

  it('pinterest refresh answered with 200 and no token stays transient', async () => {
    const row = await createPinterest({tokenExpiresAt: new Date(NOW - HOUR)});
    stubFetch(() => Response.json({expires_in: 2592000}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken});
  });

  it('pinterest verify treats a 5xx as platform unavailable, not a disconnect', async () => {
    const row = await createPinterest();
    stubFetch(() => Response.json({message: 'Internal Server Error'}, {status: 500}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', lastVerifiedAt: null, accessToken: row.accessToken});
  });

  it('pinterest verify throws TokenExpiredException on a bare 401', async () => {
    const row = await createPinterest();
    const fetch = stubFetch(url => url.pathname === TOKEN_PATH
      ? Response.json({error: 'invalid_grant'}, {status: 400})
      : Response.json({message: 'Unauthorized'}, {status: 401}));
    await maintenance();
    // The 401 is checked again with a renewed token before the grant is declared gone; here the renewal is refused too.
    expect(paths(fetch)).toEqual([ACCOUNT_PATH, TOKEN_PATH]);
    expect(await getAccount(row.id)).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED'});
  });

  it('a rejected token that a renewal revives connects again', async () => {
    const row = await createPinterest();
    let rejected = true;
    const fetch = stubFetch(url => {
      if (url.pathname === TOKEN_PATH) { rejected = false; return Response.json({access_token: 'pin-new', refresh_token: 'pin-new-refresh', expires_in: 2592000}); }
      return rejected ? Response.json({message: 'Unauthorized'}, {status: 401}) : Response.json({username: 'pinner'});
    });
    await maintenance();
    expect(paths(fetch)).toEqual([ACCOUNT_PATH, TOKEN_PATH, ACCOUNT_PATH]);
    const updated = await getAccount(row.id);
    expect(decryptSocialToken(updated.accessToken!, config.tokenEncryptionKey)).toBe('pin-new');
    expect(updated).toMatchObject({status: 'CONNECTED', lastVerifiedAt: new Date(NOW)});
  });

  it('a rejected token whose renewal fails transiently keeps the connection', async () => {
    const row = await createPinterest();
    stubFetch(url => url.pathname === TOKEN_PATH ? new Response('busy', {status: 503}) : Response.json({}, {status: 401}));
    await maintenance();
    expect(await getAccount(row.id)).toMatchObject({status: 'CONNECTED', accessToken: row.accessToken, lastVerifiedAt: null});
  });

  it('a network failure during verification keeps the connection', async () => {
    const row = await createPinterest();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await maintenance();
    expect((await getAccount(row.id)).status).toBe('CONNECTED');
  });

  it('a successful token refresh never promotes a lost connection back to connected, and does not call Pinterest for it', async () => {
    const lost = await createPinterest({status: 'TOKEN_EXPIRED', platformUserId: 'pin-78', tokenExpiresAt: new Date(NOW - HOUR)});
    const gone = await createPinterest({status: 'DISCONNECTED', accessToken: null, refreshToken: null, platformUserId: 'pin-79', tokenExpiresAt: null});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect((await getAccount(lost.id)).status).toBe('TOKEN_EXPIRED');
    expect((await getAccount(gone.id)).status).toBe('DISCONNECTED');
  });

  it('does nothing for Pinterest when the network is disabled or unconfigured', async () => {
    vi.stubEnv('PINTEREST_ENABLED', 'false');
    const row = await createPinterest({tokenExpiresAt: new Date(NOW - HOUR)});
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch).not.toHaveBeenCalled();
    expect((await getAccount(row.id)).lastVerifiedAt).toBeNull();
  });

  it('does not subscribe Pinterest accounts to Instagram webhooks', async () => {
    const row = await createPinterest();
    const fetch = stubFetch(refreshOk());
    await maintenance();
    expect(fetch.mock.calls.every(([url]) => !String(url).includes('subscribed_apps'))).toBe(true);
    expect((await getAccount(row.id)).webhookSubscribed).toBe(false);
  });
});
