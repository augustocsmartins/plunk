import {describe, expect, it, vi} from 'vitest';

import {getSocialCapabilities} from '../SocialAdapter.js';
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
  it('does not offer or attempt Instagram token renewal for a Facebook Page token', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const adapter = new InstagramAdapter(config, {fetch, facebookPageId: '123'});
    expect(getSocialCapabilities(adapter, []).refresh).toBe(false);
    await expect(adapter.refreshToken('page-token')).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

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
    expect(graphUrl.searchParams.get('fields')?.split(',')).toEqual(expect.arrayContaining(['id', 'user_id', 'username']));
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

  it('uses the username as the display name when the Instagram profile has no name', async () => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(Response.json({id: '12345', user_id: '67890', username: 'testuser'}));

    await expect(adapter.verifyConnection('token-1')).resolves.toMatchObject({
      platformUserId: '67890',
      username: 'testuser',
      displayName: 'testuser',
      avatarUrl: null,
      meta: {appScopedId: '12345'},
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

  it('subscribes to the four Instagram webhook fields using the professional ID on the versioned Graph API', async () => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(Response.json({success: true}));

    await adapter.subscribeWebhooks(profile.user_id, 'long-token');

    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(`https://graph.instagram.com/v25.0/${profile.user_id}/subscribed_apps`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer long-token');
    expect(JSON.parse(String(init?.body))).toEqual({
      subscribed_fields: ['comments', 'messages', 'messaging_postbacks', 'messaging_seen'],
    });
  });

  it.each([
    [429, {code: 190}, 'RATE_LIMITED'],
    [503, {code: 190}, 'UPSTREAM_UNAVAILABLE'],
    [400, {code: 1}, 'UPSTREAM_UNAVAILABLE'],
    [400, {code: 4}, 'RATE_LIMITED'],
    [400, {code: 17}, 'RATE_LIMITED'],
    [400, {code: 32}, 'RATE_LIMITED'],
    [400, {code: 80001}, 'RATE_LIMITED'],
    [400, {code: 80002}, 'RATE_LIMITED'],
    [400, {code: 2}, 'UPSTREAM_UNAVAILABLE'],
    [400, {code: 190, is_transient: true}, 'UPSTREAM_UNAVAILABLE'],
    [400, {code: 190}, 'TOKEN_REJECTED'],
    [400, {code: 100}, 'REQUEST_REJECTED'],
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

  it.each([{code: 190, is_transient: true}, {code: 100}])('treats a confirmed page verification rejection as an expired token: %j', async error => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({error}, {status: 400}));
    const adapter = new InstagramAdapter(config, {fetch, facebookPageId: '123'});
    await expect(adapter.verifyConnection('page-token')).rejects.toMatchObject({code: 'TOKEN_REJECTED'});
  });

  it.each([1, 2, 4, 17, 32, 80001, 80002])('keeps a page token valid on transient Graph code %s', async code => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({error: {code}}, {status: 400}));
    const adapter = new InstagramAdapter(config, {fetch, facebookPageId: '123'});
    await expect(adapter.verifyConnection('page-token')).rejects.toMatchObject({code: expect.stringMatching(/^(RATE_LIMITED|UPSTREAM_UNAVAILABLE)$/)});
  });

  it.each([{}, [], {data: {id: '123'}}])('treats a parseable page verification 4xx as a rejection: %j', async body => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(body, {status: 400}));
    const adapter = new InstagramAdapter(config, {fetch, facebookPageId: '123'});
    await expect(adapter.verifyConnection('page-token')).rejects.toMatchObject({code: 'TOKEN_REJECTED'});
  });

  it('treats an unparseable refresh failure as unavailable instead of a dead token', async () => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(new Response('<html>blocked</html>', {status: 400}));
    await expect(adapter.refreshToken('secret-token')).rejects.toMatchObject({code: 'UPSTREAM_UNAVAILABLE'});
  });

  it('treats an unparseable verification failure as unavailable', async () => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(new Response('<html>blocked</html>', {status: 400}));

    await expect(adapter.verifyConnection('secret-token')).rejects.toMatchObject({code: 'UPSTREAM_UNAVAILABLE'});
  });

  it.each([{}, {data: {id: '123'}}])('treats a parsed 4xx body without an error as a rejection: %j', async body => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(Response.json(body, {status: 400}));

    await expect(adapter.verifyConnection('secret-token')).rejects.toMatchObject({code: 'REQUEST_REJECTED'});
  });
});

describe('Instagram workflow Graph calls', () => {
  const token = 'secret-token';
  const account = profile.user_id;
  const comment = '18000000000000001';
  const recipient = '18000000000000002';
  const link = {label: 'Abrir', url: 'https://example.com/link'};

  it('uses comment_id for a private reply and id for an IGSID DM', async () => {
    const {adapter, fetch} = setup();
    fetch.mockImplementation(async () => new Response(`{"recipient_id":${recipient},"message_id":"m_1"}`));

    const result = {recipient_id: recipient, message_id: 'm_1'};
    await expect(adapter.sendPrivateReply(token, account, comment, {text: 'Hi'})).resolves.toEqual(result);
    await expect(adapter.sendDirectMessage(token, account, recipient, {text: 'Hi'})).resolves.toEqual(result);

    for (const [index, target] of [{comment_id: comment}, {id: recipient}].entries()) {
      const [url, init] = fetch.mock.calls[index]!;
      expect(String(url)).toBe(`https://graph.instagram.com/v25.0/${account}/messages`);
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
      expect(JSON.parse(String(init?.body))).toEqual({recipient: target, message: {text: 'Hi'}});
    }
  });

  it('sends postback and link button templates and a public comment reply', async () => {
    const {adapter, fetch} = setup();
    fetch
      .mockResolvedValueOnce(Response.json({recipient_id: recipient, message_id: 'm_1'}))
      .mockResolvedValueOnce(Response.json({recipient_id: recipient, message_id: 'm_2'}))
      .mockResolvedValueOnce(Response.json({id: '18000000000000003'}));

    await adapter.sendPrivateReply(token, account, comment, {text: 'Hi', button: {label: 'Show', payload: 'open:1'}});
    await adapter.sendDirectMessage(token, account, recipient, {text: 'Hi', links: [link]});
    await expect(adapter.sendCommentReply(token, comment, 'Done')).resolves.toEqual({id: '18000000000000003'});

    const template = (buttons: unknown[]) => ({
      attachment: {type: 'template', payload: {template_type: 'button', text: 'Hi', buttons}},
    });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      recipient: {comment_id: comment},
      message: template([{type: 'postback', title: 'Show', payload: 'open:1'}]),
    });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
      recipient: {id: recipient},
      message: template([{type: 'web_url', title: 'Abrir', url: link.url}]),
    });
    expect(String(fetch.mock.calls[2]?.[0])).toBe(`https://graph.instagram.com/v25.0/${comment}/replies`);
    expect(JSON.parse(String(fetch.mock.calls[2]?.[1]?.body))).toEqual({message: 'Done'});
  });

  it('reads cursors from the outer page and rebuilds requests on the trusted Graph host', async () => {
    const {adapter, fetch} = setup();
    fetch
      .mockResolvedValueOnce(
        Response.json({
          data: [{id: '1', media_type: 'VIDEO', media_product_type: 'REELS', timestamp: '2026-11-29T00:00:00Z'}],
          paging: {next: 'https://untrusted.example/?access_token=secret', cursors: {after: 'page+/='}},
        }),
      )
      .mockResolvedValueOnce(Response.json({data: [], paging: {cursors: {after: 'last'}}}));

    const first = await adapter.listMedia(token, account, {limit: 2});
    expect(first.data[0]).toMatchObject({id: '1', media_product_type: 'REELS'});
    expect(first.nextCursor).toBe('page+/=');
    await expect(adapter.listMedia(token, account, {after: first.nextCursor!})).resolves.toEqual({
      data: [],
      nextCursor: null,
    });
    const [url, init] = fetch.mock.calls[1]!;
    const next = new URL(String(url));
    expect(next.origin + next.pathname).toBe(`https://graph.instagram.com/v25.0/${account}/media`);
    expect(next.searchParams.get('after')).toBe('page+/=');
    expect(next.searchParams.has('access_token')).toBe(false);
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
  });

  it('requests comment authors and replies, and reads conversations with recent messages', async () => {
    const {adapter, fetch} = setup();
    fetch
      .mockResolvedValueOnce(
        Response.json({data: [{id: comment, from: {id: recipient}, replies: {data: [{id: '9'}]}}]}),
      )
      .mockResolvedValueOnce(Response.json({data: [{id: 't_1', messages: {data: [{id: 'm_1'}]}}]}))
      .mockResolvedValueOnce(
        Response.json({id: 't_1', participants: {data: [{id: recipient}]}, messages: {data: [{id: 'm_1'}]}}),
      );

    await expect(adapter.listComments(token, account)).resolves.toMatchObject({data: [{id: comment}]});
    await expect(adapter.listConversations(token, account)).resolves.toMatchObject({data: [{id: 't_1'}]});
    await expect(adapter.getConversation(token, 't_1')).resolves.toMatchObject({messages: {data: [{id: 'm_1'}]}});

    const [comments, conversations, messages] = fetch.mock.calls.map(([url]) => new URL(String(url)));
    expect(comments?.pathname).toBe(`/v25.0/${account}/comments`);
    expect(comments?.searchParams.get('fields')).toContain('replies{from}');
    expect(comments?.searchParams.get('order')).toBe('reverse_chronological');
    expect(conversations?.searchParams.get('platform')).toBe('instagram');
    expect(messages?.searchParams.get('fields')).toContain('messages.limit(20)');
  });

  it('isolates a conversation whose Graph expansion fails without consuming the next cursor', async () => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(Response.json({error: {code: 1}}, {status: 400})).mockResolvedValueOnce(
      Response.json({
        data: [{id: 't_1'}],
        paging: {next: 'https://graph.instagram.com/next', cursors: {after: 'next'}},
      }),
    );

    await expect(adapter.listConversations(token, account, {limit: 1, after: 'previous'})).resolves.toEqual({
      data: [{id: 't_1', detailsUnavailable: true}],
      nextCursor: 'next',
    });
    const url = new URL(String(fetch.mock.calls[1]?.[0]));
    expect(url.searchParams.get('fields')).toBe('id,updated_time');
    expect(url.searchParams.get('after')).toBe('previous');
  });

  it.each([
    [true, true],
    [false, false],
    [undefined, 'unknown'],
  ])('maps follow status %s to %s', async (value, expected) => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(Response.json({username: 'viewer', is_user_follow_business: value}));
    await expect(adapter.getUserFollowStatus(token, recipient)).resolves.toBe(expected);
  });

  it('validates the canonical account and app-scoped alias against the same verified profile', async () => {
    const {adapter, fetch} = setup();
    fetch.mockImplementation(async () => Response.json(profile));
    await expect(
      adapter.verifyConnection(token, {platformUserId: account, appScopedId: profile.id}),
    ).resolves.toMatchObject({
      platformUserId: account,
    });
    await expect(adapter.verifyConnection(token, {platformUserId: profile.id})).rejects.toMatchObject({
      code: 'IDENTITY_MISMATCH',
    });
    await expect(
      adapter.verifyConnection(token, {platformUserId: account, appScopedId: account}),
    ).rejects.toMatchObject({
      code: 'IDENTITY_MISMATCH',
    });
  });

  it.each([
    [{error: {code: 100, message: 'Invalid button template'}}, 400, 'TEMPLATE_REJECTED'],
    [{error: {code: 10, message: 'outside of allowed window'}}, 400, 'WINDOW_EXPIRED'],
    [{error: {code: 100, error_subcode: 2534001}}, 400, 'THREAD_REFUSED'],
    [
      {error: {code: 100, error_subcode: 2534025, message: 'invalid for a private reply'}},
      400,
      'PRIVATE_REPLY_NOT_ELIGIBLE',
    ],
    [{error: {code: 368}}, 400, 'RATE_LIMITED'],
    [{error: {code: 190}}, 400, 'TOKEN_REJECTED'],
    [{error: {code: 551}}, 400, 'REQUEST_REJECTED'],
    [{error: {code: 1, message: 'Invalid button template'}}, 400, 'DELIVERY_UNCONFIRMED'],
    [{error: {code: 3}}, 403, 'DELIVERY_UNCONFIRMED'],
    [{error: {code: 100}}, 503, 'DELIVERY_UNCONFIRMED'],
    [{recipient_id: recipient}, 200, 'DELIVERY_UNCONFIRMED'],
    [{recipient_id: 'other-user', message_id: 'm_1'}, 200, 'DELIVERY_UNCONFIRMED'],
  ] as const)('classifies send result %j (HTTP %s) as %s', async (body, status, code) => {
    const {adapter, fetch} = setup();
    fetch.mockResolvedValueOnce(Response.json(body, {status}));
    await expect(
      adapter.sendDirectMessage(token, account, recipient, {text: 'Hi', links: [link]}),
    ).rejects.toMatchObject({
      code,
      message: code,
    });
  });

  it('treats an incomplete public reply and a timed-out private reply as unconfirmed', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({success: true}))
      .mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error(token)), {once: true});
          }),
      );
    const adapter = new InstagramAdapter(config, {fetch, timeoutMs: 10});

    await expect(adapter.sendCommentReply(token, comment, 'Hi')).rejects.toMatchObject({code: 'DELIVERY_UNCONFIRMED'});
    await expect(adapter.sendPrivateReply(token, account, comment, {text: 'Hi'})).rejects.toMatchObject({
      code: 'DELIVERY_UNCONFIRMED',
      message: 'DELIVERY_UNCONFIRMED',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
