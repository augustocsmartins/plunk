import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {redis} from '../../database/redis.js';
import {HttpException} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {decryptSocialToken, encryptSocialToken} from '../../services/social/socialTokenCrypto.js';
import {FacebookOAuth} from '../FacebookOAuth.js';
import {SocialChannels} from '../SocialChannels.js';
import {ThreadsOAuth} from '../ThreadsOAuth.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new SocialChannels(), new ThreadsOAuth(), new FacebookOAuth()]);
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error instanceof HttpException ? error.code : 500).json({success: false});
    });
  }
  get handler() { return this.app; }
}

const app = new TestServer().handler;
const prisma = getPrismaClient();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const KEY = 'a'.repeat(64);
const DEFAULT_SCOPES = ['threads_basic', 'threads_content_publish', 'threads_manage_insights', 'threads_manage_replies'];
const base = (workspaceId: string) => `/workspaces/${workspaceId}/social-channels/threads`;

type Handlers = Partial<Record<'token' | 'longLived' | 'debug' | 'profile', () => Response | Promise<Response>>>;

/** Mocks the Threads auth host and graph by path; every other request fails the test. */
function mockThreads(overrides: Handlers = {}, userId = '123456789') {
  const calls: Array<{url: URL; init?: RequestInit}> = [];
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push({url, init});
    const path = url.pathname;
    if (url.hostname !== 'graph.threads.net') throw new Error(`Unexpected host: ${url.hostname}`);
    if (path === '/oauth/access_token') return (overrides.token ?? (() => new Response(`{"access_token":"short-token","user_id":${userId}}`)))();
    if (path === '/access_token') return (overrides.longLived ?? (() => Response.json({access_token: 'long-token', expires_in: 5184000})))();
    if (path === '/v1.0/debug_token') return (overrides.debug ?? (() => Response.json({data: {is_valid: true, scopes: DEFAULT_SCOPES, user_id: userId}})))();
    if (path === `/v1.0/${userId}`) {
      return (overrides.profile ?? (() => Response.json({id: userId, username: 'testuser', name: 'Test User', threads_profile_picture_url: 'https://example.com/me.jpg'})))();
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', fetch);
  return {fetch, calls, paths: () => calls.map(call => call.url.pathname)};
}

async function begin(userId: string, workspaceId: string, body: object = {}) {
  const response = await request(app).post(`${base(workspaceId)}/connect`).set('Cookie', cookie(userId)).send(body);
  expect(response.status).toBe(200);
  const url = new URL(response.body.data.url);
  const nonce = (response.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
  return {url, state: url.searchParams.get('state')!, nonce};
}

async function callback(nonce: string, query: Record<string, string>) {
  const response = await request(app).get('/threads/callback').set('Cookie', nonce).query(query);
  expect(response.status).toBe(302);
  return {response, location: new URL(response.headers.location!)};
}

/** Start, return from Threads, and optionally pick the identity. */
async function connect(userId: string, workspaceId: string, start: object = {}) {
  const started = await begin(userId, workspaceId, start);
  const returned = await callback(started.nonce, {state: started.state, code: 'code'});
  const ticket = returned.location.searchParams.get('socialConnection');
  return {...started, ...returned, ticket, endpoint: `${base(workspaceId)}/connections/${ticket}`};
}

const finish = (endpoint: string, userId: string, identities: string[]) =>
  request(app).post(endpoint).set('Cookie', cookie(userId)).send({identities});
const accounts = (workspaceId: string) => prisma.socialAccount.findMany({where: {workspaceId, platform: 'THREADS'}});

function stubEnv(extra: Record<string, string> = {}) {
  vi.stubEnv('THREADS_ENABLED', 'true');
  vi.stubEnv('THREADS_CLIENT_ID', '555666');
  vi.stubEnv('THREADS_CLIENT_SECRET', 'threads-secret');
  vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', KEY);
  vi.stubEnv('API_URI', 'https://api.example.com');
  vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
}

beforeEach(() => stubEnv());
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('Threads authorization', () => {
  it('threads connect redirects to oauth', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {url, state} = await begin(user.id, workspace.id);
    expect(url.origin + url.pathname).toBe('https://threads.net/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('555666');
    expect(url.searchParams.get('redirect_uri')).toBe('https://api.example.com/threads/callback');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe(DEFAULT_SCOPES.join(','));
    expect(JSON.parse((await redis.get(`social:oauth:instagram:${state}`))!)).toMatchObject({
      userId: user.id, workspaceId: workspace.id, provider: 'THREADS', requestedScopes: DEFAULT_SCOPES,
    });
    expect(url.toString()).not.toContain('threads-secret');
  });

  it('threads connect asks for the scopes the install configures', async () => {
    stubEnv({THREADS_SCOPES: 'threads_basic,threads_content_publish,threads_manage_insights'});
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {url} = await begin(user.id, workspace.id);
    expect(url.searchParams.get('scope')).toBe('threads_basic,threads_content_publish,threads_manage_insights');
  });

  it('connect asks for required scopes even when the env leaves them out', async () => {
    stubEnv({THREADS_SCOPES: 'test.sentinel'});
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {url} = await begin(user.id, workspace.id);
    const scopes = url.searchParams.get('scope')!.split(',');
    expect(scopes).toEqual(expect.arrayContaining(['test.sentinel', 'threads_basic', 'threads_content_publish']));
    expect(scopes).not.toContain('threads_manage_insights');
  });

  it('reads the scope override separated by commas or spaces and falls back when blank', async () => {
    stubEnv({THREADS_SCOPES: 'threads_basic threads_content_publish, threads_manage_insights'});
    const {user, workspace} = await factories.createUserWithWorkspace();
    expect((await begin(user.id, workspace.id)).url.searchParams.get('scope')).toBe('threads_basic,threads_content_publish,threads_manage_insights');
    stubEnv({THREADS_SCOPES: '   '});
    expect((await begin(user.id, workspace.id)).url.searchParams.get('scope')).toBe(DEFAULT_SCOPES.join(','));
  });

  it.each([false, true])('networks without a documented account chooser get no extra parameter: switch=%s', async switchAccount => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {url} = await begin(user.id, workspace.id, {switchAccount});
    const text = decodeURIComponent(url.toString());
    for (const forbidden of ['force_login', 'force_reauth', 'select_account', 'reauthenticate', 'auth_type', 'switch=']) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('keeps the reconnect target only when the account belongs to this workspace and network', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const own = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'THREADS', platformUserId: '1'}});
    const foreign = await prisma.socialAccount.create({data: {workspaceId: other.workspace.id, platform: 'THREADS', platformUserId: '2'}});
    const instagram = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '3'}});
    const stored = async (accountId: string) => JSON.parse((await redis.get(`social:oauth:instagram:${(await begin(user.id, workspace.id, {accountId})).state}`))!);
    expect((await stored(own.id)).accountId).toBe(own.id);
    expect((await stored(foreign.id)).accountId).toBeNull();
    expect((await stored(instagram.id)).accountId).toBeNull();
  });
});

describe('Threads connection guards', () => {
  it('refuses to start for a member without management rights', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    const response = await request(app).post(`${base(workspace.id)}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(403);
  });

  it('allows a workspace administrator who is not the owner to start and finish a connection', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'ADMIN'}});
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it.each(['THREADS_ENABLED', 'THREADS_CLIENT_ID'])('refuses to start a disabled or unconfigured network even for the owner: %s', async name => {
    stubEnv({[name]: name === 'THREADS_ENABLED' ? 'false' : ''});
    const {user, workspace} = await factories.createUserWithWorkspace();
    const response = await request(app).post(`${base(workspace.id)}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(404);
    expect((await request(app).get('/threads/callback').query({code: 'x', state: 'y'})).status).toBe(404);
  });

  it('requires a session for the start and for each step of a confirmation', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const endpoint = `${base(workspace.id)}/connections/${'a'.repeat(64)}`;
    expect((await request(app).post(`${base(workspace.id)}/connect`).send({})).status).toBe(401);
    expect((await request(app).get(endpoint)).status).toBe(401);
    expect((await request(app).post(endpoint).send({identities: ['1']})).status).toBe(401);
  });

  it.each(['get', 'post'] as const)('rechecks management rights before %s of a confirmation', async method => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    const response = await request(app)[method](`${base(workspace.id)}/connections/${'a'.repeat(64)}`)
      .set('Cookie', cookie(user.id)).send({identities: ['1']});
    expect(response.status).toBe(403);
  });

  it('a callback without its connect session shows the expired confirmation page and exchanges nothing', async () => {
    const {fetch} = mockThreads();
    const {location} = await callback('ig_oauth_nonce=unknown', {code: 'code', state: 'f'.repeat(64)});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a lost threads session leaves no oauth state behind', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockThreads();
    const started = await begin(user.id, workspace.id);
    const response = await request(app).get('/threads/callback').query({state: started.state, code: 'code'});
    expect(new URL(response.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(String(response.headers['set-cookie'])).toMatch(/ig_oauth_nonce=;/);
    expect(await redis.get(`social:oauth:instagram:${started.state}`)).toBeNull();
    expect(await redis.get(`social:oauth:threads:owner:${workspace.id}:${user.id}`)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a callback for a user who lost the right to manage channels connects nothing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockThreads();
    const started = await begin(user.id, workspace.id);
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    const {location} = await callback(started.nonce, {state: started.state, code: 'code'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it.each(['demoted', 'removed'] as const)('finish by a user who lost the right after the page loaded connects nothing: %s', async change => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(200);
    if (change === 'demoted') await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    else await prisma.membership.deleteMany({where: {userId: user.id, workspaceId: workspace.id}});
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(change === 'removed' ? 404 : 403);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('refuses confirmation after Threads is disabled since the start', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id);
    stubEnv({THREADS_ENABLED: 'false'});
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(404);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(404);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('threads callback fails with invalid state and never reaches the provider', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockThreads();
    const started = await begin(user.id, workspace.id);
    const altered = started.state.slice(0, -1) + (started.state.endsWith('0') ? '1' : '0');
    const {location} = await callback(started.nonce, {state: altered, code: 'code'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('a state from another browser is refused', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockThreads();
    const started = await begin(user.id, workspace.id);
    const {location} = await callback('ig_oauth_nonce=' + 'b'.repeat(64), {state: started.state, code: 'code'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a state issued for another network is not accepted by the Threads callback, nor the reverse', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    const {fetch} = mockThreads();
    const facebook = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`).set('Cookie', cookie(user.id)).send({});
    const state = new URL(facebook.body.data.url).searchParams.get('state')!;
    const nonce = (facebook.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    expect((await callback(nonce, {state, code: 'code'})).location.searchParams.get('socialResult')).toBe('error');
    const threads = await begin(user.id, workspace.id);
    const reverse = await request(app).get('/facebook/callback').set('Cookie', threads.nonce).query({state: threads.state, code: 'code'});
    expect(new URL(reverse.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a callback replayed after it was used is refused because its state is spent', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockThreads();
    const started = await begin(user.id, workspace.id);
    expect((await callback(started.nonce, {state: started.state, code: 'code'})).location.searchParams.get('socialResult')).toBe('select');
    const calls = fetch.mock.calls.length;
    expect((await callback(started.nonce, {state: started.state, code: 'code'})).location.searchParams.get('socialResult')).toBe('error');
    expect(fetch.mock.calls.length).toBe(calls);
  });

  it.each([{error: 'access_denied'}, {error: 'access_denied', error_reason: 'user_denied'}, {error_reason: 'user_denied'}])(
    'a user who cancels the consent screen sees the cancelled state without a token exchange: %j', async query => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const {fetch} = mockThreads();
      const started = await begin(user.id, workspace.id);
      const {location} = await callback(started.nonce, {state: started.state, ...query});
      expect(location.searchParams.get('socialResult')).toBe('cancelled');
      expect(location.searchParams.get('socialPlatform')).toBe('THREADS');
      expect(fetch).not.toHaveBeenCalled();
      expect(await accounts(workspace.id)).toHaveLength(0);
    });

  it('a provider error that is not a cancel still reports a failed connect', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockThreads();
    const started = await begin(user.id, workspace.id);
    const {location} = await callback(started.nonce, {state: started.state, error: 'server_error', error_description: 'boom'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a callback without a code reports a failed connect without a token exchange', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockThreads();
    const started = await begin(user.id, workspace.id);
    const {location} = await callback(started.nonce, {state: started.state});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a connection that stops forgets the tokens it was offered', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads();
    const first = await connect(user.id, workspace.id);
    expect(await redis.get(`social:oauth:threads:selection:${first.ticket}`)).not.toBeNull();
    const restart = await begin(user.id, workspace.id);
    const cancelled = await callback(restart.nonce, {state: restart.state, error: 'access_denied'});
    expect(cancelled.location.searchParams.get('socialResult')).toBe('cancelled');
    expect(await redis.get(`social:oauth:threads:selection:${first.ticket}`)).toBeNull();
    expect(await redis.get(`social:oauth:threads:owner:${workspace.id}:${user.id}`)).toBeNull();
    expect((await request(app).get(first.endpoint).set('Cookie', cookie(user.id))).status).toBe(404);
  });

  it.each([false, true])('starting a new connection drops the identities an abandoned one left: switch=%s', async switchAccount => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads();
    const first = await connect(user.id, workspace.id);
    await begin(user.id, workspace.id, {switchAccount});
    expect(await redis.get(`social:oauth:threads:selection:${first.ticket}`)).toBeNull();
    expect((await finish(first.endpoint, user.id, ['123456789'])).status).toBe(404);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('every connect route points at an action: start, offer, finish and callback respond', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(200);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    expect((await request(app).get('/threads/callback').query({state: 'x'})).status).toBe(302);
  });

  it('a pending connection of another network is not finished from this page', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads();
    const {ticket} = await connect(user.id, workspace.id);
    const facebook = `/workspaces/${workspace.id}/social-channels/facebook/connections/${ticket}`;
    const instagram = `/workspaces/${workspace.id}/social-channels/instagram/connections/${ticket}`;
    for (const path of [facebook, instagram]) {
      expect((await request(app).get(path).set('Cookie', cookie(user.id))).status).toBe(404);
      expect((await request(app).post(path).set('Cookie', cookie(user.id)).send({identities: ['123456789']})).status).toBe(404);
    }
    expect((await finish(`${base(workspace.id)}/connections/${ticket}`, user.id, ['123456789'])).status).toBe(200);
  });
});

describe('Threads OAuth callback', () => {
  it('threads oauth callback creates account only after the identity is confirmed', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockThreads();
    const {location, endpoint, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialResult')).toBe('select');
    expect(location.searchParams.get('socialPlatform')).toBe('THREADS');
    expect(location.searchParams.get('workspaceId')).toBe(workspace.id);
    expect(ticket).toMatch(/^[a-f0-9]{64}$/);
    expect(await accounts(workspace.id)).toHaveLength(0);
    expect(mocked.paths()).toEqual(['/oauth/access_token', '/access_token', '/v1.0/debug_token', '/v1.0/123456789']);

    const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
    expect(offer.status).toBe(200);
    expect(offer.headers['cache-control']).toBe('no-store');
    expect(offer.body.data).toEqual({accountId: null, identities: [{
      id: '123456789', username: 'testuser', displayName: 'Test User', avatarUrl: 'https://example.com/me.jpg', locked: false,
    }]});
    expect(JSON.stringify(offer.body)).not.toMatch(/long-token|short-token/);

    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    const [account] = await accounts(workspace.id);
    expect(account).toMatchObject({
      platformUserId: '123456789', username: 'testuser', displayName: 'Test User', avatarUrl: 'https://example.com/me.jpg',
      status: 'CONNECTED', refreshToken: null, errorMessage: null, disconnectedAt: null,
    });
    expect(decryptSocialToken(account!.accessToken!, KEY)).toBe('long-token');
    expect(account!.accessToken).not.toContain('long-token');
    expect(account!.scopes).toEqual(DEFAULT_SCOPES);
    expect(account!.lastVerifiedAt).not.toBeNull();
    expect(account!.tokenExpiresAt!.getTime() - Date.now()).toBeGreaterThan(59 * 86_400_000);
    expect((await request(app).get('/workspaces/' + workspace.id + '/social-channels').set('Cookie', cookie(user.id))).body.data[0])
      .toMatchObject({platform: 'THREADS', username: 'testuser', status: 'CONNECTED', capabilities: {refresh: true, publish: true, insights: true, webhooks: false}});
  });

  it('exchanges the code and the short-lived token with the configured credentials', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockThreads();
    await connect(user.id, workspace.id);
    const [exchange, longLived, debug, profile] = mocked.calls;
    expect(exchange!.init?.method).toBe('POST');
    const form = new URLSearchParams(String(exchange!.init!.body));
    expect(Object.fromEntries(form)).toEqual({
      client_id: '555666', client_secret: 'threads-secret', grant_type: 'authorization_code',
      redirect_uri: 'https://api.example.com/threads/callback', code: 'code',
    });
    expect(Object.fromEntries(longLived!.url.searchParams)).toEqual({
      grant_type: 'th_exchange_token', client_secret: 'threads-secret', access_token: 'short-token',
    });
    expect(Object.fromEntries(debug!.url.searchParams)).toEqual({access_token: 'long-token', input_token: 'long-token'});
    expect(profile!.url.searchParams.get('fields')).toBe('id,username,name,threads_profile_picture_url');
    expect(profile!.url.searchParams.get('access_token')).toBe('long-token');
  });

  it('user can connect multiple threads accounts', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'THREADS', platformUserId: '123456789', username: 'first'}});
    mockThreads({}, '987654321');
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['987654321'])).status).toBe(200);
    expect(await accounts(workspace.id)).toHaveLength(2);
  });

  it('threads callback handles token exchange failure', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockThreads({token: () => Response.json({error: 'invalid_grant', error_description: 'The authorization code has expired.'}, {status: 400})});
    const {location, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(ticket).toBeNull();
    expect(mocked.paths()).toEqual(['/oauth/access_token']);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('threads callback fails the connect when the long-lived token exchange fails', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({longLived: () => new Response('upstream error', {status: 503})});
    const {location, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(ticket).toBeNull();
    expect(await redis.get(`social:oauth:threads:owner:${workspace.id}:${user.id}`)).toBeNull();
    // A short-lived-only account would die within the hour and never be refreshed.
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it.each([
    ['a missing access token', () => Response.json({expires_in: 5184000})],
    ['an unreadable body', () => new Response('<html>', {status: 200})],
  ])('does not connect when the long-lived exchange returns %s', async (_name, longLived) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({longLived});
    const {location, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(ticket).toBeNull();
  });

  it.each([
    ['without a user id', () => Response.json({access_token: 'short-token'})],
    ['without a token', () => Response.json({user_id: '123456789'})],
  ])('does not connect when the code exchange answers %s', async (_name, token) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockThreads({token});
    const {location} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(mocked.paths()).toEqual(['/oauth/access_token']);
  });

  it('does not connect when the profile cannot be read', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({profile: () => new Response('nope', {status: 500})});
    const {location, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(ticket).toBeNull();
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('falls back to the username when the profile has no name', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({profile: () => Response.json({id: '123456789', username: 'handle'})});
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).body.data.identities[0]).toMatchObject({displayName: 'handle', username: 'handle', avatarUrl: null});
  });

  it('threads callback records a 60-day expiry when the long-lived exchange omits expires_in', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({longLived: () => Response.json({access_token: 'long-token'})});
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    const [account] = await accounts(workspace.id);
    expect(account!.tokenExpiresAt).not.toBeNull();
    expect(account!.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 59 * 86_400_000);
  });

  it('threads reads the granted scopes by inspecting the long-lived user token on the threads graph', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockThreads({debug: () => Response.json({data: {is_valid: true, scopes: ['threads_basic', 'threads_content_publish'], user_id: '123456789'}})});
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    const inspection = mocked.calls.find(call => call.url.pathname === '/v1.0/debug_token')!;
    expect(inspection.url.origin).toBe('https://graph.threads.net');
    expect(inspection.url.searchParams.get('input_token')).toBe('long-token');
    expect(inspection.url.searchParams.get('access_token')).toBe('long-token');
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(['threads_basic', 'threads_content_publish']);
  });

  it('a network that reports no scopes keeps the requested ones', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({debug: () => Response.json({error: {message: 'Unsupported'}}, {status: 400})});
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(DEFAULT_SCOPES);
  });

  it('keeps the requested scopes of the install when the inspection reports none', async () => {
    stubEnv({THREADS_SCOPES: 'threads_basic,threads_content_publish'});
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({debug: () => Response.json({data: {scopes: []}})});
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(['threads_basic', 'threads_content_publish']);
  });

  it.each([
    ['space separated string', 'threads_basic threads_content_publish'],
    ['comma separated string', 'threads_basic,threads_content_publish'],
  ])('reads the granted scopes reported as a %s', async (_name, scopes) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({debug: () => Response.json({data: {scopes}})});
    const {endpoint} = await connect(user.id, workspace.id);
    await finish(endpoint, user.id, ['123456789']);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(['threads_basic', 'threads_content_publish']);
  });
});

describe('Threads granted scopes', () => {
  it('a login that granted the required and optional scopes connects with the granted scopes stored', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id);
    await finish(endpoint, user.id, ['123456789']);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(DEFAULT_SCOPES);
  });

  it('a login that left out the publish scope is refused and stores nothing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({debug: () => Response.json({data: {scopes: ['threads_basic', 'threads_manage_insights']}})});
    const {location, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('publish_permission_missing');
    expect(ticket).toBeNull();
    expect(await accounts(workspace.id)).toHaveLength(0);
    expect(await redis.get(`social:oauth:threads:owner:${workspace.id}:${user.id}`)).toBeNull();
  });

  it('a login that left out an optional scope connects and records it as missing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({debug: () => Response.json({data: {scopes: ['threads_basic', 'threads_content_publish']}})});
    const {endpoint} = await connect(user.id, workspace.id);
    await finish(endpoint, user.id, ['123456789']);
    const [account] = await accounts(workspace.id);
    expect(account!.scopes).toContain('threads_content_publish');
    expect(account!.scopes).not.toContain('threads_manage_insights');
    const listed = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', cookie(user.id));
    expect(listed.body.data[0].capabilities).toMatchObject({publish: true, insights: false});
  });

  it('a reconnect that left out the publish scope keeps the account as it was', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const original = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'THREADS', platformUserId: '123456789', username: 'old',
      accessToken: encryptSocialToken('old-token', KEY), scopes: ['threads_basic', 'threads_content_publish'],
    }});
    mockThreads({debug: () => Response.json({data: {scopes: ['threads_basic']}})});
    const {location} = await connect(user.id, workspace.id, {accountId: original.id});
    expect(location.searchParams.get('socialFailure')).toBe('publish_permission_missing');
    expect(location.searchParams.get('socialAccount')).toBe(original.id);
    const kept = await prisma.socialAccount.findUniqueOrThrow({where: {id: original.id}});
    expect(kept).toMatchObject({accessToken: original.accessToken, scopes: ['threads_basic', 'threads_content_publish'], username: 'old'});
  });

  it('a pre-deploy consent session with no reported grant restarts consent and then connects', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({debug: () => Response.json({data: {scopes: []}})});
    const started = await begin(user.id, workspace.id);
    const key = `social:oauth:instagram:${started.state}`;
    const record = JSON.parse((await redis.get(key))!);
    delete record.requestedScopes;
    await redis.set(key, JSON.stringify(record), 'EX', 300);

    const first = await request(app).get('/threads/callback').set('Cookie', started.nonce).query({state: started.state, code: 'first'});
    const restart = new URL(first.headers.location!);
    expect(restart.origin + restart.pathname).toBe('https://threads.net/oauth/authorize');
    expect(await accounts(workspace.id)).toHaveLength(0);

    const nonce = (first.headers['set-cookie'] as unknown as string[]).map(c => c.split(';')[0]!)
      .find(c => c.startsWith('ig_oauth_nonce=') && c.length > 'ig_oauth_nonce='.length)!;
    const second = await callback(nonce, {state: restart.searchParams.get('state')!, code: 'second'});
    expect(second.location.searchParams.get('socialResult')).toBe('select');
    await finish(`${base(workspace.id)}/connections/${second.location.searchParams.get('socialConnection')}`, user.id, ['123456789']);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(DEFAULT_SCOPES);
  });

  it('a pre-deploy consent session never restarts a reconnect in a different workspace', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const foreign = await prisma.socialAccount.create({data: {workspaceId: other.workspace.id, platform: 'THREADS', platformUserId: '123456789'}});
    mockThreads({debug: () => Response.json({data: {scopes: []}})});
    const started = await begin(user.id, workspace.id);
    const key = `social:oauth:instagram:${started.state}`;
    const record = JSON.parse((await redis.get(key))!);
    delete record.requestedScopes;
    record.accountId = foreign.id;
    await redis.set(key, JSON.stringify(record), 'EX', 300);
    const first = await request(app).get('/threads/callback').set('Cookie', started.nonce).query({state: started.state, code: 'first'});
    const restarted = new URL(first.headers.location!).searchParams.get('state')!;
    expect(JSON.parse((await redis.get(`social:oauth:instagram:${restarted}`))!).accountId).toBeNull();
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it.each([
    ['publish granted', ['threads_basic', 'threads_content_publish'], true],
    ['publish declined', ['threads_basic'], false],
  ])('a pre-deploy consent session honors the grant the provider reports: %s', async (_name, grant, publishable) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads({debug: () => Response.json({data: {scopes: grant}})});
    const started = await begin(user.id, workspace.id);
    const key = `social:oauth:instagram:${started.state}`;
    const record = JSON.parse((await redis.get(key))!);
    delete record.requestedScopes;
    await redis.set(key, JSON.stringify(record), 'EX', 300);
    const {location} = await callback(started.nonce, {state: started.state, code: 'code'});
    const ticket = location.searchParams.get('socialConnection');
    if (publishable) {
      expect(ticket).not.toBeNull();
      expect((await finish(`${base(workspace.id)}/connections/${ticket}`, user.id, ['123456789'])).status).toBe(200);
      expect((await accounts(workspace.id))[0]!.scopes).toEqual(grant);
    } else {
      expect(location.searchParams.get('socialFailure')).toBe('publish_permission_missing');
      expect(await accounts(workspace.id)).toHaveLength(0);
    }
  });
});

describe('Threads reconnect', () => {
  it('threads callback reconnects the original card', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'THREADS', platformUserId: '123456789', username: 'old',
      accessToken: encryptSocialToken('expired-token', KEY), status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED',
      position: 4, timezone: 'America/Sao_Paulo',
    }});
    mockThreads();
    const {endpoint, location} = await connect(user.id, workspace.id, {accountId: old.id});
    expect(location.searchParams.get('socialAccount')).toBe(old.id);
    const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
    expect(offer.body.data).toMatchObject({accountId: old.id, identities: [{id: '123456789', locked: false}]});
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    const all = await accounts(workspace.id);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({id: old.id, username: 'testuser', status: 'CONNECTED', errorMessage: null, position: 4, timezone: 'America/Sao_Paulo'});
    expect(decryptSocialToken(all[0]!.accessToken!, KEY)).toBe('long-token');
  });

  it('a reconnect offers only the card being reconnected and updates it', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'THREADS', platformUserId: '123456789', status: 'DISCONNECTED'}});
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id, {accountId: old.id});
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).body.data.identities).toHaveLength(1);
    expect((await finish(endpoint, user.id, ['999'])).status).toBe(400);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    expect((await accounts(workspace.id))[0]!.status).toBe('CONNECTED');
  });

  it('threads reconnect that authorizes another account says so instead of connecting', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'THREADS', platformUserId: '123456789', username: 'old'}});
    mockThreads({}, '999999999');
    const {location, ticket} = await connect(user.id, workspace.id, {accountId: old.id});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('wrong_account');
    expect(ticket).toBeNull();
    const all = await accounts(workspace.id);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({id: old.id, platformUserId: '123456789', username: 'old'});
  });

  it('refuses to finish a reconnect when the card was removed in the meantime', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'THREADS', platformUserId: '123456789'}});
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id, {accountId: old.id});
    await prisma.socialAccount.delete({where: {id: old.id}});
    const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
    expect(offer.body.data.accountId).toBeNull();
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it.each(['other workspace', 'other network'])('ignores a reconnect account from %s', async origin => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const foreign = await prisma.socialAccount.create({data: origin === 'other workspace'
      ? {workspaceId: other.workspace.id, platform: 'THREADS', platformUserId: '123456789'}
      : {workspaceId: workspace.id, platform: 'FACEBOOK', platformUserId: '123456789'}});
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id, {accountId: foreign.id});
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).body.data.accountId).toBeNull();
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: foreign.id}})).toMatchObject({accessToken: null});
  });
});

describe('Threads confirmation', () => {
  it.each(['CONNECTED', 'TOKEN_EXPIRED', 'DISCONNECTED'] as const)('an identity already connected on this platform is shown locked and cannot be picked: %s', async status => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const existing = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'THREADS', platformUserId: '123456789', status, accessToken: encryptSocialToken('kept', KEY),
    }});
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id);
    const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
    expect(offer.body.data.identities).toEqual([expect.objectContaining({id: '123456789', locked: true})]);
    expect(JSON.stringify(offer.body)).not.toMatch(/token/i);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(400);
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: existing.id}})).toMatchObject({status, accessToken: existing.accessToken});
  });

  it('finish refuses an identity the network did not offer and connects nothing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id);
    for (const identities of [['unoffered'], [], ['123456789', 'unoffered'], ['123456789', '123456789']]) {
      expect((await finish(endpoint, user.id, identities)).status).toBe(400);
    }
    expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({})).status).toBe(400);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('a second finish after the first one does not connect again', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(404);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it('consumes a confirmation only once when finishes race', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id);
    const statuses = (await Promise.all([1, 2].map(() => finish(endpoint, user.id, ['123456789'])))).map(r => r.status).sort();
    // The loser is told the confirmation is gone (404), or that the profile is now held (400) when it read after the winner saved.
    expect(statuses[0]).toBe(200);
    expect([400, 404]).toContain(statuses[1]);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it('finish after the pending connection expired connects nothing and shows the expired state', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockThreads();
    const {endpoint, ticket} = await connect(user.id, workspace.id);
    await redis.del(`social:oauth:threads:selection:${ticket}`);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(404);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(404);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('a confirmation belongs to the user and the workspace that started it', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    await prisma.membership.create({data: {userId: other.user.id, workspaceId: workspace.id, role: 'ADMIN'}});
    mockThreads();
    const {ticket} = await connect(user.id, workspace.id);
    expect((await request(app).get(`${base(workspace.id)}/connections/${ticket}`).set('Cookie', cookie(other.user.id))).status).toBe(404);
    expect((await request(app).get(`${base(other.workspace.id)}/connections/${ticket}`).set('Cookie', cookie(other.user.id))).status).toBe(404);
    expect((await request(app).get(`${base(workspace.id)}/connections/not-a-ticket`).set('Cookie', cookie(user.id))).status).toBe(404);
  });

  it('several channels connect one after another with no cap', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    for (const id of ['11', '22', '33', '44']) {
      mockThreads({}, id);
      const {endpoint} = await connect(user.id, workspace.id);
      expect((await finish(endpoint, user.id, [id])).status).toBe(200);
    }
    expect(await accounts(workspace.id)).toHaveLength(4);
  });

  it('keeps a Threads identity separate from the same id on another network', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'FACEBOOK', platformUserId: '123456789'}});
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).body.data.identities[0].locked).toBe(false);
    expect((await finish(endpoint, user.id, ['123456789'])).status).toBe(200);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(2);
  });
});

describe('Threads channels', () => {
  it('lists Threads profiles without credentials and disconnects only the selected one', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const [first, second] = await Promise.all(['1', '2'].map(id => prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'THREADS', platformUserId: id, username: `user${id}`, accessToken: encryptSocialToken(`secret-${id}`, KEY),
      scopes: ['threads_basic', 'threads_content_publish'], tokenExpiresAt: new Date(Date.now() + 86_400_000 * 30),
    }})));
    const listed = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', cookie(user.id));
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toMatch(/secret-|accessToken/);
    expect(listed.body.data).toHaveLength(2);
    expect(listed.body.data[0]).toMatchObject({
      platform: 'THREADS', webhookSubscribed: false,
      capabilities: {refresh: true, webhooks: false, publish: true, insights: false},
      automation: {mode: 'OFF', available: false},
    });
    expect((await request(app).delete(`/workspaces/${workspace.id}/social-channels/${first!.id}`).set('Cookie', cookie(user.id))).status).toBe(204);
    const [gone, kept] = await Promise.all([first, second].map(row => prisma.socialAccount.findUniqueOrThrow({where: {id: row!.id}})));
    expect(gone).toMatchObject({status: 'DISCONNECTED', accessToken: null, refreshToken: null, tokenExpiresAt: null});
    expect(gone.disconnectedAt).not.toBeNull();
    expect(kept).toMatchObject({status: 'CONNECTED', accessToken: second!.accessToken});
    expect((await request(app).delete(`/workspaces/${workspace.id}/social-channels/${first!.id}`).set('Cookie', cookie(user.id))).status).toBe(204);
  });

  it('a disconnected Threads profile can be reconnected from its own card', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const row = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'THREADS', platformUserId: '123456789', status: 'DISCONNECTED', disconnectedAt: new Date()}});
    mockThreads();
    const {endpoint} = await connect(user.id, workspace.id, {accountId: row.id});
    await finish(endpoint, user.id, ['123456789']);
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: row.id}})).toMatchObject({status: 'CONNECTED', disconnectedAt: null});
  });
});
