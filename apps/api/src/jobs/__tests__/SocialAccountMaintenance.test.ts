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
