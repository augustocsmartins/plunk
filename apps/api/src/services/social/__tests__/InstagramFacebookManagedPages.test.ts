import {afterEach, describe, expect, it, vi} from 'vitest';

import {InstagramFacebookOAuth} from '../InstagramFacebookOAuth.js';

const config = {appId: 'client', appSecret: 'secret', graphApiVersion: 'v25.0', redirectUri: 'https://app.example/callback'};
const required = ['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish',
  'instagram_manage_comments', 'instagram_manage_messages', 'pages_manage_metadata'];
const page = (id: string, token?: string) => ({id, name: `Page ${id}`, ...(token && {access_token: token}), instagram_business_account: {id: `9${id}`}});

afterEach(() => vi.unstubAllGlobals());

describe('Instagram via Facebook managed pages', () => {
  function setup(edges: Record<string, Response | Response[]>, portfolio = true, declined: string[] = []) {
    const calls: string[] = [];
    const hosts: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string | Request) => {
      const url = new URL(String(input));
      const path = url.pathname.replace('/v25.0/', '');
      calls.push(path);
      hosts.push(url.hostname);
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: '1'});
      if (path === 'me/permissions') return Response.json({data: [...required, 'business_management'].map(permission => ({permission, status: declined.includes(permission) || (!portfolio && permission === 'business_management') ? 'declined' : 'granted'}))});
      if (/^9\d+$/.test(path) && !edges[path]) return Response.json({id: path, username: `user${path}`});
      const response = edges[path];
      return (Array.isArray(response) ? response.shift() : response)?.clone() ?? Response.json({data: []});
    }));
    return {oauth: new InstagramFacebookOAuth(config), calls, hosts};
  }

  it('keeps a managed page whose Graph ID is an opaque string', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [{id: 'page_1', name: 'Page', access_token: 'token', instagram_business_account: {id: '91'}}]}),
    }, false);
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '91', meta: {pageId: 'page_1'}}]);
  });

  it('keeps a linked Instagram account whose Graph ID is opaque', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [{id: 'page_1', name: 'Page', access_token: 'token', instagram_business_account: {id: 'ig_1'}}]}),
      'ig_1': Response.json({username: 'example'}),
    }, false);
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: 'ig_1', meta: {pageId: 'page_1'}}]);
  });

  it('reads pages from a portfolio with an opaque Graph ID', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: 'biz_1'}]}),
      'biz_1/owned_pages': Response.json({data: [page('1', 'owned')]}),
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '91', accessToken: 'owned'}]);
  });

  it('reads portfolio IDs containing a hyphen', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: 'biz-1'}]}),
      'biz-1/owned_pages': Response.json({data: [page('1', 'owned')]}),
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '91', accessToken: 'owned'}]);
  });

  it('reads numeric portfolio IDs as strings', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: 123}]}),
      '123/owned_pages': Response.json({data: [page('1', 'owned')]}),
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '91', accessToken: 'owned'}]);
  });

  it('limits the portfolio index to 100 without treating an oversized response as incomplete', async () => {
    const {oauth, calls} = setup({
      'me/businesses': Response.json({data: Array.from({length: 101}, (_, i) => ({id: `biz_${i}`}))}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'no_pages'});
    expect(calls).not.toContain('biz_100/owned_pages');
  });

  it('applies the portfolio limit after ignoring entries without an ID', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [...Array.from({length: 100}, () => ({})), {id: 'valid'}]}),
      'valid/owned_pages': Response.json({data: [page('1', 'token')]}),
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '91'}]);
  });

  it('finds pages in a business portfolio when me/accounts is empty', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: []}),
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({data: [page('1', 'owned')]}),
      '1/client_pages': Response.json({data: [page('2', 'client')]}),
    });
    expect((await oauth.discover('code')).map(account => account.platformUserId)).toEqual(['91', '92']);
  });

  it('describes all 45 eligible pages in bounded concurrent rounds', async () => {
    const pages = Array.from({length: 45}, (_, index) => page(String(index + 1), `token-${index + 1}`));
    const pending: Array<() => void> = [];
    let active = 0;
    let maxActive = 0;
    let lookups = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string | Request) => {
      const path = new URL(String(input)).pathname.replace('/v25.0/', '');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: '1'});
      if (path === 'me/permissions') return Response.json({data: required.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/accounts') return Response.json({data: pages});
      if (/^9\d+$/.test(path)) {
        lookups++;
        maxActive = Math.max(maxActive, ++active);
        await new Promise<void>(resolve => pending.push(resolve));
        active--;
        return Response.json({id: path, username: `user${path}`});
      }
      throw new Error(`Unexpected Graph request: ${path}`);
    }));

    const discovery = new InstagramFacebookOAuth(config).discover('code');
    for (const count of [20, 40, 45]) {
      await vi.waitFor(() => expect(lookups).toBe(count));
      for (const release of pending.splice(0)) release();
    }
    const accounts = await discovery;
    expect(accounts).toHaveLength(45);
    expect(new Set(accounts.map(account => account.platformUserId)).size).toBe(45);
    expect(maxActive).toBe(20);
  });

  it('keeps the direct page token when the same page appears in a portfolio', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({data: [page('1', 'portfolio')]}),
    });
    expect(await oauth.discover('code')).toMatchObject([{platformUserId: '91', accessToken: 'direct'}]);
  });

  it('prefers a portfolio token over a direct page without one', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1')]}),
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({data: [page('1', 'portfolio')]}),
    });
    expect(await oauth.discover('code')).toMatchObject([{platformUserId: '91', accessToken: 'portfolio'}]);
  });

  it('orders deduplicated pages by their first token-bearing occurrence', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1'), page('2', 'direct')]}),
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({data: [page('1', 'portfolio')]}),
    });
    expect((await oauth.discover('code')).map(account => account.platformUserId)).toEqual(['92', '91']);
  });

  it('keeps the first token-bearing page before filtering for Instagram', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [{id: '1', name: 'Direct', access_token: 'direct'}]}),
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({data: [page('1', 'portfolio')]}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'no_pages'});
  });

  it('keeps a token-bearing page even when its Instagram object has no id', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [{id: '1', access_token: 'direct', instagram_business_account: {}}]}),
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({data: [page('1', 'portfolio')]}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'no_pages'});
  });

  it('keeps distinct pages linked to the same Instagram account', async () => {
    const first = page('1', 'first-token');
    const second = {...page('2', 'second-token'), instagram_business_account: {id: '91'}};
    const {oauth} = setup({'me/accounts': Response.json({data: [first, second]})}, false);
    expect(await oauth.discover('code')).toMatchObject([
      {platformUserId: '91', accessToken: 'first-token', meta: {pageId: '1'}},
      {platformUserId: '91', accessToken: 'second-token', meta: {pageId: '2'}},
    ]);
  });

  it('reports missing page access when a linked page has an empty token', async () => {
    const {oauth} = setup({'me/accounts': Response.json({data: [{...page('1'), access_token: ''}]})}, false);
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'page_access'});
  });

  it('does not offer a page without a token', async () => {
    const {oauth} = setup({'me/accounts': Response.json({data: [page('1'), page('2', 'usable')]})}, false);
    expect(await oauth.discover('code')).toMatchObject([{platformUserId: '92', accessToken: 'usable'}]);
  });

  it('does not request portfolio edges without business_management', async () => {
    const {oauth, calls} = setup({'me/accounts': Response.json({data: [page('1', 'direct')]})}, false);
    await oauth.discover('code');
    expect(calls).not.toContain('me/businesses');
  });

  it('retains direct pages when the portfolio index is refused', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': Response.json({error: {code: 200}}, {status: 403}),
    });
    expect(await oauth.discover('code')).toMatchObject([{platformUserId: '91'}]);
  });

  it.each([200, 4])('reports an incomplete walk when the portfolio index rejects with code %s', async code => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': Response.json({error: {code}}, {status: code === 200 ? 403 : 400}),
    });
    // A direct page remains available, but an absent target could be in the failed portfolio.
    await expect(oauth.discover('code', async () => new Set())).rejects.toMatchObject({reason: 'incomplete'});
  });

  it('treats a refused portfolio edge as complete when no matching page remains', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/client_pages': Response.json({error: {code: 10}}, {status: 403}),
    });
    await expect(oauth.discover('code', async () => new Set())).resolves.toEqual([]);
  });

  it('retains pages from an accessible edge when another edge is refused', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({data: [page('1', 'owned')]}),
      '1/client_pages': Response.json({error: {code: 10}}, {status: 403}),
    });
    expect(await oauth.discover('code')).toMatchObject([{platformUserId: '91'}]);
  });

  it('reports an incomplete walk instead of no pages when the portfolio index fails', async () => {
    const {oauth} = setup({'me/businesses': Response.json({error: {code: 4}}, {status: 400})});
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
  });


  it.each([4, 32, 80001, 80002])('keeps direct pages but marks a throttled portfolio edge incomplete: %s', async code => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': Response.json({data: [{id: 'biz'}]}),
      'biz/owned_pages': Response.json({error: {code}}, {status: 400}),
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '91'}]);
    await expect(oauth.discover('code', async () => new Set())).rejects.toMatchObject({reason: 'incomplete'});
  });

  it('keeps direct pages but marks an upstream portfolio index failure incomplete', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': Response.json({error: {message: 'upstream'}}, {status: 500}),
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '91'}]);
    await expect(oauth.discover('code', async () => new Set())).rejects.toMatchObject({reason: 'incomplete'});
  });

  it('marks a portfolio index with another page incomplete while retaining pages read', async () => {
    const {oauth, calls} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': Response.json({data: [{id: 'biz'}], paging: {next: 'https://graph.facebook.com/v25.0/me/businesses?after=next'}}),
      'biz/owned_pages': Response.json({data: [page('2', 'owned')]}),
    });
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '91'}, {platformUserId: '92'}]);
    await expect(oauth.discover('code', async () => new Set())).rejects.toMatchObject({reason: 'incomplete'});
    expect(calls.filter(path => path === 'me/businesses')).toHaveLength(2);
  });


  it('stops the portfolio walk at the deadline while retaining the direct page', async () => {
    const controller = new AbortController();
    controller.abort();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    try {
      const {oauth, calls} = setup({
        'me/accounts': Response.json({data: [page('1', 'direct')]}),
        'me/businesses': Response.json({data: [{id: 'biz'}]}),
        'biz/owned_pages': Response.json({data: [page('2', 'owned')]}),
      });
      await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '91'}]);
      expect(calls).not.toContain('biz/owned_pages');
      await expect(oauth.discover('code', async () => new Set())).rejects.toMatchObject({reason: 'incomplete'});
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
      if (path === 'me') return Response.json({id: '1'});
      if (path === 'me/permissions') return Response.json({data: [...required, 'business_management'].map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/accounts') return Response.json({data: [page('1', 'direct')]});
      if (path === 'me/businesses') return Response.json({data: Array.from({length: 15}, (_, index) => ({id: 'biz' + index}))});
      if (path.endsWith('_pages')) {
        started++;
        maximum = Math.max(maximum, ++active);
        await new Promise<void>(resolve => pending.push(resolve));
        active--;
        return Response.json({data: []});
      }
      if (path === '91') return Response.json({id: path, username: 'user91'});
      throw new Error('Unexpected request: ' + path);
    }));
    const discovery = new InstagramFacebookOAuth(config).discover('code');
    for (const count of [20, 30]) {
      await vi.waitFor(() => expect(started).toBe(count));
      for (const release of pending.splice(0)) release();
    }
    await expect(discovery).resolves.toMatchObject([{platformUserId: '91'}]);
    expect(maximum).toBe(20);
  });
  it('collects pages from multiple portfolios and every batch of edges', async () => {
    const businesses = Array.from({length: 26}, (_, i) => ({id: String(i + 1)}));
    const edges: Record<string, Response> = {'me/businesses': Response.json({data: businesses})};
    for (const business of businesses) edges[`${business.id}/owned_pages`] = Response.json({data: [page(business.id, `token-${business.id}`)]});
    const {oauth} = setup(edges);
    const accounts = await oauth.discover('code');
    expect(accounts).toHaveLength(26);
    expect(accounts.map(account => account.platformUserId)).toContain('926');
  });

  it('reads the portfolio index only once even when Meta supplies a continuation', async () => {
    const {oauth, calls} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': [
        Response.json({data: [{id: '2'}], paging: {next: 'https://graph.facebook.com/v25.0/me/businesses?after=next', cursors: {after: 'next'}}}),
        Response.json({data: [{id: '3'}]}),
      ],
      '2/owned_pages': Response.json({data: [page('2', 'portfolio')]}),
      '3/owned_pages': Response.json({data: [page('3', 'unread')]}),
    });
    expect((await oauth.discover('code')).map(account => account.platformUserId)).toEqual(['91', '92']);
    expect(calls.filter(path => path === 'me/businesses')).toHaveLength(1);
  });

  it('skips portfolio entries without a valid id', async () => {
    const {oauth, calls} = setup({
      'me/businesses': Response.json({data: [{name: 'missing'}, {id: '1'}]}),
      '1/owned_pages': Response.json({data: [page('1', 'owned')]}),
    });
    expect(await oauth.discover('code')).toMatchObject([{platformUserId: '91'}]);
    expect(calls.filter(path => path.endsWith('_pages'))).toEqual(['1/owned_pages', '1/client_pages']);
  });

  it('aborts when the direct page list fails', async () => {
    const {oauth, calls} = setup({'me/accounts': Response.json({error: {code: 4}}, {status: 400})});
    await expect(oauth.discover('code')).rejects.toMatchObject({code: 'RATE_LIMITED'});
    expect(calls).not.toContain('me/businesses');
  });

  it('reports missing page access when all linked pages lack tokens', async () => {
    const {oauth} = setup({'me/accounts': Response.json({data: [page('1')]})}, false);
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'page_access'});
  });

  it('reports no pages when both direct and portfolio lists are empty', async () => {
    const {oauth} = setup({});
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'no_pages'});
  });


  it.each([1, 2, 4, 17, 32, 80001, 80002])('reports an incomplete walk when a portfolio edge is throttled with code %s', async code => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({error: {code}}, {status: 400}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
  });

  it.each([341, 613])('treats Graph code %s as a confirmed portfolio edge refusal', async code => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({error: {code}}, {status: 400}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'no_pages'});
  });

  it.each([429, 500])('treats HTTP %s as transient even for Graph code 341', async status => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({error: {code: 341}}, {status}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
  });

  it('treats an unrecognized Graph code as a refusal even when marked transient', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({error: {code: 100, is_transient: true}}, {status: 400}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'no_pages'});
  });

  it('treats a parseable empty array error as a confirmed portfolio refusal', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json([], {status: 400}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'no_pages'});
  });

  it('treats a parseable 400 with no Graph code as a refusal', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({error: {is_transient: true}}, {status: 400}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'no_pages'});
  });

  it('reports no pages after a permanent refusal of a portfolio edge', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({error: {code: 10}}, {status: 403}),
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'no_pages'});
  });

  it('keeps direct pages when a portfolio edge is throttled', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': Response.json({error: {code: 4}}, {status: 400}),
    });
    expect(await oauth.discover('code')).toMatchObject([{platformUserId: '91'}]);
  });


  it('follows a paginated portfolio edge and keeps every page', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': [
        Response.json({data: [page('1', 'first')], paging: {next: 'https://graph.facebook.com/v25.0/1/owned_pages?after=next', cursors: {after: 'next'}}}),
        Response.json({data: [page('2', 'second')]}),
      ],
    });
    expect((await oauth.discover('code')).map(account => account.platformUserId)).toEqual(['91', '92']);
  });

  it('follows a repeated portfolio cursor within the shared continuation budget', async () => {
    const next = 'https://graph.facebook.com/v25.0/1/owned_pages?after=next';
    const {oauth, calls} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': [
        Response.json({data: [page('1', 'first')], paging: {next}}),
        Response.json({data: [page('2', 'second')], paging: {next}}),
        Response.json({data: [page('3', 'third')]}),
      ],
    });
    expect((await oauth.discover('code')).map(account => account.platformUserId)).toEqual(['91', '92', '93']);
    expect(calls.filter(path => path === '1/owned_pages')).toHaveLength(3);
  });

  it("shares the 25 continuation request budget across portfolio edges", async () => {
    const continuation = (edge: string) => Response.json({data: [], paging: {next: "https://graph.facebook.com/v25.0/1/" + edge + "?after=forever"}});
    const {oauth, calls} = setup({
      "me/businesses": Response.json({data: [{id: "1"}]}),
      "1/owned_pages": Array.from({length: 30}, () => continuation("owned_pages")),
      "1/client_pages": Array.from({length: 30}, () => continuation("client_pages")),
    });
    await expect(oauth.discover("code")).rejects.toMatchObject({reason: "incomplete"});
    expect(calls.filter(path => path === "1/owned_pages" || path === "1/client_pages")).toHaveLength(27);
  });

  it('stops an off-host portfolio cursor and keeps the page already read', async () => {
    const {oauth, calls, hosts} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': [
        Response.json({data: [page('1', 'first')], paging: {next: 'https://evil.example/owned_pages?after=next', cursors: {after: 'next'}}}),
        Response.json({data: [page('2', 'second')]}),
      ],
    });
    expect(await oauth.discover('code')).toMatchObject([{platformUserId: '91', accessToken: 'first'}]);
    expect(calls.filter(path => path === '1/owned_pages')).toHaveLength(1);
    expect(hosts.every(host => host === 'graph.facebook.com')).toBe(true);
  });

  it("marks an off-host portfolio continuation incomplete while keeping earlier pages", async () => {
    const {oauth, calls, hosts} = setup({
      "me/businesses": Response.json({data: [{id: "1"}]}),
      "1/owned_pages": Response.json({data: [page("1", "token")], paging: {next: "https://evil.example/next?access_token=secret"}}),
    });
    await expect(oauth.discover("code", async () => new Set())).rejects.toMatchObject({reason: "incomplete"});
    expect(calls.filter(path => path === "1/owned_pages")).toHaveLength(1);
    expect(hosts).not.toContain("evil.example");
  });

  it('reports incomplete when a continuation fails after an empty first edge page', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': [
        Response.json({data: [], paging: {next: 'https://graph.facebook.com/v25.0/1/owned_pages?after=next'}}),
        Response.json({error: {code: 10}}, {status: 403}),
      ],
    });
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
  });

  it('retains a direct page if a portfolio continuation fails', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': [
        Response.json({data: [page('2', 'first')], paging: {next: 'https://graph.facebook.com/v25.0/1/owned_pages?after=next', cursors: {after: 'next'}}}),
        Response.json({error: {code: 4}}, {status: 400}),
      ],
    });
    expect(await oauth.discover('code')).toEqual(expect.arrayContaining([expect.objectContaining({platformUserId: '91'})]));
  });

  it('retains pages already read from a portfolio edge when its continuation fails', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': [
        Response.json({data: [page('2', 'first')], paging: {next: 'https://graph.facebook.com/v25.0/1/owned_pages?after=next', cursors: {after: 'next'}}}),
        Response.json({error: {code: 4}}, {status: 400}),
      ],
    });
    expect(await oauth.discover('code')).toMatchObject([{platformUserId: '92', accessToken: 'first'}]);
  });

  it('reports an incomplete walk when a continuation fails after a retained page is filtered out', async () => {
    const {oauth} = setup({
      'me/businesses': Response.json({data: [{id: '1'}]}),
      '1/owned_pages': [
        Response.json({data: [page('2', 'first')], paging: {next: 'https://graph.facebook.com/v25.0/1/owned_pages?after=next'}}),
        Response.json({error: {code: 4}}, {status: 400}),
      ],
    });
    await expect(oauth.discover('code', async () => new Set())).rejects.toMatchObject({reason: 'incomplete'});
  });

  it('reports incomplete when no offered identity remains after an incomplete walk', async () => {
    const {oauth, calls} = setup({
      'me/accounts': Response.json({data: [page('1', 'direct')]}),
      'me/businesses': Response.json({error: {code: 4}}, {status: 400}),
    });
    await expect(oauth.discover('code', async () => new Set())).rejects.toMatchObject({reason: 'incomplete'});
    expect(calls).not.toContain('91');
  });

  it('does not look up profiles for pages that cannot be offered', async () => {
    const {oauth, calls} = setup({'me/accounts': Response.json({data: [
      page('1'), {id: '2', name: 'No Instagram', access_token: 'token'}, page('3', 'usable'),
    ]})}, false);
    expect(await oauth.discover('code')).toMatchObject([{platformUserId: '93'}]);
    expect(calls).not.toContain('91');
    expect(calls).toContain('93');
  });

  it('falls back to the username when the profile name is null', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1', 'token')]}),
      '91': Response.json({id: '91', username: 'handle', name: null}),
    }, false);
    expect(await oauth.discover('code')).toMatchObject([{username: 'handle', displayName: 'handle'}]);
  });

  it('keeps the page identity when the Instagram profile lookup fails', async () => {
    const {oauth} = setup({
      'me/accounts': Response.json({data: [page('1', 'token')]}),
      '91': Response.json({error: {code: 1}}, {status: 500}),
    }, false);
    expect(await oauth.discover('code')).toMatchObject([{
      platformUserId: '91', displayName: 'Page 1', accessToken: 'token', meta: {profileUnavailable: 'true'},
    }]);
  });


  it.each(['instagram_content_publish'])('refuses a login when required permission %s was declined', async permission => {
    const {oauth, calls} = setup({'me/accounts': Response.json({data: [page('1', 'token')]})}, false, [permission]);
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'missing_permission'});
    expect(calls).not.toContain('me/accounts');
  });

  it.each(['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_manage_comments', 'instagram_manage_messages', 'pages_manage_metadata'])('keeps a login when non-publishing scope %s was declined', async permission => {
    const {oauth} = setup({'me/accounts': Response.json({data: [page('1', 'token')]})}, false, [permission]);
    const accounts = await oauth.discover('code');
    expect(accounts[0]?.scopes).not.toContain(permission);
  });

  it('does not request portfolio pages when business management was declined', async () => {
    const {oauth, calls} = setup({'me/accounts': Response.json({data: [page('1', 'token')]})}, true, ['business_management']);
    const accounts = await oauth.discover('code');
    expect(accounts[0]?.scopes).not.toContain('business_management');
    expect(calls).not.toContain('me/businesses');
  });

});
