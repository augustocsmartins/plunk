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
import {TikTokOAuth} from '../TikTokOAuth.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new SocialChannels(), new TikTokOAuth(), new ThreadsOAuth(), new FacebookOAuth()]);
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
const OPEN_ID = 'tiktok123';
const DEFAULT_SCOPES = ['user.info.basic', 'user.info.profile', 'user.info.stats', 'video.publish', 'video.upload', 'video.list'];
const base = (workspaceId: string) => `/workspaces/${workspaceId}/social-channels/tiktok`;

type Handlers = Partial<{token: () => Response | Promise<Response>; profile: (url: URL) => Response | Promise<Response>}>;

/** Mocks TikTok's open API by path; every other request fails the test. */
function mockTikTok(overrides: Handlers = {}, openId = OPEN_ID, grant: string | null = DEFAULT_SCOPES.join(',')) {
  const calls: Array<{url: URL; init?: RequestInit}> = [];
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push({url, init});
    if (url.hostname !== 'open.tiktokapis.com') throw new Error(`Unexpected host: ${url.hostname}`);
    if (url.pathname === '/v2/oauth/token/') {
      return (overrides.token ?? (() => Response.json({
        access_token: 'tt-access', refresh_token: 'tt-refresh', expires_in: 86400, refresh_expires_in: 31536000,
        open_id: openId, token_type: 'Bearer', ...(grant === null ? {} : {scope: grant}),
      })))();
    }
    if (url.pathname === '/v2/user/info/') {
      return (overrides.profile ?? (() => Response.json({data: {user: {
        open_id: openId, display_name: 'TikTok User', username: 'tiktoker', avatar_large_url: 'https://example.com/me.jpg',
      }}})))(url);
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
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
  const response = await request(app).get('/tiktok/callback').set('Cookie', nonce).query(query);
  expect(response.status).toBe(302);
  return {response, location: new URL(response.headers.location!)};
}

/** Start, return from TikTok, and optionally pick the identity. */
async function connect(userId: string, workspaceId: string, start: object = {}) {
  const started = await begin(userId, workspaceId, start);
  const returned = await callback(started.nonce, {state: started.state, code: 'code'});
  const ticket = returned.location.searchParams.get('socialConnection');
  return {...started, ...returned, ticket, endpoint: `${base(workspaceId)}/connections/${ticket}`};
}

const finish = (endpoint: string, userId: string, identities: string[]) =>
  request(app).post(endpoint).set('Cookie', cookie(userId)).send({identities});
const accounts = (workspaceId: string) => prisma.socialAccount.findMany({where: {workspaceId, platform: 'TIKTOK'}});

function stubEnv(extra: Record<string, string> = {}) {
  vi.stubEnv('TIKTOK_ENABLED', 'true');
  vi.stubEnv('TIKTOK_CLIENT_ID', 'awclient123');
  vi.stubEnv('TIKTOK_CLIENT_SECRET', 'tiktok-secret');
  vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', KEY);
  vi.stubEnv('API_URI', 'https://api.example.com');
  vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
}

/** Rewrites the stored consent session as one started before the requested scopes were saved. */
async function makePreDeploy(state: string, patch: object = {}) {
  const key = `social:oauth:instagram:${state}`;
  const record = JSON.parse((await redis.get(key))!);
  delete record.requestedScopes;
  await redis.set(key, JSON.stringify({...record, ...patch}), 'EX', 300);
}

beforeEach(() => stubEnv());
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('TikTok authorization', () => {
  it('tiktok authorize url disables auto auth', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {url} = await begin(user.id, workspace.id);
    expect(url.origin + url.pathname).toBe('https://www.tiktok.com/v2/auth/authorize/');
    expect(url.searchParams.get('disable_auto_auth')).toBe('1');
  });

  it('tiktok authorize url carries the default scopes', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {url} = await begin(user.id, workspace.id);
    expect(url.searchParams.get('scope')).toBe(DEFAULT_SCOPES.join(','));
    expect(decodeURIComponent(url.toString())).toEqual(expect.stringContaining('user.info.stats'));
  });

  it('tiktok connect requests scopes from config', async () => {
    stubEnv({TIKTOK_SCOPES: 'user.info.basic,video.publish,video.upload'});
    const {user, workspace} = await factories.createUserWithWorkspace();
    expect((await begin(user.id, workspace.id)).url.searchParams.get('scope')).toBe('user.info.basic,video.publish,video.upload');
  });

  it('tiktok connect redirects to oauth provider and remembers the workspace', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {url, state} = await begin(user.id, workspace.id);
    expect(url.searchParams.get('client_key')).toBe('awclient123');
    expect(url.searchParams.get('redirect_uri')).toBe('https://api.example.com/tiktok/callback');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(JSON.parse((await redis.get(`social:oauth:instagram:${state}`))!)).toMatchObject({
      userId: user.id, workspaceId: workspace.id, provider: 'TIKTOK', requestedScopes: DEFAULT_SCOPES,
    });
    expect(url.toString()).not.toContain('tiktok-secret');
  });

  it('connect asks for required scopes even when the env leaves them out', async () => {
    stubEnv({TIKTOK_SCOPES: 'test.sentinel'});
    const {user, workspace} = await factories.createUserWithWorkspace();
    const scopes = (await begin(user.id, workspace.id)).url.searchParams.get('scope')!.split(',');
    expect(scopes).toEqual(expect.arrayContaining(['test.sentinel', 'user.info.basic', 'video.publish']));
    expect(scopes).not.toContain('video.upload');
  });

  it('publishing is always asked for, even when the env list leaves its scope out', async () => {
    stubEnv({TIKTOK_SCOPES: 'user.info.basic,video.upload'});
    const {user, workspace} = await factories.createUserWithWorkspace();
    expect((await begin(user.id, workspace.id)).url.searchParams.get('scope')).toBe('user.info.basic,video.upload,video.publish');
  });

  it('reads the scope override separated by commas or spaces and falls back when blank', async () => {
    stubEnv({TIKTOK_SCOPES: 'user.info.basic video.publish, video.list'});
    const {user, workspace} = await factories.createUserWithWorkspace();
    expect((await begin(user.id, workspace.id)).url.searchParams.get('scope')).toBe('user.info.basic,video.publish,video.list');
    stubEnv({TIKTOK_SCOPES: '   '});
    expect((await begin(user.id, workspace.id)).url.searchParams.get('scope')).toBe(DEFAULT_SCOPES.join(','));
  });

  it.each([false, true])('the account chooser is always requested and switching adds nothing else: switch=%s', async switchAccount => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {url} = await begin(user.id, workspace.id, {switchAccount});
    expect(url.searchParams.get('disable_auto_auth')).toBe('1');
    const text = decodeURIComponent(url.toString());
    for (const forbidden of ['force_login', 'force_reauth', 'select_account', 'reauthenticate', 'auth_type', 'switch=']) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('tiktok connect carries a reconnect id into the session only for this workspace and network', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const own = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: '1'}});
    const foreign = await prisma.socialAccount.create({data: {workspaceId: other.workspace.id, platform: 'TIKTOK', platformUserId: '2'}});
    const instagram = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '3'}});
    const stored = async (accountId: string) => JSON.parse((await redis.get(`social:oauth:instagram:${(await begin(user.id, workspace.id, {accountId})).state}`))!);
    expect((await stored(own.id)).accountId).toBe(own.id);
    expect((await stored(foreign.id)).accountId).toBeNull();
    expect((await stored(instagram.id)).accountId).toBeNull();
  });
});

describe('TikTok connection guards', () => {
  it('refuses to start for a member without management rights', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    const response = await request(app).post(`${base(workspace.id)}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(403);
  });

  it('allows a workspace administrator who is not the owner to start and finish a connection', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'ADMIN'}});
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it.each(['TIKTOK_ENABLED', 'TIKTOK_CLIENT_ID', 'TIKTOK_CLIENT_SECRET'])('refuses to start a disabled or unconfigured network even for the owner: %s', async name => {
    stubEnv({[name]: name === 'TIKTOK_ENABLED' ? 'false' : ''});
    const {user, workspace} = await factories.createUserWithWorkspace();
    const response = await request(app).post(`${base(workspace.id)}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(404);
    expect((await request(app).get('/tiktok/callback').query({code: 'x', state: 'y'})).status).toBe(404);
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

  it('tiktok callback fails with expired session: no connect session shows the expired page and exchanges nothing', async () => {
    const {fetch} = mockTikTok();
    const {location} = await callback('ig_oauth_nonce=unknown', {code: 'code', state: 'f'.repeat(64)});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('an expired callback does not fail a connection another network has pending', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const pending = await connect(user.id, workspace.id);
    expect(pending.ticket).not.toBeNull();
    await callback('ig_oauth_nonce=unknown', {code: 'code', state: 'f'.repeat(64)});
    expect(await redis.get(`social:oauth:tiktok:selection:${pending.ticket}`)).not.toBeNull();
    expect((await request(app).get(pending.endpoint).set('Cookie', cookie(user.id))).status).toBe(200);
  });

  it('a lost tiktok session leaves no oauth state behind', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockTikTok();
    const started = await begin(user.id, workspace.id);
    const response = await request(app).get('/tiktok/callback').query({state: started.state, code: 'code'});
    expect(new URL(response.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(String(response.headers['set-cookie'])).toMatch(/ig_oauth_nonce=;/);
    expect(await redis.get(`social:oauth:instagram:${started.state}`)).toBeNull();
    expect(await redis.get(`social:oauth:tiktok:owner:${workspace.id}:${user.id}`)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a callback for a user who lost the right to manage channels connects nothing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockTikTok();
    const started = await begin(user.id, workspace.id);
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    const {location} = await callback(started.nonce, {state: started.state, code: 'code'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it.each(['demoted', 'removed'] as const)('finish by a user who lost the right after the page loaded connects nothing: %s', async change => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(200);
    if (change === 'demoted') await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    else await prisma.membership.deleteMany({where: {userId: user.id, workspaceId: workspace.id}});
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(change === 'removed' ? 404 : 403);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('refuses confirmation after TikTok is disabled since the start', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    stubEnv({TIKTOK_ENABLED: 'false'});
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(404);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(404);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('tiktok callback fails with invalid state and never reaches the provider', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockTikTok();
    const started = await begin(user.id, workspace.id);
    const altered = started.state.slice(0, -1) + (started.state.endsWith('0') ? '1' : '0');
    const {location} = await callback(started.nonce, {state: altered, code: 'code'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('a state from another browser is refused', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockTikTok();
    const started = await begin(user.id, workspace.id);
    const {location} = await callback('ig_oauth_nonce=' + 'b'.repeat(64), {state: started.state, code: 'code'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a state issued for another network is not accepted by the TikTok callback, nor the reverse', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    vi.stubEnv('THREADS_ENABLED', 'true');
    vi.stubEnv('THREADS_CLIENT_ID', '555666');
    vi.stubEnv('THREADS_CLIENT_SECRET', 'threads-secret');
    const {fetch} = mockTikTok();
    const threads = await request(app).post(`/workspaces/${workspace.id}/social-channels/threads/connect`).set('Cookie', cookie(user.id)).send({});
    const state = new URL(threads.body.data.url).searchParams.get('state')!;
    const nonce = (threads.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    expect((await callback(nonce, {state, code: 'code'})).location.searchParams.get('socialResult')).toBe('error');
    const tiktok = await begin(user.id, workspace.id);
    const reverse = await request(app).get('/threads/callback').set('Cookie', tiktok.nonce).query({state: tiktok.state, code: 'code'});
    expect(new URL(reverse.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a callback replayed after it was used is refused because its state is spent', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockTikTok();
    const started = await begin(user.id, workspace.id);
    expect((await callback(started.nonce, {state: started.state, code: 'code'})).location.searchParams.get('socialResult')).toBe('select');
    const calls = fetch.mock.calls.length;
    expect((await callback(started.nonce, {state: started.state, code: 'code'})).location.searchParams.get('socialResult')).toBe('error');
    expect(fetch.mock.calls.length).toBe(calls);
  });

  it.each([{error: 'access_denied'}, {error: 'access_denied', error_description: 'User cancelled the authorization'}, {error_reason: 'user_denied'}])(
    'a user who cancels the consent screen sees the cancelled state without a token exchange: %j', async query => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const {fetch} = mockTikTok();
      const started = await begin(user.id, workspace.id);
      const {location} = await callback(started.nonce, {state: started.state, ...query});
      expect(location.searchParams.get('socialResult')).toBe('cancelled');
      expect(location.searchParams.get('socialPlatform')).toBe('TIKTOK');
      expect(fetch).not.toHaveBeenCalled();
      expect(await accounts(workspace.id)).toHaveLength(0);
    });

  it('a provider error that is not a cancel still reports a failed connect', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockTikTok();
    const started = await begin(user.id, workspace.id);
    const {location} = await callback(started.nonce, {state: started.state, error: 'server_error', error_description: 'boom'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a callback without a code reports a failed connect without a token exchange', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockTikTok();
    const started = await begin(user.id, workspace.id);
    const {location} = await callback(started.nonce, {state: started.state});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a cancelled consent keeps where to return for the retry and connects nothing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID}});
    mockTikTok();
    const started = await begin(user.id, workspace.id, {accountId: old.id});
    const {location} = await callback(started.nonce, {state: started.state, error: 'access_denied'});
    expect(location.searchParams.get('socialResult')).toBe('cancelled');
    expect(location.searchParams.get('socialAccount')).toBe(old.id);
    expect(location.searchParams.get('workspaceId')).toBe(workspace.id);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it('a connection that stops forgets the tokens it was offered', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const first = await connect(user.id, workspace.id);
    expect(await redis.get(`social:oauth:tiktok:selection:${first.ticket}`)).not.toBeNull();
    const restart = await begin(user.id, workspace.id);
    const cancelled = await callback(restart.nonce, {state: restart.state, error: 'access_denied'});
    expect(cancelled.location.searchParams.get('socialResult')).toBe('cancelled');
    expect(await redis.get(`social:oauth:tiktok:selection:${first.ticket}`)).toBeNull();
    expect(await redis.get(`social:oauth:tiktok:owner:${workspace.id}:${user.id}`)).toBeNull();
    expect((await request(app).get(first.endpoint).set('Cookie', cookie(user.id))).status).toBe(404);
  });

  it.each([false, true])('starting a new connection drops the identities an abandoned one left: switch=%s', async switchAccount => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const first = await connect(user.id, workspace.id);
    await begin(user.id, workspace.id, {switchAccount});
    expect(await redis.get(`social:oauth:tiktok:selection:${first.ticket}`)).toBeNull();
    expect((await finish(first.endpoint, user.id, [OPEN_ID])).status).toBe(404);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('every connect route points at an action: start, offer, finish and callback respond', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(200);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    expect((await request(app).get('/tiktok/callback').query({state: 'x'})).status).toBe(302);
  });

  it('a pending connection of another network is not finished from this page', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const {ticket} = await connect(user.id, workspace.id);
    const facebook = `/workspaces/${workspace.id}/social-channels/facebook/connections/${ticket}`;
    const instagram = `/workspaces/${workspace.id}/social-channels/instagram/connections/${ticket}`;
    const threads = `/workspaces/${workspace.id}/social-channels/threads/connections/${ticket}`;
    for (const path of [facebook, instagram, threads]) {
      expect((await request(app).get(path).set('Cookie', cookie(user.id))).status).toBe(404);
      expect((await request(app).post(path).set('Cookie', cookie(user.id)).send({identities: [OPEN_ID]})).status).toBe(404);
    }
    expect((await finish(`${base(workspace.id)}/connections/${ticket}`, user.id, [OPEN_ID])).status).toBe(200);
  });

  it('the confirmation of a connection is a session request, never a plain form post', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    // Only the API session cookie authorizes the finish; a request without it connects nothing.
    expect((await request(app).post(endpoint).send({identities: [OPEN_ID]})).status).toBe(401);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });
});

describe('TikTok OAuth callback', () => {
  it('tiktok oauth callback creates account only after the identity is confirmed', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockTikTok();
    const {location, endpoint, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialResult')).toBe('select');
    expect(location.searchParams.get('socialPlatform')).toBe('TIKTOK');
    expect(location.searchParams.get('workspaceId')).toBe(workspace.id);
    expect(ticket).toMatch(/^[a-f0-9]{64}$/);
    expect(await accounts(workspace.id)).toHaveLength(0);
    expect(mocked.paths()).toEqual(['/v2/oauth/token/', '/v2/user/info/']);

    const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
    expect(offer.status).toBe(200);
    expect(offer.headers['cache-control']).toBe('no-store');
    expect(offer.body.data).toEqual({accountId: null, identities: [{
      id: OPEN_ID, username: 'tiktoker', displayName: 'TikTok User', avatarUrl: 'https://example.com/me.jpg', locked: false,
    }]});
    expect(JSON.stringify(offer.body)).not.toMatch(/tt-access|tt-refresh/);

    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    const [account] = await accounts(workspace.id);
    expect(account).toMatchObject({
      platformUserId: OPEN_ID, username: 'tiktoker', displayName: 'TikTok User', avatarUrl: 'https://example.com/me.jpg',
      status: 'CONNECTED', errorMessage: null, disconnectedAt: null,
    });
    expect(decryptSocialToken(account!.accessToken!, KEY)).toBe('tt-access');
    expect(decryptSocialToken(account!.refreshToken!, KEY)).toBe('tt-refresh');
    expect(account!.accessToken).not.toContain('tt-access');
    expect(account!.refreshToken).not.toContain('tt-refresh');
    expect(account!.scopes).toEqual(DEFAULT_SCOPES);
    expect(account!.lastVerifiedAt).not.toBeNull();
    const ttl = account!.tokenExpiresAt!.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(86_300_000);
    expect(ttl).toBeLessThanOrEqual(86_400_000);
    const listed = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', cookie(user.id));
    expect(listed.body.data[0]).toMatchObject({platform: 'TIKTOK', username: 'tiktoker', status: 'CONNECTED', capabilities: {refresh: true, publish: true, insights: true, webhooks: false}});
    expect(JSON.stringify(listed.body)).not.toMatch(/tt-|accessToken|refreshToken/);
  });

  it('exchanges the code with the configured credentials and reads the profile with the access token', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockTikTok();
    await connect(user.id, workspace.id);
    const [exchange, profile] = mocked.calls;
    expect(exchange!.init?.method).toBe('POST');
    expect(Object.fromEntries(new URLSearchParams(String(exchange!.init!.body)))).toEqual({
      client_key: 'awclient123', client_secret: 'tiktok-secret', code: 'code', grant_type: 'authorization_code',
      redirect_uri: 'https://api.example.com/tiktok/callback',
    });
    expect(profile!.url.searchParams.get('fields')).toBe('open_id,avatar_large_url,display_name,username');
    expect((profile!.init!.headers as Record<string, string>).Authorization).toBe('Bearer tt-access');
  });

  it.each([
    ['profile declined', 'user.info.basic,video.publish', null, 'open_id,avatar_large_url,display_name'],
    ['profile granted', 'user.info.basic,user.info.profile,video.publish', 'tiktoker', 'open_id,avatar_large_url,display_name,username'],
    ['grant omitted after consent', null, 'tiktoker', 'open_id,avatar_large_url,display_name,username'],
  ])('tiktok connects using only the profile fields allowed by the token: %s', async (_name, grant, username, fields) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockTikTok({profile: url => {
      if (url.searchParams.get('fields')!.split(',').includes('username') && username === null) {
        return Response.json({error: {code: 'scope_not_authorized'}}, {status: 401});
      }
      return Response.json({data: {user: {open_id: OPEN_ID, display_name: 'TikTok User', avatar_large_url: null, ...(username ? {username} : {})}}});
    }}, OPEN_ID, grant);
    const {location, endpoint} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialFailure')).toBeNull();
    expect(mocked.calls[1]!.url.searchParams.get('fields')).toBe(fields);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    const [account] = await accounts(workspace.id);
    expect(account).toMatchObject({username, displayName: 'TikTok User'});
    if (grant) expect(account!.scopes).toEqual(grant.split(','));
  });

  it('user can connect multiple tiktok accounts', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID, username: 'first'}});
    mockTikTok({}, 'tiktok456');
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['tiktok456'])).status).toBe(200);
    expect(await accounts(workspace.id)).toHaveLength(2);
  });

  it.each([
    ['rejects the code', () => Response.json({error: 'invalid_request', error_description: 'Authorization code expired'}, {status: 400})],
    ['is unavailable', () => new Response('upstream error', {status: 503})],
    ['answers an error with a 200', () => Response.json({error: 'invalid_grant', error_description: 'expired'})],
    ['answers a body that is not JSON', () => new Response('<html>', {status: 200})],
  ])('tiktok callback handles oauth errors gracefully when the token exchange %s', async (_name, token) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockTikTok({token});
    const {location, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(ticket).toBeNull();
    expect(mocked.paths()).toEqual(['/v2/oauth/token/']);
    expect(await accounts(workspace.id)).toHaveLength(0);
    expect(await redis.get(`social:oauth:tiktok:owner:${workspace.id}:${user.id}`)).toBeNull();
  });

  it('a network failure during the exchange reports a failed connect', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await begin(user.id, workspace.id);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    const {location} = await callback(started.nonce, {state: started.state, code: 'code'});
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it.each([
    ['without a token', () => Response.json({open_id: OPEN_ID, scope: 'user.info.basic,video.publish'})],
    ['without an open id', () => Response.json({access_token: 'tt-access', scope: 'user.info.basic,video.publish'})],
  ])('does not connect when the code exchange answers %s', async (_name, token) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockTikTok({token});
    const {location} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(mocked.paths()).toEqual(['/v2/oauth/token/']);
  });

  it.each([
    ['is unavailable', () => new Response('nope', {status: 500})],
    ['rejects the token', () => Response.json({error: {code: 'access_token_invalid'}}, {status: 401})],
    ['answers no user', () => Response.json({data: {}})],
    ['answers a user without an id', () => Response.json({data: {user: {display_name: 'x'}}})],
  ])('does not connect when the profile %s', async (_name, profile) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok({profile});
    const {location, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(ticket).toBeNull();
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('falls back to the username when the profile has no name and keeps the avatar empty', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok({profile: () => Response.json({data: {user: {open_id: OPEN_ID, username: 'handle'}}})});
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).body.data.identities[0])
      .toMatchObject({displayName: 'handle', username: 'handle', avatarUrl: null});
  });

  it('keeps the name when the profile has no username', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok({profile: () => Response.json({data: {user: {open_id: OPEN_ID, display_name: 'Only Name'}}})});
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).body.data.identities[0])
      .toMatchObject({displayName: 'Only Name', username: null});
  });

  it('records a one-day expiry when TikTok omits expires_in, and keeps no refresh token it was not given', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok({token: () => Response.json({access_token: 'tt-access', open_id: OPEN_ID, scope: 'user.info.basic,video.publish'})});
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    const [account] = await accounts(workspace.id);
    expect(account!.refreshToken).toBeNull();
    expect(account!.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 86_300_000);
  });
});

describe('TikTok granted scopes', () => {
  it('a login that granted the required and optional scopes connects with the granted scopes stored', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    await finish(endpoint, user.id, [OPEN_ID]);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(DEFAULT_SCOPES);
  });

  it('a login that left out the publish scope is refused and stores nothing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockTikTok({}, OPEN_ID, 'user.info.basic,video.list');
    const {location, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('publish_permission_missing');
    expect(ticket).toBeNull();
    expect(mocked.paths()).toEqual(['/v2/oauth/token/']);
    expect(await accounts(workspace.id)).toHaveLength(0);
    expect(await redis.get(`social:oauth:tiktok:owner:${workspace.id}:${user.id}`)).toBeNull();
  });

  it('a login that left out an optional scope connects and records it as missing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok({}, OPEN_ID, 'user.info.basic,video.publish');
    const {endpoint} = await connect(user.id, workspace.id);
    await finish(endpoint, user.id, [OPEN_ID]);
    const [account] = await accounts(workspace.id);
    expect(account!.scopes).toContain('video.publish');
    expect(account!.scopes).not.toContain('video.list');
    const listed = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', cookie(user.id));
    expect(listed.body.data[0].capabilities).toMatchObject({publish: true, insights: false});
  });

  it('a reconnect that left out the publish scope keeps the account as it was', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const original = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID, username: 'old',
      accessToken: encryptSocialToken('old-token', KEY), scopes: ['user.info.basic', 'video.publish'],
    }});
    mockTikTok({}, OPEN_ID, 'user.info.basic');
    const {location} = await connect(user.id, workspace.id, {accountId: original.id});
    expect(location.searchParams.get('socialFailure')).toBe('publish_permission_missing');
    expect(location.searchParams.get('socialAccount')).toBe(original.id);
    const kept = await prisma.socialAccount.findUniqueOrThrow({where: {id: original.id}});
    expect(kept).toMatchObject({accessToken: original.accessToken, scopes: ['user.info.basic', 'video.publish'], username: 'old'});
  });

  it('a network that reports no scopes keeps the requested ones', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok({}, OPEN_ID, null);
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(DEFAULT_SCOPES);
  });

  it('keeps the requested scopes of the install when TikTok reports none', async () => {
    stubEnv({TIKTOK_SCOPES: 'user.info.basic,video.publish'});
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok({}, OPEN_ID, '');
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(['user.info.basic', 'video.publish']);
  });

  it('reads the granted scopes reported separated by commas or spaces', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok({}, OPEN_ID, 'user.info.basic video.publish');
    const {endpoint} = await connect(user.id, workspace.id);
    await finish(endpoint, user.id, [OPEN_ID]);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(['user.info.basic', 'video.publish']);
  });

  it('a pre-deploy consent session with no reported grant restarts consent and then connects', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok({}, OPEN_ID, null);
    const started = await begin(user.id, workspace.id);
    await makePreDeploy(started.state);

    const first = await request(app).get('/tiktok/callback').set('Cookie', started.nonce).query({state: started.state, code: 'first'});
    const restart = new URL(first.headers.location!);
    expect(restart.origin + restart.pathname).toBe('https://www.tiktok.com/v2/auth/authorize/');
    expect(await accounts(workspace.id)).toHaveLength(0);

    const nonce = (first.headers['set-cookie'] as unknown as string[]).map(c => c.split(';')[0]!)
      .find(c => c.startsWith('ig_oauth_nonce=') && c.length > 'ig_oauth_nonce='.length)!;
    const second = await callback(nonce, {state: restart.searchParams.get('state')!, code: 'second'});
    expect(second.location.searchParams.get('socialResult')).toBe('select');
    await finish(`${base(workspace.id)}/connections/${second.location.searchParams.get('socialConnection')}`, user.id, [OPEN_ID]);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(DEFAULT_SCOPES);
  });

  it('a pre-deploy consent session never restarts a reconnect in a different workspace', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const foreign = await prisma.socialAccount.create({data: {workspaceId: other.workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID}});
    mockTikTok({}, OPEN_ID, null);
    const started = await begin(user.id, workspace.id);
    await makePreDeploy(started.state, {accountId: foreign.id});
    const first = await request(app).get('/tiktok/callback').set('Cookie', started.nonce).query({state: started.state, code: 'first'});
    const restarted = new URL(first.headers.location!).searchParams.get('state')!;
    expect(JSON.parse((await redis.get(`social:oauth:instagram:${restarted}`))!).accountId).toBeNull();
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it.each([
    ['publish granted', 'user.info.basic,video.publish', true],
    ['publish declined', 'user.info.basic', false],
  ])('a pre-deploy consent session honors the grant the provider reports: %s', async (_name, grant, publishable) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok({}, OPEN_ID, grant);
    const started = await begin(user.id, workspace.id);
    await makePreDeploy(started.state);
    const {location} = await callback(started.nonce, {state: started.state, code: 'code'});
    const ticket = location.searchParams.get('socialConnection');
    if (publishable) {
      expect(ticket).not.toBeNull();
      expect((await finish(`${base(workspace.id)}/connections/${ticket}`, user.id, [OPEN_ID])).status).toBe(200);
      expect((await accounts(workspace.id))[0]!.scopes).toEqual(grant.split(','));
    } else {
      expect(location.searchParams.get('socialFailure')).toBe('publish_permission_missing');
      expect(await accounts(workspace.id)).toHaveLength(0);
    }
  });
});

describe('TikTok reconnect', () => {
  it('tiktok callback reconnects the original card', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID, username: 'old',
      accessToken: encryptSocialToken('expired-token', KEY), refreshToken: encryptSocialToken('dead-refresh', KEY),
      status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED', position: 4, timezone: 'America/Sao_Paulo',
    }});
    mockTikTok();
    const {endpoint, location} = await connect(user.id, workspace.id, {accountId: old.id});
    expect(location.searchParams.get('socialAccount')).toBe(old.id);
    const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
    expect(offer.body.data).toMatchObject({accountId: old.id, identities: [{id: OPEN_ID, locked: false}]});
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    const all = await accounts(workspace.id);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({id: old.id, username: 'tiktoker', status: 'CONNECTED', errorMessage: null, position: 4, timezone: 'America/Sao_Paulo'});
    expect(decryptSocialToken(all[0]!.accessToken!, KEY)).toBe('tt-access');
    expect(decryptSocialToken(all[0]!.refreshToken!, KEY)).toBe('tt-refresh');
  });

  it('a reconnect offers only the card being reconnected and updates it', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID, status: 'DISCONNECTED'}});
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id, {accountId: old.id});
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).body.data.identities).toHaveLength(1);
    expect((await finish(endpoint, user.id, ['999'])).status).toBe(400);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    expect((await accounts(workspace.id))[0]!.status).toBe('CONNECTED');
  });

  it('tiktok reconnect that authorizes another account says so instead of connecting', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID, username: 'old'}});
    mockTikTok({}, 'tiktok999');
    const {location, ticket} = await connect(user.id, workspace.id, {accountId: old.id});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('wrong_account');
    expect(ticket).toBeNull();
    const all = await accounts(workspace.id);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({id: old.id, platformUserId: OPEN_ID, username: 'old'});
  });

  it('refuses to finish a reconnect when the card was removed in the meantime', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID}});
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id, {accountId: old.id});
    await prisma.socialAccount.delete({where: {id: old.id}});
    const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
    expect(offer.body.data.accountId).toBeNull();
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it.each(['other workspace', 'other network'])('ignores a reconnect account from %s', async origin => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const foreign = await prisma.socialAccount.create({data: origin === 'other workspace'
      ? {workspaceId: other.workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID}
      : {workspaceId: workspace.id, platform: 'THREADS', platformUserId: OPEN_ID}});
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id, {accountId: foreign.id});
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).body.data.accountId).toBeNull();
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: foreign.id}})).toMatchObject({accessToken: null});
  });
});

describe('TikTok confirmation', () => {
  it.each(['CONNECTED', 'TOKEN_EXPIRED', 'DISCONNECTED'] as const)('an identity already connected on this platform is shown locked and cannot be picked: %s', async status => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const existing = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID, status, accessToken: encryptSocialToken('kept', KEY),
    }});
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
    expect(offer.body.data.identities).toEqual([expect.objectContaining({id: OPEN_ID, locked: true})]);
    expect(JSON.stringify(offer.body)).not.toMatch(/token/i);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(400);
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: existing.id}})).toMatchObject({status, accessToken: existing.accessToken});
  });

  it('the confirmation shows the identity without its tokens and pre-checks the single one', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
    expect(offer.body.data.identities).toHaveLength(1);
    expect(JSON.stringify(offer.body)).not.toMatch(/tt-access|tt-refresh|accessToken|refreshToken/);
  });

  it('finish refuses an identity the network did not offer and connects nothing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    for (const identities of [['unoffered'], [], [OPEN_ID, 'unoffered'], [OPEN_ID, OPEN_ID]]) {
      expect((await finish(endpoint, user.id, identities)).status).toBe(400);
    }
    expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({})).status).toBe(400);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('a second finish after the first one does not connect again', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(404);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it('consumes a confirmation only once when finishes race', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    const statuses = (await Promise.all([1, 2].map(() => finish(endpoint, user.id, [OPEN_ID])))).map(r => r.status).sort();
    // The loser is told the confirmation is gone (404), or that the profile is now held (400) when it read after the winner saved.
    expect(statuses[0]).toBe(200);
    expect([400, 404]).toContain(statuses[1]);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it('finish after the pending connection expired connects nothing and shows the expired state', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockTikTok();
    const {endpoint, ticket} = await connect(user.id, workspace.id);
    await redis.del(`social:oauth:tiktok:selection:${ticket}`);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(404);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(404);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('a confirmation belongs to the user and the workspace that started it', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    await prisma.membership.create({data: {userId: other.user.id, workspaceId: workspace.id, role: 'ADMIN'}});
    mockTikTok();
    const {ticket} = await connect(user.id, workspace.id);
    expect((await request(app).get(`${base(workspace.id)}/connections/${ticket}`).set('Cookie', cookie(other.user.id))).status).toBe(404);
    expect((await request(app).get(`${base(other.workspace.id)}/connections/${ticket}`).set('Cookie', cookie(other.user.id))).status).toBe(404);
    expect((await request(app).get(`${base(workspace.id)}/connections/not-a-ticket`).set('Cookie', cookie(user.id))).status).toBe(404);
  });

  it('several channels connect one after another with no cap', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    for (const id of ['11', '22', '33', '44']) {
      mockTikTok({}, id);
      const {endpoint} = await connect(user.id, workspace.id);
      expect((await finish(endpoint, user.id, [id])).status).toBe(200);
    }
    expect(await accounts(workspace.id)).toHaveLength(4);
  });

  it('keeps a TikTok identity separate from the same id on another network', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'THREADS', platformUserId: OPEN_ID}});
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).body.data.identities[0].locked).toBe(false);
    expect((await finish(endpoint, user.id, [OPEN_ID])).status).toBe(200);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(2);
  });
});

describe('TikTok channels', () => {
  it('lists TikTok accounts without credentials and disconnects only the selected one', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const [first, second] = await Promise.all(['1', '2'].map(id => prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: id, username: `user${id}`,
      accessToken: encryptSocialToken(`secret-${id}`, KEY), refreshToken: encryptSocialToken(`refresh-${id}`, KEY),
      scopes: ['user.info.basic', 'video.publish'], tokenExpiresAt: new Date(Date.now() + 86_400_000),
    }})));
    const listed = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', cookie(user.id));
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toMatch(/secret-|refresh-|accessToken|refreshToken/);
    expect(listed.body.data).toHaveLength(2);
    expect(listed.body.data[0]).toMatchObject({
      platform: 'TIKTOK', webhookSubscribed: false,
      capabilities: {refresh: true, webhooks: false, publish: true, insights: false},
      automation: {mode: 'OFF', available: false},
    });
    expect((await request(app).delete(`/workspaces/${workspace.id}/social-channels/${first!.id}`).set('Cookie', cookie(user.id))).status).toBe(204);
    const [gone, kept] = await Promise.all([first, second].map(row => prisma.socialAccount.findUniqueOrThrow({where: {id: row!.id}})));
    expect(gone).toMatchObject({status: 'DISCONNECTED', accessToken: null, refreshToken: null, tokenExpiresAt: null});
    expect(gone.disconnectedAt).not.toBeNull();
    expect(kept).toMatchObject({status: 'CONNECTED', accessToken: second!.accessToken, refreshToken: second!.refreshToken});
    expect((await request(app).delete(`/workspaces/${workspace.id}/social-channels/${first!.id}`).set('Cookie', cookie(user.id))).status).toBe(204);
  });

  it('a disconnected TikTok account can be reconnected from its own card', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const row = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID, status: 'DISCONNECTED', disconnectedAt: new Date()}});
    mockTikTok();
    const {endpoint} = await connect(user.id, workspace.id, {accountId: row.id});
    await finish(endpoint, user.id, [OPEN_ID]);
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: row.id}})).toMatchObject({status: 'CONNECTED', disconnectedAt: null});
  });

  it('a member without management rights sees the channel but cannot disconnect it', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const row = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: OPEN_ID}});
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    expect((await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', cookie(user.id))).status).toBe(200);
    expect((await request(app).delete(`/workspaces/${workspace.id}/social-channels/${row.id}`).set('Cookie', cookie(user.id))).status).toBe(403);
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: row.id}})).toMatchObject({status: 'CONNECTED'});
  });
});
