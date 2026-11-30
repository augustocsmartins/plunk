import {describe, expect, it, vi} from 'vitest';

import {InstagramAdapter, InstagramAdapterError} from '../InstagramAdapter.js';

const config = {
  appId: '123456789',
  appSecret: 'instagram-secret',
  graphApiVersion: 'v25.0',
  redirectUri: 'https://forge-2.versaware.com.br/api/instagram/callback',
};

const profile = {
  id: '17841400000001235',
  user_id: '17841400000001234',
  username: 'example',
  account_type: 'BUSINESS',
  name: 'Example',
  profile_picture_url: 'https://example.com/avatar.jpg',
};

const scopes = [
  'instagram_business_basic',
  'instagram_business_content_publish',
  'instagram_business_manage_comments',
  'instagram_business_manage_messages',
  'instagram_business_manage_insights',
];

function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const adapter = new InstagramAdapter(config, {fetch});
  return {adapter, fetch};
}

describe('InstagramAdapter', () => {
  it('authorizes direct Instagram Login with all five scopes', () => {
    const {adapter} = setup();
    const url = new URL(adapter.getAuthorizationUrl('nonce+/'));

    expect(url.origin + url.pathname).toBe('https://www.instagram.com/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: config.appId,
      redirect_uri: config.redirectUri,
      response_type: 'code',
      scope: scopes.join(','),
      state: 'nonce+/',
      enable_fb_login: '0',
      force_reauth: 'true',
    });
  });

  it.each([
    [{access_token: 'short-token', permissions: [scopes[0], scopes[3]]}],
    [{data: [{access_token: 'short-token', permissions: `${scopes[0]}, ${scopes[3]}`}]}],
  ])('exchanges the code and returns the professional identity and granted scopes', async shortResponse => {
    const {adapter, fetch} = setup();
    fetch
      .mockResolvedValueOnce(Response.json(shortResponse))
      .mockResolvedValueOnce(Response.json({access_token: 'long-token', expires_in: 3600}))
      .mockResolvedValueOnce(Response.json(profile));
    const start = Date.now();

    const result = await adapter.completeConnection('authorization-code');

    expect(fetch).toHaveBeenCalledTimes(3);
    const [shortUrl, shortInit] = fetch.mock.calls[0]!;
    expect(String(shortUrl)).toBe('https://api.instagram.com/oauth/access_token');
    expect(shortInit?.method).toBe('POST');
    expect(shortInit?.body).toBeInstanceOf(FormData);
    expect(Object.fromEntries(shortInit?.body as FormData)).toEqual({
      client_id: config.appId,
      client_secret: config.appSecret,
      grant_type: 'authorization_code',
      redirect_uri: config.redirectUri,
      code: 'authorization-code',
    });

    const exchangeUrl = new URL(String(fetch.mock.calls[1]?.[0]));
    expect(exchangeUrl.origin + exchangeUrl.pathname).toBe('https://graph.instagram.com/access_token');
    expect(Object.fromEntries(exchangeUrl.searchParams)).toEqual({
      grant_type: 'ig_exchange_token',
      client_id: config.appId,
      client_secret: config.appSecret,
      access_token: 'short-token',
    });

    const [profileUrl] = fetch.mock.calls[2]!;
    const graphUrl = new URL(String(profileUrl));
    expect(graphUrl.origin + graphUrl.pathname).toBe('https://graph.instagram.com/v25.0/me');
    expect(graphUrl.searchParams.get('fields')).toContain('id,user_id');
    expect(graphUrl.searchParams.get('access_token')).toBe('long-token');

    expect(result).toEqual({
      platformUserId: profile.user_id,
      username: profile.username,
      displayName: profile.name,
      avatarUrl: profile.profile_picture_url,
      meta: {appScopedId: profile.id},
      accessToken: 'long-token',
      refreshToken: null,
      tokenExpiresAt: expect.any(Date),
      scopes: [scopes[0], scopes[3]],
    });
    expect(result.tokenExpiresAt!.getTime()).toBeGreaterThanOrEqual(start + 3600_000);
    expect(result.tokenExpiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + 3600_000);
  });

  it('preserves the original digits of numeric IDs beyond JavaScript’s safe integer range', async () => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(new Response(`{"id":${profile.id},"user_id":${profile.user_id},"username":"example"}`));

    await expect(adapter.verifyConnection('long-token')).resolves.toMatchObject({
      platformUserId: profile.user_id,
      meta: {appScopedId: profile.id},
    });
  });

  it('requires a professional user ID and keeps unreported permissions empty', async () => {
    const {adapter, fetch} = setup();
    fetch
      .mockResolvedValueOnce(Response.json({access_token: 'short-token'}))
      .mockResolvedValueOnce(Response.json({access_token: 'long-token'}))
      .mockResolvedValueOnce(Response.json(profile));
    await expect(adapter.completeConnection('code')).resolves.toMatchObject({scopes: []});

    fetch.mockResolvedValueOnce(Response.json({id: profile.id, username: profile.username}));
    await expect(adapter.verifyConnection('long-token')).rejects.toMatchObject({code: 'INVALID_RESPONSE'});
    fetch.mockResolvedValueOnce(Response.json({...profile, account_type: 'PERSONAL'}));
    await expect(adapter.verifyConnection('long-token')).rejects.toMatchObject({code: 'INVALID_RESPONSE'});
  });

  it.each([false, true])('rejects an absent token (long-lived exchange: %s)', async longLived => {
    const {adapter, fetch} = setup();
    if (longLived) {
      fetch.mockResolvedValueOnce(Response.json({access_token: 'short-token'}));
    }
    fetch.mockResolvedValueOnce(Response.json({}));

    await expect(adapter.completeConnection('code')).rejects.toMatchObject({code: 'INVALID_RESPONSE'});
    expect(fetch).toHaveBeenCalledTimes(longLived ? 2 : 1);
  });

  it('renews using the long-lived token and defaults to 60 days without expires_in', async () => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(Response.json({access_token: 'renewed-token'}));
    const ttl = 60 * 24 * 60 * 60 * 1000;
    const start = Date.now();

    const result = await adapter.refreshToken('long-token');

    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(url.origin + url.pathname).toBe('https://graph.instagram.com/refresh_access_token');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      grant_type: 'ig_refresh_token',
      access_token: 'long-token',
    });
    expect(result).toMatchObject({accessToken: 'renewed-token', refreshToken: null});
    expect(result.tokenExpiresAt!.getTime()).toBeGreaterThanOrEqual(start + ttl);
    expect(result.tokenExpiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + ttl);
  });

  it('subscribes to comments and messages using the professional ID on the versioned Graph API', async () => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(Response.json({success: true}));

    await adapter.subscribeWebhooks(profile.user_id, 'long-token');

    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(`https://graph.instagram.com/v25.0/${profile.user_id}/subscribed_apps`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer long-token');
    expect(JSON.parse(String(init?.body))).toEqual({subscribed_fields: ['comments', 'messages']});
  });

  it.each([
    [429, {code: 190}, 'RATE_LIMITED'],
    [503, {code: 190}, 'UPSTREAM_UNAVAILABLE'],
    [400, {code: 80002}, 'RATE_LIMITED'],
    [400, {code: 2}, 'UPSTREAM_UNAVAILABLE'],
    [400, {code: 190, is_transient: true}, 'UPSTREAM_UNAVAILABLE'],
    [400, {code: 190}, 'TOKEN_REJECTED'],
    [401, {}, 'TOKEN_REJECTED'],
    [403, {code: 10}, 'REQUEST_REJECTED'],
  ])('classifies HTTP %s without attaching the response body', async (status, error, code) => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(Response.json({error: {...error, message: 'credential-from-meta'}}, {status}));

    const call = adapter.verifyConnection('secret-token');
    await expect(call).rejects.toBeInstanceOf(InstagramAdapterError);
    await expect(call).rejects.toMatchObject({code, message: expect.not.stringContaining('credential-from-meta')});
  });

  it('bounds requests and reports timeout without exposing the URL or token', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('secret-token in URL')), {once: true});
        }),
    );
    const adapter = new InstagramAdapter(config, {fetch, timeoutMs: 10});

    await expect(adapter.refreshToken('secret-token')).rejects.toMatchObject({code: 'TIMEOUT', message: 'TIMEOUT'});
  });
});
