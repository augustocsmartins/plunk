import {afterEach, describe, expect, it, vi} from 'vitest';

import {InstagramFacebookOAuth} from '../InstagramFacebookOAuth.js';

const config = {appId: 'client', appSecret: 'secret', graphApiVersion: 'v25.0', redirectUri: 'https://app.example/callback'};
const scopes = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'business_management'];
const page = (id: string, token?: string) => ({id, name: 'Page ' + id, ...(token ? {access_token: token} : {})});

afterEach(() => vi.unstubAllGlobals());

function setup(edges: Record<string, Response | Response[]>, declinedBusiness = false) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string | Request) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/v25.0/', '');
    calls.push(url.href);
    if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
    if (path === 'me') return Response.json({id: 'user'});
    if (path === 'me/permissions') return Response.json({data: scopes.map(permission => ({
      permission, status: declinedBusiness && permission === 'business_management' ? 'declined' : 'granted',
    }))});
    const response = edges[path];
    return (Array.isArray(response) ? response.shift() : response)?.clone() ?? Response.json({data: []});
  }));
  return {oauth: new InstagramFacebookOAuth(config, true), calls};
}

describe('Facebook managed pages', () => {
  it.each([
    ['direct token wins', page('1', 'direct'), page('1', 'portfolio'), 'direct'],
    ['portfolio token replaces a missing token', page('1'), page('1', 'portfolio'), 'portfolio'],
  ])('merges duplicate Pages: %s', async (_name, direct, portfolio, token) => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [direct]}),
      'me/businesses': Response.json({data: [{id: 'business'}]}),
      'business/owned_pages': Response.json({data: [portfolio]}),
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '1', accessToken: token}]);
  });

  it('does not read portfolios after business management is declined', async () => {
    const {oauth, calls} = setup({'me/accounts': Response.json({data: [page('1', 'direct')]})}, true);
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '1'}]);
    expect(calls.some(url => url.includes('/me/businesses'))).toBe(false);
  });

  it.each([4, 200])('reports an incomplete walk when the portfolio index rejects with code %s', async code => {
    const {oauth} = setup({'me/accounts': Response.json({data: []}), 'me/businesses': Response.json({error: {code}}, {status: 400})});
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'pages_read_incomplete'});
  });

  it.each([
    [200, 'no_pages'],
    [32, 'pages_read_incomplete'],
  ])('classifies a failed portfolio edge with code %s', async (code, reason) => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: []}), 'me/businesses': Response.json({data: [{id: 'business'}]}),
      'business/owned_pages': Response.json({error: {code}}, {status: 400}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason});
  });

  it('retains a portfolio Page when its continuation fails', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: []}), 'me/businesses': Response.json({data: [{id: 'business'}]}),
      'business/owned_pages': [
        Response.json({data: [page('1', 'portfolio')], paging: {next: 'https://graph.facebook.com/v25.0/business/owned_pages?after=next'}}),
        Response.json({error: {code: 4}}, {status: 500}),
      ],
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '1', accessToken: 'portfolio'}]);
  });

  it('reports an incomplete walk if a failed continuation leaves no publishable Page', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: []}), 'me/businesses': Response.json({data: [{id: 'business'}]}),
      'business/owned_pages': [
        Response.json({data: [page('1')], paging: {next: 'https://graph.facebook.com/v25.0/business/owned_pages?after=next'}}),
        Response.json({}, {status: 500}),
      ],
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'pages_read_incomplete'});
  });

  it('reports an incomplete portfolio index when it has a continuation and no usable Pages', async () => {
    const {oauth, calls} = setup({
      'me/accounts': Response.json({data: []}),
      'me/businesses': Response.json({data: [{id: 'business'}], paging: {next: 'https://graph.facebook.com/v25.0/me/businesses?after=next'}}),
      'business/owned_pages': Response.json({data: [page('2')]}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'pages_read_incomplete'});
    expect(calls.filter(url => new URL(url).pathname.endsWith('/me/businesses'))).toHaveLength(1);
  });

  it('collects pages across portfolios and paginated edges while skipping invalid portfolio IDs', async () => {
    const {oauth, calls} = setup({
      'me/accounts': Response.json({data: []}),
      'me/businesses': Response.json({data: [{}, {id: 'first'}, {id: 'second'}]}),
      'first/owned_pages': [
        Response.json({data: [page('1', 'one')], paging: {next: 'https://graph.facebook.com/v25.0/first/owned_pages?after=next'}}),
        Response.json({data: [page('2', 'two')]}),
      ],
      'second/client_pages': Response.json({data: [page('3', 'three')]}),
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([
      {platformUserId: '1', accessToken: 'one'}, {platformUserId: '2', accessToken: 'two'}, {platformUserId: '3', accessToken: 'three'},
    ]);
    expect(calls.some(url => new URL(url).pathname.endsWith('/undefined/owned_pages'))).toBe(false);
    expect(calls.filter(url => new URL(url).pathname.endsWith('/first/owned_pages'))).toHaveLength(2);
  });

  it('stops the direct Page walk at its deadline before requesting a continuation', async () => {
    const controller = new AbortController();
    controller.abort();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    try {
      const {oauth, calls} = setup({'me/accounts': Response.json({data: [page('1', 'token')], paging: {
        next: 'https://graph.facebook.com/v25.0/me/accounts?after=next',
      }})});
      await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
      expect(calls.filter(url => new URL(url).pathname.endsWith('/me/accounts'))).toHaveLength(1);
    } finally {
      timeout.mockRestore();
    }
  });

  it('stops at the deadline while retaining a direct Page', async () => {
    const controller = new AbortController();
    controller.abort();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    try {
      const {oauth, calls} = setup({
        'me/accounts': Response.json({data: [page('1', 'direct')]}),
        'me/businesses': Response.json({data: [{id: 'business'}]}),
        'business/owned_pages': Response.json({data: [page('2', 'owned')]}),
      });
      await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '1'}]);
      expect(calls.some(url => new URL(url).pathname.endsWith('/business/owned_pages'))).toBe(false);
    } finally {
      timeout.mockRestore();
    }
  });

  it('reads portfolio edges concurrently in rounds of at most twenty', async () => {
    const pending: Array<() => void> = [];
    let started = 0;
    let active = 0;
    let maximum = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string | Request) => {
      const path = new URL(String(input)).pathname.replace('/v25.0/', '');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user'});
      if (path === 'me/permissions') return Response.json({data: scopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/accounts') return Response.json({data: [page('1', 'direct')]});
      if (path === 'me/businesses') return Response.json({data: Array.from({length: 15}, (_, index) => ({id: 'biz' + index}))});
      if (path.endsWith('_pages')) {
        started++;
        maximum = Math.max(maximum, ++active);
        await new Promise<void>(resolve => pending.push(resolve));
        active--;
        return Response.json({data: []});
      }
      throw new Error('Unexpected Graph request: ' + path);
    }));
    const discovery = new InstagramFacebookOAuth(config, true).discover('code');
    for (const count of [20, 30]) {
      await vi.waitFor(() => expect(started).toBe(count));
      for (const release of pending.splice(0)) release();
    }
    await expect(discovery).resolves.toMatchObject([{platformUserId: '1'}]);
    expect(maximum).toBe(20);
  });

  it('keeps Pages from every round of portfolio edges', async () => {
    const businesses = Array.from({length: 26}, (_, i) => ({id: String(i + 1)}));
    const edges: Record<string, Response> = {'me/businesses': Response.json({data: businesses})};
    for (const business of businesses) edges[business.id + '/owned_pages'] = Response.json({data: [page(business.id, 'token-' + business.id)]});
    const {oauth} = setup(edges);
    const accounts = await oauth.discover('code');
    expect(accounts).toHaveLength(26);
    expect(accounts.map(account => account.platformUserId)).toContain('26');
  });

  it('shares the continuation budget across portfolio edges', async () => {
    const responses = (edge: string) => Array.from({length: 30}, (_, index) => Response.json({
      data: index === 0 ? [page(edge, edge + '-token')] : [],
      paging: {next: 'https://graph.facebook.com/v25.0/business/' + edge + '?after=' + index},
    }));
    const {oauth, calls} = setup({
      'me/accounts': Response.json({data: []}), 'me/businesses': Response.json({data: [{id: 'business'}]}),
      'business/owned_pages': responses('owned_pages'), 'business/client_pages': responses('client_pages'),
    });
    await expect(oauth.discover('code')).resolves.toHaveLength(2);
    const reads = calls.filter(url => /\/business\/(owned_pages|client_pages)/.test(new URL(url).pathname));
    expect(reads).toHaveLength(27);
  });

  it('retains a direct Page when listing portfolios fails', async () => {
    const {oauth} = setup({'me/accounts': Response.json({data: [page('1', 'direct')]}), 'me/businesses': Response.json({}, {status: 500})});
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '1', accessToken: 'direct'}]);
  });

  it('reads the portfolio index only once even when it has a continuation', async () => {
    const {oauth, calls} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': Response.json({data: [{id: 'business'}], paging: {next: 'https://graph.facebook.com/v25.0/me/businesses?after=next'}}),
      'business/owned_pages': Response.json({data: [page('2', 'portfolio')]}),
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '1'}, {platformUserId: '2'}]);
    expect(calls.filter(url => new URL(url).pathname.endsWith('/me/businesses'))).toHaveLength(1);
  });

  it('stops an off-host portfolio continuation without sending its token', async () => {
    const {oauth, calls} = setup({
      'me/accounts': Response.json({data: []}), 'me/businesses': Response.json({data: [{id: 'business'}]}),
      'business/owned_pages': Response.json({data: [page('1', 'portfolio')], paging: {next: 'https://evil.example/next'}}),
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '1', accessToken: 'portfolio'}]);
    expect(calls.every(url => new URL(url).hostname === 'graph.facebook.com')).toBe(true);
    expect(calls.filter(url => new URL(url).pathname.endsWith('/business/owned_pages'))).toHaveLength(1);
  });
});
