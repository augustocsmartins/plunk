import {afterEach, describe, expect, it, vi} from 'vitest';

import {InstagramFacebookOAuth} from '../InstagramFacebookOAuth.js';

const config = {
  appId: 'client',
  appSecret: 'secret',
  graphApiVersion: 'v25.0',
  redirectUri: 'https://app.example/callback',
};
const permissions = [
  'pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish',
  'instagram_manage_comments', 'instagram_manage_messages', 'pages_manage_metadata',
].map(permission => ({permission, status: 'granted'}));
const page = (id: string) => ({id, name: `Page ${id}`, access_token: `page-token-${id}`, instagram_business_account: {id: `9${id}`}});

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Instagram via Facebook page pagination', () => {
  function setup(responses: Array<Response | Error>) {
    const calls: URL[] = [];
    const fetch = vi.fn(async (input: URL | string | Request) => {
      const url = new URL(String(input));
      calls.push(url);
      const path = url.pathname.replace('/v25.0/', '');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: '1'});
      if (path === 'me/permissions') return Response.json({data: permissions});
      if (path === 'me/accounts') {
        const response = responses.shift();
        if (response instanceof Error) throw response;
        if (response) return response;
      }
      if (/^9\d+$/.test(path)) return Response.json({id: path, username: `user${path}`});
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal('fetch', fetch);
    return {oauth: new InstagramFacebookOAuth(config), calls};
  }

  const next = (cursor: string) => ({next: `https://graph.facebook.com/v25.0/me/accounts?after=${cursor}`, cursors: {after: cursor}});

  it('rejects a continuation that repeats the initial request without fetching it twice', async () => {
    const fields = 'id,name,access_token,instagram_business_account';
    const next = 'https://graph.facebook.com/v25.0/me/accounts?limit=100&fields=' + encodeURIComponent(fields);
    const {oauth, calls} = setup([Response.json({data: [page('1')], paging: {next}})]);
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
    expect(calls.filter(url => url.pathname.endsWith('/me/accounts'))).toHaveLength(1);
  });

  it('continues when Graph omits data on an empty page', async () => {
    const {oauth} = setup([
      Response.json({paging: next('cursor1')}),
      Response.json({data: [page('2')]}),
    ]);
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '92'}]);
  });

  it('stops the direct page walk at its deadline before requesting a continuation', async () => {
    const controller = new AbortController();
    controller.abort();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const {oauth, calls} = setup([
      Response.json({data: [page('1')], paging: next('cursor1')}),
      Response.json({data: [page('2')]}),
    ]);
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
    expect(calls.filter(url => url.pathname.endsWith('/me/accounts'))).toHaveLength(1);
  });

  it('returns the only page when there is no continuation', async () => {
    const {oauth, calls} = setup([Response.json({data: [page('1')]})]);
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '91'}]);
    const requests = calls.filter(url => url.pathname.endsWith('/me/accounts'));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.searchParams.get('limit')).toBe('100');
  });

  it('stops when paging.next is not a usable string', async () => {
    const {oauth, calls} = setup([
      Response.json({data: [page('1')], paging: {next: {broken: true}}}),
    ]);
    await expect(oauth.discover('code')).resolves.toMatchObject([{platformUserId: '91'}]);
    expect(calls.filter(url => url.pathname.endsWith('/me/accounts'))).toHaveLength(1);
  });

  it("stops when paging.next is blank whitespace", async () => {
    const {oauth, calls} = setup([Response.json({data: [page("1")], paging: {next: "   "}})]);
    await expect(oauth.discover("code")).resolves.toMatchObject([{platformUserId: "91"}]);
    expect(calls.filter(url => url.pathname.endsWith("/me/accounts"))).toHaveLength(1);
  });

  it("treats a null paging object as the end of the list", async () => {
    const {oauth} = setup([Response.json({data: [page("1")], paging: null})]);
    await expect(oauth.discover("code")).resolves.toMatchObject([{platformUserId: "91"}]);
  });

  it.each([false, true])('follows continuations even when the first page is empty: %s', async emptyFirst => {
    const {oauth, calls} = setup([
      Response.json({data: emptyFirst ? [] : [page('1')], paging: next('cursor1')}),
      Response.json({data: [page('2')], paging: next('cursor2')}),
      Response.json({data: [page('3')]}),
    ]);
    const accounts = await oauth.discover('code');
    expect(accounts.map(account => account.platformUserId)).toEqual(emptyFirst ? ['92', '93'] : ['91', '92', '93']);
    expect(calls.filter(url => url.pathname.endsWith('/me/accounts')).map(url => url.searchParams.get('after')))
      .toEqual([null, 'cursor1', 'cursor2']);
  });

  it('follows the continuation URL when Meta omits paging cursors', async () => {
    const {oauth, calls} = setup([
      Response.json({data: [page('1')], paging: {next: 'https://graph.facebook.com/v25.0/me/accounts?after=cursor1'}}),
      Response.json({data: [page('2')]}),
    ]);
    expect((await oauth.discover('code')).map(account => account.platformUserId)).toEqual(['91', '92']);
    expect(calls.filter(url => url.pathname.endsWith('/me/accounts')).map(url => url.searchParams.get('after')))
      .toEqual([null, 'cursor1']);
  });

  it('follows the complete Graph continuation URL including its token', async () => {
    const nextUrl = 'https://graph.facebook.com/v25.0/me/accounts?access_token=next-token&after=cursor1&limit=100';
    const {oauth, calls} = setup([Response.json({data: [page('1')], paging: {next: nextUrl}}), Response.json({data: [page('2')]})]);
    await oauth.discover('code');
    expect(calls.filter(url => url.pathname.endsWith('/me/accounts'))[1]?.href).toBe(nextUrl);
  });

  it('follows a same-host continuation without an after cursor', async () => {
    const {oauth, calls} = setup([
      Response.json({data: [page('1')], paging: {next: 'https://graph.facebook.com/v25.0/me/accounts?before=previous&limit=25'}}),
      Response.json({data: [page('2')]}),
    ]);
    expect((await oauth.discover('code')).map(account => account.platformUserId)).toEqual(['91', '92']);
    const requests = calls.filter(url => url.pathname.endsWith('/me/accounts'));
    expect(requests[1]?.searchParams.get('before')).toBe('previous');
  });

  it('skips pages without Instagram across paginated results', async () => {
    const {oauth, calls} = setup([
      Response.json({data: [{id: '1', name: 'No Instagram', access_token: 'page-token'}], paging: next('cursor1')}),
      Response.json({data: [page('2')]}),
    ]);
    expect(await oauth.discover('code')).toMatchObject([{platformUserId: '92'}]);
    expect(calls.filter(url => url.pathname.endsWith('/me/accounts'))).toHaveLength(2);
    expect(calls.some(url => url.pathname.endsWith('/91'))).toBe(false);
  });

  it.each([false, true])('rejects an HTTP failure on the first or later page: %s', async later => {
    const {oauth} = setup([
      ...(later ? [Response.json({data: [page('1')], paging: next('cursor1')})] : []),
      Response.json({error: {code: 4}}, {status: 400}),
    ]);
    await expect(oauth.discover('code')).rejects.toMatchObject({code: 'RATE_LIMITED'});
  });

  it.each([false, true])('rejects a connection failure on the first or later page: %s', async later => {
    const {oauth} = setup([
      ...(later ? [Response.json({data: [page('1')], paging: next('cursor1')})] : []),
      new Error('failure containing user-token'),
    ]);
    await expect(oauth.discover('code')).rejects.toMatchObject({code: 'NETWORK_ERROR', message: 'NETWORK_ERROR'});
  });

  it('rejects a repeated cursor instead of returning an incomplete list', async () => {
    const {oauth} = setup([
      Response.json({data: [page('1')], paging: next('cursor1')}),
      Response.json({data: [page('2')], paging: next('cursor1')}),
    ]);
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
  });

  it('rejects a cursor cycle without requesting the same page twice', async () => {
    const {oauth, calls} = setup([
      Response.json({data: [page('1')], paging: next('cursor1')}),
      Response.json({data: [page('2')], paging: next('cursor2')}),
      Response.json({data: [page('3')], paging: next('cursor1')}),
    ]);
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
    expect(calls.filter(url => url.pathname.endsWith('/me/accounts')).map(url => url.searchParams.get('after')))
      .toEqual([null, 'cursor1', 'cursor2']);
  });

  it('rejects an off-host continuation without sending it credentials', async () => {
    const {oauth, calls} = setup([
      Response.json({data: [page('1')], paging: {next: 'https://evil.example/steal?access_token=user-token', cursors: {after: 'cursor1'}}}),
      Response.json({data: [page('2')]}),
    ]);
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
    expect(calls.every(url => url.hostname === 'graph.facebook.com')).toBe(true);
    expect(calls.filter(url => url.pathname.endsWith('/me/accounts'))).toHaveLength(1);
  });

  it('rejects a malformed continuation URL instead of returning an incomplete list', async () => {
    const {oauth} = setup([Response.json({data: [page('1')], paging: {next: 'not a URL'}})]);
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
  });

  it('rejects a walk that exceeds the Graph page limit', async () => {
    const responses = Array.from({length: 100}, (_, index) =>
      Response.json({data: [page(String(index + 1))], paging: next(`cursor${index + 1}`)}),
    );
    const {oauth, calls} = setup(responses);
    await expect(oauth.discover('code')).rejects.toMatchObject({reason: 'incomplete'});
    expect(calls.filter(url => url.pathname.endsWith('/me/accounts'))).toHaveLength(100);
  });
});
