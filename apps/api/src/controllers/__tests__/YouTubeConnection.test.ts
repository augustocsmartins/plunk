import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {redis} from '../../database/redis.js';
import {HttpException} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {YOUTUBE_DEFAULT_SCOPES, YOUTUBE_SCOPE} from '../../services/social/YouTubeAdapter.js';
import {decryptSocialToken} from '../../services/social/socialTokenCrypto.js';
import {FacebookOAuth} from '../FacebookOAuth.js';
import {SocialChannels} from '../SocialChannels.js';
import {ThreadsOAuth} from '../ThreadsOAuth.js';
import {TikTokOAuth} from '../TikTokOAuth.js';
import {YouTubeOAuth} from '../YouTubeOAuth.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new SocialChannels(), new YouTubeOAuth(), new TikTokOAuth(), new ThreadsOAuth(), new FacebookOAuth()]);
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
const {UPLOAD, READ, ANALYTICS} = YOUTUBE_SCOPE;
const DEFAULT_SCOPES = [...YOUTUBE_DEFAULT_SCOPES];
const base = (workspaceId: string) => `/workspaces/${workspaceId}/social-channels/youtube`;

type RawChannel = {id: string; snippet?: Record<string, unknown>; statistics?: Record<string, unknown>};
const channelItem = (id: string, customUrl: string | null = `@${id.toLowerCase()}`, title = `Channel ${id}`): RawChannel => ({
  id, snippet: {title, description: 'About', ...(customUrl ? {customUrl} : {}), thumbnails: {default: {url: `https://img.example.com/${id}.jpg`}}},
  statistics: {subscriberCount: 1000},
});
type Handlers = Partial<{token: () => Response | Promise<Response>; channels: (url: URL) => Response | Promise<Response>}>;

/** Mocks Google's token and YouTube Data endpoints by path; every other request fails the test. */
function mockGoogle(overrides: Handlers = {}, items: RawChannel[] = [channelItem('UC_one', '@mychannel')], grant: string | null = DEFAULT_SCOPES.join(' ')) {
  const calls: Array<{url: URL; init?: RequestInit}> = [];
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push({url, init});
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token') {
      return (overrides.token ?? (() => Response.json({
        access_token: 'yt-access', refresh_token: 'yt-refresh', expires_in: 3600, token_type: 'Bearer', ...(grant === null ? {} : {scope: grant}),
      })))();
    }
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/youtube/v3/channels') {
      return (overrides.channels ?? (() => Response.json({items})))(url);
    }
    throw new Error(`Unexpected request: ${url.hostname}${url.pathname}`);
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
  const response = await request(app).get('/youtube/callback').set('Cookie', nonce).query(query);
  expect(response.status).toBe(302);
  return {response, location: new URL(response.headers.location!)};
}

/** Start, return from Google, and keep the offer's ticket. */
async function connect(userId: string, workspaceId: string, start: object = {}) {
  const started = await begin(userId, workspaceId, start);
  const returned = await callback(started.nonce, {state: started.state, code: 'code'});
  const ticket = returned.location.searchParams.get('socialConnection');
  return {...started, ...returned, ticket, endpoint: `${base(workspaceId)}/connections/${ticket}`};
}

const finish = (endpoint: string, userId: string, identities: string[]) =>
  request(app).post(endpoint).set('Cookie', cookie(userId)).send({identities});
const accounts = (workspaceId: string) => prisma.socialAccount.findMany({where: {workspaceId, platform: 'YOUTUBE'}, orderBy: {platformUserId: 'asc'}});
const offerOf = (endpoint: string, userId: string) => request(app).get(endpoint).set('Cookie', cookie(userId));

function stubEnv(extra: Record<string, string> = {}) {
  vi.stubEnv('YOUTUBE_ENABLED', 'true');
  vi.stubEnv('YOUTUBE_CLIENT_ID', 'google-client.apps.googleusercontent.com');
  vi.stubEnv('YOUTUBE_CLIENT_SECRET', 'google-secret');
  vi.stubEnv('YOUTUBE_SCOPES', '');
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

describe('YouTube authorization', () => {
  it('youtube authorize url offers the account chooser', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {url} = await begin(user.id, workspace.id);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('prompt')).toBe('select_account consent');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.search).toContain('prompt=select_account+consent');
  });

  it('youtube connect redirects to oauth provider and remembers the workspace', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {url, state} = await begin(user.id, workspace.id);
    expect(url.searchParams.get('client_id')).toBe('google-client.apps.googleusercontent.com');
    expect(url.searchParams.get('redirect_uri')).toBe('https://api.example.com/youtube/callback');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe(DEFAULT_SCOPES.join(' '));
    expect(JSON.parse((await redis.get(`social:oauth:instagram:${state}`))!)).toMatchObject({
      userId: user.id, workspaceId: workspace.id, provider: 'YOUTUBE', requestedScopes: DEFAULT_SCOPES,
    });
    expect(url.toString()).not.toContain('google-secret');
  });

  it('youtube connect requests scopes from config', async () => {
    stubEnv({YOUTUBE_SCOPES: `${UPLOAD[0]},${READ[0]}`});
    const {user, workspace} = await factories.createUserWithWorkspace();
    expect((await begin(user.id, workspace.id)).url.searchParams.get('scope')).toBe(`${UPLOAD[0]} ${READ[0]}`);
  });

  it('connect asks for required scopes even when the env leaves them out', async () => {
    stubEnv({YOUTUBE_SCOPES: 'test.sentinel'});
    const {user, workspace} = await factories.createUserWithWorkspace();
    const scopes = (await begin(user.id, workspace.id)).url.searchParams.get('scope')!.split(' ');
    expect(scopes).toEqual(expect.arrayContaining(['test.sentinel', UPLOAD[0], READ[0]]));
    expect(scopes).not.toContain(ANALYTICS[0]);
  });

  it('reads the scope override separated by commas or spaces and falls back when blank', async () => {
    stubEnv({YOUTUBE_SCOPES: `${UPLOAD[0]} ${READ[0]}, ${ANALYTICS[0]}`});
    const {user, workspace} = await factories.createUserWithWorkspace();
    expect((await begin(user.id, workspace.id)).url.searchParams.get('scope')).toBe(`${UPLOAD[0]} ${READ[0]} ${ANALYTICS[0]}`);
    stubEnv({YOUTUBE_SCOPES: '   '});
    expect((await begin(user.id, workspace.id)).url.searchParams.get('scope')).toBe(DEFAULT_SCOPES.join(' '));
  });

  it.each([false, true])('the account chooser is always requested and switching adds nothing else: switch=%s', async switchAccount => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {url} = await begin(user.id, workspace.id, {switchAccount});
    expect(url.searchParams.get('prompt')).toBe('select_account consent');
    const text = decodeURIComponent(url.toString());
    for (const forbidden of ['force_login', 'force_reauth', 'reauthenticate', 'auth_type', 'switch=', 'login_hint']) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('youtube connect carries a reconnect id into the session only for this workspace and network', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const own = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'YOUTUBE', platformUserId: '1'}});
    const foreign = await prisma.socialAccount.create({data: {workspaceId: other.workspace.id, platform: 'YOUTUBE', platformUserId: '2'}});
    const instagram = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '3'}});
    const stored = async (accountId: string) => JSON.parse((await redis.get(`social:oauth:instagram:${(await begin(user.id, workspace.id, {accountId})).state}`))!);
    expect((await stored(own.id)).accountId).toBe(own.id);
    expect((await stored(foreign.id)).accountId).toBeNull();
    expect((await stored(instagram.id)).accountId).toBeNull();
  });
});

describe('YouTube connection guards', () => {
  it('refuses to start for a member without management rights', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    const response = await request(app).post(`${base(workspace.id)}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(403);
  });

  it('allows a workspace administrator who is not the owner to start and finish a connection', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'ADMIN'}});
    mockGoogle();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['UC_one'])).status).toBe(200);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it.each(['YOUTUBE_ENABLED', 'YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'])('refuses to start a disabled or unconfigured network even for the owner: %s', async name => {
    stubEnv({[name]: name === 'YOUTUBE_ENABLED' ? 'false' : ''});
    const {user, workspace} = await factories.createUserWithWorkspace();
    const response = await request(app).post(`${base(workspace.id)}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(404);
    expect((await request(app).get('/youtube/callback').query({code: 'x', state: 'y'})).status).toBe(404);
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

  it('youtube callback fails with expired session: no connect session shows the expired page and exchanges nothing', async () => {
    const {fetch} = mockGoogle();
    const {location} = await callback('ig_oauth_nonce=unknown', {code: 'code', state: 'f'.repeat(64)});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('an expired callback does not fail a connection another network has pending', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle();
    const pending = await connect(user.id, workspace.id);
    expect(pending.ticket).not.toBeNull();
    await callback('ig_oauth_nonce=unknown', {code: 'code', state: 'f'.repeat(64)});
    expect(await redis.get(`social:oauth:youtube:selection:${pending.ticket}`)).not.toBeNull();
    expect((await offerOf(pending.endpoint, user.id)).status).toBe(200);
  });

  it('a lost youtube session leaves no oauth state behind', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockGoogle();
    const started = await begin(user.id, workspace.id);
    const response = await request(app).get('/youtube/callback').query({state: started.state, code: 'code'});
    expect(new URL(response.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(await redis.get(`social:oauth:instagram:${started.state}`)).toBeNull();
    expect(await redis.get(`social:oauth:youtube:owner:${workspace.id}:${user.id}`)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a callback for a user who lost the right to manage channels connects nothing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockGoogle();
    const started = await begin(user.id, workspace.id);
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    const {location} = await callback(started.nonce, {state: started.state, code: 'code'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it.each(['demoted', 'removed'] as const)('finish by a user who lost the right after the page loaded connects nothing: %s', async change => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await offerOf(endpoint, user.id)).status).toBe(200);
    if (change === 'demoted') await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    else await prisma.membership.deleteMany({where: {userId: user.id, workspaceId: workspace.id}});
    expect((await finish(endpoint, user.id, ['UC_one'])).status).toBe(change === 'removed' ? 404 : 403);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('refuses confirmation after YouTube is disabled since the start', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle();
    const {endpoint} = await connect(user.id, workspace.id);
    stubEnv({YOUTUBE_ENABLED: 'false'});
    expect((await offerOf(endpoint, user.id)).status).toBe(404);
    expect((await finish(endpoint, user.id, ['UC_one'])).status).toBe(404);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('youtube callback fails with invalid state and never reaches the provider', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockGoogle();
    const started = await begin(user.id, workspace.id);
    const altered = started.state.slice(0, -1) + (started.state.endsWith('0') ? '1' : '0');
    const {location} = await callback(started.nonce, {state: altered, code: 'code'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('a state from another browser is refused', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockGoogle();
    const started = await begin(user.id, workspace.id);
    const {location} = await callback('ig_oauth_nonce=' + 'b'.repeat(64), {state: started.state, code: 'code'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a state issued for another network is not accepted by the YouTube callback, nor the reverse', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    vi.stubEnv('TIKTOK_ENABLED', 'true');
    vi.stubEnv('TIKTOK_CLIENT_ID', 'awclient123');
    vi.stubEnv('TIKTOK_CLIENT_SECRET', 'tiktok-secret');
    const {fetch} = mockGoogle();
    const tiktok = await request(app).post(`/workspaces/${workspace.id}/social-channels/tiktok/connect`).set('Cookie', cookie(user.id)).send({});
    const state = new URL(tiktok.body.data.url).searchParams.get('state')!;
    const nonce = (tiktok.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    expect((await callback(nonce, {state, code: 'code'})).location.searchParams.get('socialResult')).toBe('error');
    const youtube = await begin(user.id, workspace.id);
    const reverse = await request(app).get('/tiktok/callback').set('Cookie', youtube.nonce).query({state: youtube.state, code: 'code'});
    expect(new URL(reverse.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a callback replayed after it was used is refused because its state is spent', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockGoogle();
    const started = await begin(user.id, workspace.id);
    expect((await callback(started.nonce, {state: started.state, code: 'code'})).location.searchParams.get('socialResult')).toBe('select');
    const calls = fetch.mock.calls.length;
    expect((await callback(started.nonce, {state: started.state, code: 'code'})).location.searchParams.get('socialResult')).toBe('error');
    expect(fetch.mock.calls.length).toBe(calls);
  });

  it.each([{error: 'access_denied'}, {error: 'access_denied', error_description: 'User cancelled'}])(
    'a user who cancels the consent screen sees the cancelled state without a token exchange: %j', async query => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const {fetch} = mockGoogle();
      const started = await begin(user.id, workspace.id);
      const {location} = await callback(started.nonce, {state: started.state, ...query});
      expect(location.searchParams.get('socialResult')).toBe('cancelled');
      expect(location.searchParams.get('socialPlatform')).toBe('YOUTUBE');
      expect(fetch).not.toHaveBeenCalled();
      expect(await accounts(workspace.id)).toHaveLength(0);
    });

  it('a provider error that is not a cancel still reports a failed connect', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockGoogle();
    const started = await begin(user.id, workspace.id);
    const {location} = await callback(started.nonce, {state: started.state, error: 'server_error'});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a callback without a code reports a failed connect without a token exchange', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockGoogle();
    const started = await begin(user.id, workspace.id);
    const {location} = await callback(started.nonce, {state: started.state});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a cancelled consent keeps where to return for the retry and connects nothing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'YOUTUBE', platformUserId: 'UC_one'}});
    mockGoogle();
    const started = await begin(user.id, workspace.id, {accountId: old.id});
    const {location} = await callback(started.nonce, {state: started.state, error: 'access_denied'});
    expect(location.searchParams.get('socialResult')).toBe('cancelled');
    expect(location.searchParams.get('socialAccount')).toBe(old.id);
    expect(location.searchParams.get('workspaceId')).toBe(workspace.id);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it('a connection that stops forgets the tokens it was offered', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle();
    const first = await connect(user.id, workspace.id);
    expect(await redis.get(`social:oauth:youtube:selection:${first.ticket}`)).not.toBeNull();
    const restart = await begin(user.id, workspace.id);
    expect((await callback(restart.nonce, {state: restart.state, error: 'access_denied'})).location.searchParams.get('socialResult')).toBe('cancelled');
    expect(await redis.get(`social:oauth:youtube:selection:${first.ticket}`)).toBeNull();
    expect(await redis.get(`social:oauth:youtube:owner:${workspace.id}:${user.id}`)).toBeNull();
    expect((await offerOf(first.endpoint, user.id)).status).toBe(404);
  });

  it.each([false, true])('starting a new connection drops the channels an abandoned one left: switch=%s', async switchAccount => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle();
    const first = await connect(user.id, workspace.id);
    await begin(user.id, workspace.id, {switchAccount});
    expect(await redis.get(`social:oauth:youtube:selection:${first.ticket}`)).toBeNull();
    expect((await finish(first.endpoint, user.id, ['UC_one'])).status).toBe(404);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('every connect route points at an action: start, offer, finish and callback respond', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await offerOf(endpoint, user.id)).status).toBe(200);
    expect((await finish(endpoint, user.id, ['UC_one'])).status).toBe(200);
    expect((await request(app).get('/youtube/callback').query({state: 'x'})).status).toBe(302);
  });

  it('a pending connection of another network is not finished from this page', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle();
    const {ticket} = await connect(user.id, workspace.id);
    for (const network of ['facebook', 'instagram', 'threads', 'tiktok']) {
      const path = `/workspaces/${workspace.id}/social-channels/${network}/connections/${ticket}`;
      expect((await request(app).get(path).set('Cookie', cookie(user.id))).status).toBe(404);
      expect((await request(app).post(path).set('Cookie', cookie(user.id)).send({identities: ['UC_one']})).status).toBe(404);
    }
    expect((await finish(`${base(workspace.id)}/connections/${ticket}`, user.id, ['UC_one'])).status).toBe(200);
  });

  it('the confirmation of a connection is a session request, never a plain form post', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await request(app).post(endpoint).send({identities: ['UC_one']})).status).toBe(401);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });
});

describe('YouTube OAuth callback', () => {
  it('youtube oauth callback creates account with single channel', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockGoogle({}, [{
      id: 'UC_channel_123', snippet: {title: 'My YouTube Channel', description: 'Channel description', customUrl: '@mychannel', thumbnails: {default: {url: null}}},
      statistics: {subscriberCount: 1000},
    }]);
    const {location, endpoint, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialResult')).toBe('select');
    expect(location.searchParams.get('socialPlatform')).toBe('YOUTUBE');
    expect(location.searchParams.get('workspaceId')).toBe(workspace.id);
    expect(ticket).toMatch(/^[a-f0-9]{64}$/);
    expect(await accounts(workspace.id)).toHaveLength(0);
    expect(mocked.paths()).toEqual(['/token', '/youtube/v3/channels']);

    const offer = await offerOf(endpoint, user.id);
    expect(offer.headers['cache-control']).toBe('no-store');
    expect(offer.body.data).toEqual({accountId: null, identities: [
      {id: 'UC_channel_123', username: 'mychannel', displayName: 'My YouTube Channel', avatarUrl: null, locked: false},
    ]});
    expect(JSON.stringify(offer.body)).not.toMatch(/yt-access|yt-refresh/);

    expect((await finish(endpoint, user.id, ['UC_channel_123'])).status).toBe(200);
    const [account] = await accounts(workspace.id);
    expect(account).toMatchObject({
      platformUserId: 'UC_channel_123', username: 'mychannel', displayName: 'My YouTube Channel',
      status: 'CONNECTED', errorMessage: null, disconnectedAt: null,
    });
    expect(decryptSocialToken(account!.accessToken!, KEY)).toBe('yt-access');
    expect(decryptSocialToken(account!.refreshToken!, KEY)).toBe('yt-refresh');
    expect(account!.accessToken).not.toContain('yt-access');
    expect(account!.scopes).toEqual(DEFAULT_SCOPES);
    expect(account!.meta).toMatchObject({channelId: 'UC_channel_123'});
    expect(account!.lastVerifiedAt).not.toBeNull();
    const ttl = account!.tokenExpiresAt!.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(3_500_000);
    expect(ttl).toBeLessThanOrEqual(3_600_000);
    const listed = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', cookie(user.id));
    expect(listed.body.data[0]).toMatchObject({platform: 'YOUTUBE', username: 'mychannel', status: 'CONNECTED', capabilities: {refresh: true, publish: true, insights: true, webhooks: false}});
    expect(JSON.stringify(listed.body)).not.toMatch(/yt-|accessToken|refreshToken/);
  });

  it('exchanges the code with the configured credentials and lists the channels the login owns', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const mocked = mockGoogle();
    await connect(user.id, workspace.id);
    const [exchange, channels] = mocked.calls;
    expect(exchange!.init?.method).toBe('POST');
    expect(Object.fromEntries(new URLSearchParams(String(exchange!.init!.body)))).toEqual({
      grant_type: 'authorization_code', code: 'code', client_id: 'google-client.apps.googleusercontent.com', client_secret: 'google-secret',
      redirect_uri: 'https://api.example.com/youtube/callback',
    });
    expect(Object.fromEntries(channels!.url.searchParams)).toEqual({part: 'snippet,contentDetails,statistics', mine: 'true'});
    expect((channels!.init!.headers as Record<string, string>).Authorization).toBe('Bearer yt-access');
  });

  it('a channel without a custom url is named by its id', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle({}, [channelItem('UC_plain', null)]);
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await offerOf(endpoint, user.id)).body.data.identities[0]).toMatchObject({username: 'UC_plain'});
  });

  it('youtube offers every channel google returns and connects the one picked', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle({}, [channelItem('UC_channel_1'), channelItem('UC_channel_2')]);
    const {endpoint} = await connect(user.id, workspace.id);
    const offer = await offerOf(endpoint, user.id);
    expect(offer.body.data.identities.map((identity: {id: string}) => identity.id)).toEqual(['UC_channel_1', 'UC_channel_2']);
    expect((await finish(endpoint, user.id, ['UC_channel_2'])).status).toBe(200);
    expect((await accounts(workspace.id)).map(account => account.platformUserId)).toEqual(['UC_channel_2']);
  });

  it('every channel picked connects with the credentials of the one login', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle({}, [channelItem('UC_channel_1'), channelItem('UC_channel_2')]);
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['UC_channel_1', 'UC_channel_2'])).status).toBe(200);
    const stored = await accounts(workspace.id);
    expect(stored.map(account => account.platformUserId)).toEqual(['UC_channel_1', 'UC_channel_2']);
    for (const account of stored) {
      expect(decryptSocialToken(account.accessToken!, KEY)).toBe('yt-access');
      expect(decryptSocialToken(account.refreshToken!, KEY)).toBe('yt-refresh');
    }
  });

  it('youtube callback fails when no channels found', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle({}, []);
    const {location, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('no_youtube_channels');
    expect(ticket).toBeNull();
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it.each([401, 403, 500])('a failed channel lookup offers no channel: %i', async status => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle({channels: () => Response.json({error: {message: 'nope'}}, {status})});
    const {location} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialFailure')).toBe('no_youtube_channels');
  });

  it('a channel lookup that never answers offers no channel', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle({channels: () => { throw new TypeError('offline'); }});
    const {location} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialFailure')).toBe('no_youtube_channels');
  });

  it('user can connect multiple youtube accounts', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'YOUTUBE', platformUserId: 'UC_channel_123'}});
    mockGoogle({}, [channelItem('UC_another_channel', '@anotherchannel')]);
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['UC_another_channel'])).status).toBe(200);
    expect(await accounts(workspace.id)).toHaveLength(2);
  });

  it.each([
    ['the token exchange is rejected', () => ({token: () => Response.json({error: 'invalid_grant'}, {status: 400})})],
    ['Google is unavailable', () => ({token: () => new Response('busy', {status: 503})})],
    ['the answer is unreadable', () => ({token: () => new Response('not json', {status: 200})})],
    ['the answer carries no access token', () => ({token: () => Response.json({expires_in: 3600})})],
    ['the network fails', () => ({token: () => { throw new TypeError('offline'); }})],
  ])('youtube callback handles oauth errors gracefully when %s', async (_name, handlers) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle(handlers());
    const {location, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('error_connecting');
    expect(ticket).toBeNull();
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('youtube skips an already connected channel and takes the next one', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'YOUTUBE', platformUserId: 'UC_taken'}});
    mockGoogle({}, [channelItem('UC_taken'), channelItem('UC_free')]);
    const {endpoint} = await connect(user.id, workspace.id);
    const offer = await offerOf(endpoint, user.id);
    expect(offer.body.data.identities.map((i: {id: string; locked: boolean}) => [i.id, i.locked])).toEqual([['UC_taken', true], ['UC_free', false]]);
    expect((await finish(endpoint, user.id, ['UC_taken'])).status).toBe(400);
    expect((await finish(endpoint, user.id, ['UC_free'])).status).toBe(200);
    expect((await accounts(workspace.id)).map(account => account.platformUserId)).toEqual(['UC_free', 'UC_taken']);
  });

  it.each([
    ['nothing picked', [] as string[]],
    ['a channel Google did not offer', ['UC_other']],
    ['a duplicated channel', ['UC_one', 'UC_one']],
  ])('finish refuses a selection with %s and connects nothing', async (_name, ids) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ids)).status).toBe(400);
    expect(await accounts(workspace.id)).toHaveLength(0);
    expect((await offerOf(endpoint, user.id)).status).toBe(200);
  });

  it('a second finish after the first one does not connect again', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle();
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['UC_one'])).status).toBe(200);
    expect((await finish(endpoint, user.id, ['UC_one'])).status).toBe(404);
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it('an offer belongs to the user and workspace that started it, and expires', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    mockGoogle();
    const {endpoint, ticket} = await connect(user.id, workspace.id);
    expect((await offerOf(`${base(other.workspace.id)}/connections/${ticket}`, other.user.id)).status).toBe(404);
    await redis.del(`social:oauth:youtube:selection:${ticket}`);
    expect((await offerOf(endpoint, user.id)).status).toBe(404);
    expect((await finish(endpoint, user.id, ['UC_one'])).status).toBe(404);
  });
});

describe('YouTube reconnect', () => {
  const existing = (workspaceId: string, platformUserId: string, extra: object = {}) => prisma.socialAccount.create({data: {
    workspaceId, platform: 'YOUTUBE', platformUserId, username: 'old', accessToken: 'expired-token', status: 'TOKEN_EXPIRED', ...extra,
  }});

  it('youtube reconnect keeps the original card for a single channel', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const account = await existing(workspace.id, 'UC_channel_123');
    mockGoogle({}, [channelItem('UC_channel_123', '@mychannel', 'My YouTube Channel')]);
    const {endpoint, location} = await connect(user.id, workspace.id, {accountId: account.id});
    expect(location.searchParams.get('socialAccount')).toBe(account.id);
    expect((await offerOf(endpoint, user.id)).body.data).toMatchObject({accountId: account.id, identities: [{id: 'UC_channel_123', locked: false}]});
    expect((await finish(endpoint, user.id, ['UC_channel_123'])).status).toBe(200);
    const stored = await accounts(workspace.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({id: account.id, username: 'mychannel', status: 'CONNECTED'});
    expect(decryptSocialToken(stored[0]!.accessToken!, KEY)).toBe('yt-access');
  });

  it('youtube reconnect shows channel_not_found when the channel is missing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const account = await existing(workspace.id, 'UC_missing');
    mockGoogle({}, [channelItem('UC_other')]);
    const {location, ticket} = await connect(user.id, workspace.id, {accountId: account.id});
    expect(location.searchParams.get('socialResult')).toBe('error');
    expect(location.searchParams.get('socialFailure')).toBe('channel_not_found');
    expect(ticket).toBeNull();
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it('youtube reconnect narrows a multi channel response to its own card', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const account = await existing(workspace.id, 'UC_target');
    // The reconnect target is deliberately not first: without the narrowing the other channel would connect.
    mockGoogle({}, [channelItem('UC_other'), channelItem('UC_target', '@target')]);
    const {endpoint} = await connect(user.id, workspace.id, {accountId: account.id});
    const offer = await offerOf(endpoint, user.id);
    expect(offer.body.data.identities.map((identity: {id: string}) => identity.id)).toEqual(['UC_target']);
    expect((await finish(endpoint, user.id, ['UC_other'])).status).toBe(400);
    expect((await finish(endpoint, user.id, ['UC_target'])).status).toBe(200);
    const stored = await accounts(workspace.id);
    expect(stored.map(item => item.platformUserId)).toEqual(['UC_target']);
    expect(stored[0]).toMatchObject({id: account.id, username: 'target', status: 'CONNECTED'});
  });

  it('a reconnect whose card was disconnected since the start offers every channel again', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const account = await existing(workspace.id, 'UC_target');
    mockGoogle({}, [channelItem('UC_target'), channelItem('UC_fresh')]);
    const {endpoint} = await connect(user.id, workspace.id, {accountId: account.id});
    await prisma.socialAccount.delete({where: {id: account.id}});
    const offer = await offerOf(endpoint, user.id);
    expect(offer.body.data).toMatchObject({accountId: null});
    expect(offer.body.data.identities).toHaveLength(2);
  });

  it('a reconnect that left out the publish scope keeps the account as it was', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const account = await existing(workspace.id, 'UC_one', {scopes: [UPLOAD[0]], status: 'CONNECTED'});
    mockGoogle({}, [channelItem('UC_one')], READ[0]);
    const {location, ticket} = await connect(user.id, workspace.id, {accountId: account.id});
    expect(location.searchParams.get('socialFailure')).toBe('publish_permission_missing');
    expect(ticket).toBeNull();
    expect(await prisma.socialAccount.findUnique({where: {id: account.id}})).toMatchObject({accessToken: 'expired-token', scopes: [UPLOAD[0]]});
  });
});

describe('YouTube granted scopes', () => {
  it('a login that granted the required and optional scopes connects with the granted scopes stored', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle({}, [channelItem('UC_one')], [UPLOAD[0], READ[0], ANALYTICS[0]].join(' '));
    const {endpoint} = await connect(user.id, workspace.id);
    await finish(endpoint, user.id, ['UC_one']);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual([UPLOAD[0], READ[0], ANALYTICS[0]]);
  });

  it('a login that left out the publish scope is refused and stores nothing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {paths} = mockGoogle({}, [channelItem('UC_one')], [READ[0], ANALYTICS[0]].join(' '));
    const {location, ticket} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialFailure')).toBe('publish_permission_missing');
    expect(ticket).toBeNull();
    expect(paths()).toEqual(['/token']);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('a login that left out an optional scope connects and records it as missing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle({}, [channelItem('UC_one')], [UPLOAD[0], READ[0]].join(' '));
    const {endpoint} = await connect(user.id, workspace.id);
    expect((await finish(endpoint, user.id, ['UC_one'])).status).toBe(200);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual([UPLOAD[0], READ[0]]);
  });

  it.each([UPLOAD[1]!, UPLOAD[2]!, UPLOAD[3]!])('a YouTube grant with an alternative upload scope connects: %s', async scope => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle({}, [channelItem('UC_one')], scope);
    const {location, endpoint} = await connect(user.id, workspace.id);
    expect(location.searchParams.get('socialFailure')).toBeNull();
    expect((await finish(endpoint, user.id, ['UC_one'])).status).toBe(200);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual([scope]);
    const listed = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', cookie(user.id));
    expect(listed.body.data[0].capabilities).toMatchObject({publish: true});
  });

  it('a network that reports no scopes keeps the requested ones', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle({}, [channelItem('UC_one')], null);
    const {endpoint} = await connect(user.id, workspace.id);
    await finish(endpoint, user.id, ['UC_one']);
    expect((await accounts(workspace.id))[0]!.scopes).toEqual(DEFAULT_SCOPES);
  });

  it('a pre-deploy consent session with no reported grant restarts consent and then connects', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {fetch} = mockGoogle({}, [channelItem('UC_one')], null);
    const started = await begin(user.id, workspace.id);
    await makePreDeploy(started.state);
    const restarted = await request(app).get('/youtube/callback').set('Cookie', started.nonce).query({state: started.state, code: 'code'});
    expect(restarted.status).toBe(302);
    expect(new URL(restarted.headers.location!).origin).toBe('https://accounts.google.com');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await accounts(workspace.id)).toHaveLength(0);
    const nonce = (restarted.headers['set-cookie'] as unknown as string[]).map(c => c.split(';')[0]!)
      .find(c => c.startsWith('ig_oauth_nonce=') && c.length > 'ig_oauth_nonce='.length)!;
    const state = new URL(restarted.headers.location!).searchParams.get('state')!;
    const {location} = await callback(nonce, {state, code: 'code'});
    expect(location.searchParams.get('socialResult')).toBe('select');
  });

  it('a pre-deploy consent session honors the grant the provider reports', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle({}, [channelItem('UC_one')], READ[0]);
    const started = await begin(user.id, workspace.id);
    await makePreDeploy(started.state);
    const {location} = await callback(started.nonce, {state: started.state, code: 'code'});
    expect(location.searchParams.get('socialFailure')).toBe('publish_permission_missing');
  });

  it('a pre-deploy consent session never restarts a reconnect in a different workspace', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const foreign = await prisma.socialAccount.create({data: {workspaceId: other.workspace.id, platform: 'YOUTUBE', platformUserId: 'UC_one'}});
    mockGoogle({}, [channelItem('UC_one')], null);
    const started = await begin(user.id, workspace.id);
    await makePreDeploy(started.state, {accountId: foreign.id});
    const restarted = await request(app).get('/youtube/callback').set('Cookie', started.nonce).query({state: started.state, code: 'code'});
    const state = new URL(restarted.headers.location!).searchParams.get('state')!;
    expect(JSON.parse((await redis.get(`social:oauth:instagram:${state}`))!).accountId).toBeNull();
  });
});

describe('YouTube disconnect', () => {
  it('forgets the credentials of the channel and keeps the card', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    mockGoogle();
    const {endpoint} = await connect(user.id, workspace.id);
    await finish(endpoint, user.id, ['UC_one']);
    const [account] = await accounts(workspace.id);
    const response = await request(app).delete(`/workspaces/${workspace.id}/social-channels/${account!.id}`).set('Cookie', cookie(user.id));
    expect(response.status).toBe(204);
    expect(await prisma.socialAccount.findUnique({where: {id: account!.id}})).toMatchObject({
      status: 'DISCONNECTED', accessToken: null, refreshToken: null, tokenExpiresAt: null,
    });
  });
});
