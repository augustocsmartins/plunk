import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {HttpException} from '../../exceptions/index.js';
import {redis} from '../../database/redis.js';
import {jwt} from '../../middleware/auth.js';
import {decryptSocialToken} from '../../services/social/socialTokenCrypto.js';
import {SocialChannels} from '../SocialChannels.js';
import {FacebookOAuth} from '../FacebookOAuth.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new SocialChannels(), new FacebookOAuth()]);
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error instanceof HttpException ? error.code : 500).json({success: false});
    });
  }
  get handler() { return this.app; }
}

const app = new TestServer().handler;
const prisma = getPrismaClient();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;

describe('Facebook Pages connection', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('reopens page selection and requests business management by default', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const response = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`)
      .set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(200);
    const url = new URL(response.body.data.url);
    expect(url.origin).toBe('https://www.facebook.com');
    expect(url.searchParams.get('auth_type')).toBe('rerequest');
    expect(url.searchParams.get('scope')?.split(',')).toContain('business_management');
    expect(url.searchParams.get('state')).toBeTruthy();
  });

  it('requests reauthentication when switching Facebook accounts', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const response = await request(app).post('/workspaces/' + workspace.id + '/social-channels/facebook/connect')
      .set('Cookie', cookie(user.id)).send({switchAccount: true});
    expect(response.status).toBe(200);
    const url = new URL(response.body.data.url);
    expect(url.searchParams.get('auth_type')).toBe('rerequest,reauthenticate');
    const stored = JSON.parse((await redis.get('social:oauth:instagram:' + url.searchParams.get('state')))!);
    expect(stored.workspaceId).toBe(workspace.id);
    expect(stored.userId).toBe(user.id);
    expect(stored.provider).toBe('FACEBOOK');
  });

  it('requests read_insights and the reel cover scopes by default, as TryPost does', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const response = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`)
      .set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(200);
    const scopes = new URL(response.body.data.url).searchParams.get('scope')?.split(',');
    expect(scopes).toEqual(expect.arrayContaining(['public_profile', 'pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'read_insights', 'business_management', 'pages_read_user_content', 'pages_manage_engagement']));
  });

  it('requests only configured scopes plus required identity and publish scopes', async () => {
    vi.stubEnv('FACEBOOK_SCOPES', 'test.sentinel');
    const {user, workspace} = await factories.createUserWithWorkspace();
    const response = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`)
      .set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(200);
    const scopes = new URL(response.body.data.url).searchParams.get('scope')?.split(',');
    expect(scopes).toEqual(expect.arrayContaining(['test.sentinel', 'pages_show_list', 'pages_read_engagement', 'pages_manage_posts']));
    expect(scopes).not.toContain('business_management');
    expect(scopes).not.toContain('read_insights');
  });
});

describe('Facebook connection guards', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(['get', 'post'] as const)('requires a session for %s of a confirmation', async method => {
    const {workspace} = await factories.createUserWithWorkspace();
    const endpoint = `/workspaces/${workspace.id}/social-channels/facebook/connections/${'a'.repeat(64)}`;
    const response = await request(app)[method](endpoint).send({identities: ['page-1']});
    expect(response.status).toBe(401);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('refuses to start for a member without management rights', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    const response = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`)
      .set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(403);
  });

  it('allows an administrator to start a connection', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'ADMIN'}});
    const response = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`)
      .set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(200);
    expect(new URL(response.body.data.url).origin).toBe('https://www.facebook.com');
  });

  it('refuses to start a disabled network even for the owner', async () => {
    vi.stubEnv('FACEBOOK_ENABLED', 'false');
    const {user, workspace} = await factories.createUserWithWorkspace();
    const response = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`)
      .set('Cookie', cookie(user.id)).send({});
    expect(response.status).toBe(404);
  });

  it.each(['get', 'post'] as const)('rechecks management rights before %s of a confirmation', async method => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    const endpoint = `/workspaces/${workspace.id}/social-channels/facebook/connections/${'a'.repeat(64)}`;
    const response = await request(app)[method](endpoint).set('Cookie', cookie(user.id)).send({identities: ['page_1']});
    expect(response.status).toBe(403);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });
});

describe('Facebook callback guards', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('does not exchange a code when the connection session is missing', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const response = await request(app).get('/facebook/callback').query({code: 'code', state: 'unknown'});
    expect(response.status).toBe(302);
    expect(new URL(response.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([{error: 'access_denied', error_reason: 'user_denied'}, {error_reason: 'user_denied'}])('reports cancellation without exchanging a token: %s', async query => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const {user, workspace} = await factories.createUserWithWorkspace();
    const start = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`)
      .set('Cookie', cookie(user.id)).send({});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const response = await request(app).get('/facebook/callback')
      .set('Cookie', nonce).query({state, ...query});
    expect(response.status).toBe(302);
    expect(new URL(response.headers.location!).searchParams.get('socialResult')).toBe('cancelled');
    expect(fetch).not.toHaveBeenCalled();
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });
  it('forgets the Pages it offered when a later connection is cancelled', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', name: 'Page', access_token: 'page-token'}]});
      throw new Error(`Unexpected request: ${path}`);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    expect(await redis.get(`social:oauth:facebook:selection:${ticket}`)).not.toBeNull();
    const restart = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    const state2 = new URL(restart.body.data.url).searchParams.get('state')!;
    const nonce2 = (restart.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const cancelled = await request(app).get('/facebook/callback').set('Cookie', nonce2)
      .query({state: state2, error: 'access_denied', error_reason: 'user_denied'});
    expect(new URL(cancelled.headers.location!).searchParams.get('socialResult')).toBe('cancelled');
    expect(new URL(cancelled.headers.location!).searchParams.get('socialConnection')).toBeNull();
    expect(await redis.get(`social:oauth:facebook:selection:${ticket}`)).toBeNull();
    expect(await redis.get(`social:oauth:facebook:owner:${workspace.id}:${user.id}`)).toBeNull();
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('does not exchange a code after the user loses management rights', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const {user, workspace} = await factories.createUserWithWorkspace();
    const start = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`)
      .set('Cookie', cookie(user.id)).send({});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    const response = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    expect(response.status).toBe(302);
    expect(new URL(response.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('rejects a callback with a mismatched state without reaching Meta', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const {user, workspace} = await factories.createUserWithWorkspace();
    const start = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`)
      .set('Cookie', cookie(user.id)).send({});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const altered = state.slice(0, -1) + (state.endsWith('0') ? '1' : '0');
    const response = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state: altered, code: 'code'});
    expect(response.status).toBe(302);
    expect(new URL(response.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(fetch).not.toHaveBeenCalled();
  });

});

describe('Facebook page selection', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('FACEBOOK_SCOPES', 'pages_show_list,pages_read_engagement,pages_manage_posts');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('offers pages from both accounts pages and stores only the selected page token', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const started = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(started.status).toBe(200);
    const state = new URL(started.body.data.url).searchParams.get('state')!;
    const nonce = (started.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1', name: 'User'});
      if (path === 'me/permissions') return Response.json({data: [{permission: 'pages_show_list', status: 'granted'}]});
      if (path === 'me/accounts') return url.searchParams.has('after')
        ? Response.json({data: [{id: 'page-2', name: 'Second', username: 'second', picture: {data: {url: 'https://example.com/page.jpg'}}, access_token: 'secret-2'}]})
        : Response.json({data: [{id: 'page-1', name: 'First', username: 'first', access_token: 'secret-1'}], paging: {next: 'https://graph.facebook.com/v25.0/me/accounts?after=next'}});
      if (path === 'page-2') return Response.json({id: 'page-2', name: 'Second'});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const returned = await request(app).get('/facebook/callback').set('Cookie', nonce).query({code: 'code', state});
    expect(returned.status).toBe(302);
    const result = new URL(returned.headers.location!);
    expect(result.searchParams.get('socialResult')).toBe('select');
    const endpoint = `${base}/connections/${result.searchParams.get('socialConnection')}`;
    const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
    expect(offer.status).toBe(200);
    expect(offer.body.data.identities).toEqual([
      expect.objectContaining({id: 'page-1'}), expect.objectContaining({id: 'page-2', avatarUrl: 'https://example.com/page.jpg'}),
    ]);
    expect(JSON.stringify(offer.body)).not.toMatch(/secret-1|secret-2|user-token/);
    vi.stubEnv('INSTAGRAM_WEBHOOK_VERIFY_TOKEN', 'verify');
    const instagramEndpoint = endpoint.replace('/facebook/', '/instagram/');
    expect((await request(app).get(instagramEndpoint).set('Cookie', cookie(user.id))).status).toBe(404);
    expect((await request(app).post(instagramEndpoint).set('Cookie', cookie(user.id)).send({identities: ['page-2']})).status).toBe(404);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
    for (const identities of [['unoffered'], ['instagram:page-2'], [], ['page-2', 'unoffered'], ['page-2', 'page-2']]) {
      expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({identities})).status).toBe(400);
      expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
    }
    expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({identities: ['page-2']})).status).toBe(200);
    const account = await prisma.socialAccount.findFirstOrThrow({where: {workspaceId: workspace.id, platform: 'FACEBOOK'}});
    expect(account).toMatchObject({platformUserId: 'page-2', username: 'second', displayName: 'Second', avatarUrl: 'https://example.com/page.jpg', status: 'CONNECTED'});
    expect(decryptSocialToken(account.accessToken!, 'a'.repeat(64))).toBe('secret-2');
    expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({identities: ['page-2']})).status).toBe(404);
  });

  it.each([
    [[], 'no_pages'],
    [[{id: 'page-1', name: 'No access'}], 'page_access'],
  ])('reports no connectable pages without creating an account: %s', async (pages, reason) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`).set('Cookie', cookie(user.id)).send({});
    expect(started.status).toBe(200);
    const state = new URL(started.body.data.url).searchParams.get('state')!;
    const nonce = (started.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: pages});
      throw new Error(`Unexpected request: ${path}`);
    }));
    const returned = await request(app).get('/facebook/callback').set('Cookie', nonce).query({code: 'code', state});
    expect(new URL(returned.headers.location!).searchParams.get('socialFailure')).toBe(reason);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it.each(["demoted", "removed"] as const)("refuses to finish after management rights are lost on an open selection: %s", async change => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set("Cookie", cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get("state")!;
    const nonce = (start.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
    vi.stubGlobal("fetch", vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split("/").slice(2).join("/");
      if (path === "oauth/access_token") return Response.json({access_token: "user-token"});
      if (path === "me") return Response.json({id: "user-1"});
      if (path === "me/permissions") return Response.json({data: []});
      if (path === "me/accounts") return Response.json({data: [{id: "page-1", name: "Page", access_token: "page-token"}]});
      throw new Error(`Unexpected request: ${path}`);
    }));
    const callback = await request(app).get("/facebook/callback").set("Cookie", nonce).query({state, code: "code"});
    const endpoint = `${base}/connections/${new URL(callback.headers.location!).searchParams.get("socialConnection")}`;
    expect((await request(app).get(endpoint).set("Cookie", cookie(user.id))).status).toBe(200);
    if (change === "demoted") await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: "MEMBER"}});
    else await prisma.membership.deleteMany({where: {userId: user.id, workspaceId: workspace.id}});
    expect((await request(app).post(endpoint).set("Cookie", cookie(user.id)).send({identities: ["page-1"]})).status).toBe(change === "removed" ? 404 : 403);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('discards an abandoned offer when starting a new Facebook connection', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', name: 'Page', access_token: 'page-token'}]});
      throw new Error(`Unexpected request: ${path}`);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    const endpoint = `${base}/connections/${ticket}`;
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(200);
    expect((await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({})).status).toBe(200);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(404);
    expect(await redis.get(`social:oauth:facebook:selection:${ticket}`)).toBeNull();
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('allows a workspace administrator who is not the owner to finish a Facebook connection', async () => {
    const {user: owner, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: owner.id, workspaceId: workspace.id}, data: {role: 'OWNER'}});
    const user = await factories.createUser();
    await prisma.membership.create({data: {userId: user.id, workspaceId: workspace.id, role: 'ADMIN'}});
    const base = '/workspaces/' + workspace.id + '/social-channels/facebook';
    const start = await request(app).post(base + '/connect').set('Cookie', cookie(user.id)).send({});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', access_token: 'page-token'}]});
      if (path === 'page-1') return Response.json({id: 'page-1'});
      throw new Error('Unexpected Graph request: ' + path);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    expect(ticket).toBeTruthy();
    const finish = await request(app).post(base + '/connections/' + ticket).set('Cookie', cookie(user.id)).send({identities: ['page-1']});
    expect(finish.status).toBe(200);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id, platform: 'FACEBOOK', platformUserId: 'page-1'}})).toBe(1);
  });

  it('isolates a Facebook selection from another workspace administrator', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUser();
    await prisma.membership.create({data: {userId: other.id, workspaceId: workspace.id, role: 'ADMIN'}});
    const base = '/workspaces/' + workspace.id + '/social-channels/facebook';
    const start = await request(app).post(base + '/connect').set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions' || path === 'me/businesses') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', access_token: 'page-token'}]});
      if (path === 'page-1') return Response.json({id: 'page-1'});
      throw new Error('Unexpected Graph request: ' + path);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    expect(ticket).toBeTruthy();
    const endpoint = base + '/connections/' + ticket;
    expect((await request(app).get(endpoint).set('Cookie', cookie(other.id))).status).toBe(404);
    expect((await request(app).post(endpoint).set('Cookie', cookie(other.id)).send({identities: ['page-1']})).status).toBe(404);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({identities: ['page-1']})).status).toBe(200);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id, platformUserId: 'page-1'}})).toBe(1);
  });

  it('reports an absent confirmation as expired and creates no account', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const endpoint = `/workspaces/${workspace.id}/social-channels/facebook/connections/${'a'.repeat(64)}`;
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(404);
    expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({identities: ['page-1']})).status).toBe(404);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });
});

describe('Facebook discovery failures', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('FACEBOOK_SCOPES', 'pages_show_list,pages_read_engagement,pages_manage_posts');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('rejects the Page walk at the 100-page safety limit', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const start = await request(app).post('/workspaces/' + workspace.id + '/social-channels/facebook/connect').set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', access_token: 'page-token'}], paging: {
        next: 'https://graph.facebook.com/v25.0/me/accounts?after=' + ++reads,
      }});
      throw new Error('Unexpected Graph request: ' + path);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    expect(new URL(callback.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(reads).toBe(100);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it.each(['off-host', 'repeated'])('rejects a %s Page continuation without creating an account', async mode => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const start = await request(app).post('/workspaces/' + workspace.id + '/social-channels/facebook/connect').set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const fetch = vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', access_token: 'page-token'}], paging: {
        next: mode === 'off-host' ? 'https://evil.example/v25.0/me/accounts?after=next' : 'https://graph.facebook.com/v25.0/me/accounts?after=next',
      }});
      throw new Error('Unexpected request: ' + url.href);
    });
    vi.stubGlobal('fetch', fetch);
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    expect(new URL(callback.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(fetch.mock.calls.every(([input]) => new URL(input).hostname === 'graph.facebook.com')).toBe(true);
    expect(fetch.mock.calls.filter(([input]) => new URL(input).pathname.endsWith('/me/accounts'))).toHaveLength(mode === 'off-host' ? 1 : 2);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it.each(['first page fails', 'continuation fails', 'first connection fails', 'continuation connection fails', 'publish permission declined', 'publish permission expired'])('does not connect when %s', async failure => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const start = await request(app).post('/workspaces/' + workspace.id + '/social-channels/facebook/connect').set('Cookie', cookie(user.id)).send({});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: failure.startsWith('publish permission') ? [{permission: 'pages_manage_posts', status: failure.endsWith('expired') ? 'expired' : 'declined'}] : []});
      if (path === 'me/accounts') {
        if (failure === 'first connection fails' || (failure === 'continuation connection fails' && url.searchParams.has('after'))) throw new Error('connection failed');
        if (failure === 'first page fails' || url.searchParams.has('after')) return Response.json({error: {message: 'failed'}}, {status: 400});
        return Response.json({data: [{id: 'page-1', name: 'Page', access_token: 'page-token'}], paging: {next: 'https://graph.facebook.com/v25.0/me/accounts?after=next'}});
      }
      if (path === 'me/businesses') return Response.json({data: []});
      throw new Error('Unexpected request: ' + path);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    expect(callback.status).toBe(302);
    expect(new URL(callback.headers.location!).searchParams.get('socialResult')).toBe('error');
    if (failure.startsWith('publish permission')) {
      expect(new URL(callback.headers.location!).searchParams.get('socialFailure')).toBe('publish_permission_missing');
      expect(vi.mocked(fetch).mock.calls.some(([input]) => new URL(input as string).pathname.endsWith('/me/accounts'))).toBe(false);
    }
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });
});

describe('Facebook granted scopes', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('FACEBOOK_SCOPES', 'pages_show_list,pages_read_engagement,pages_manage_posts,business_management');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('preserves the original account when a reconnect declines publishing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'FACEBOOK', platformUserId: 'page-1',
      status: 'TOKEN_EXPIRED', accessToken: 'old-token', displayName: 'Original', scopes: ['pages_manage_posts'],
    }});
    const base = '/workspaces/' + workspace.id + '/social-channels/facebook';
    const start = await request(app).post(base + '/connect').set('Cookie', cookie(user.id)).send({accountId: old.id});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const fetch = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: [{permission: 'pages_manage_posts', status: 'declined'}]});
      throw new Error('Unexpected Graph request: ' + path);
    });
    vi.stubGlobal('fetch', fetch);
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    expect(new URL(callback.headers.location!).searchParams.get('socialFailure')).toBe('publish_permission_missing');
    expect(fetch.mock.calls.some(([input]) => new URL(input).pathname.endsWith('/me/accounts'))).toBe(false);
    const unchanged = await prisma.socialAccount.findUniqueOrThrow({where: {id: old.id}});
    expect(unchanged).toMatchObject({status: old.status, accessToken: old.accessToken, displayName: old.displayName, scopes: old.scopes});
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(1);
  });

  it.each(['granted', 'declined', 'unmentioned', 'unavailable'])('persists requested scopes when Meta permissions are %s', async mode => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = '/workspaces/' + workspace.id + '/social-channels/facebook';
    const start = await request(app).post(base + '/connect').set('Cookie', cookie(user.id)).send({});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') {
        if (mode === 'unavailable') return Response.json({error: {message: 'unavailable'}}, {status: 500});
        return Response.json({data: mode === 'declined' ? [{permission: 'business_management', status: 'declined'}] : mode === 'granted' ? ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'business_management'].map(permission => ({permission, status: 'granted'})) : [{permission: 'public_profile', status: 'granted'}]});
      }
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', name: 'Page', access_token: 'page-token'}]});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'page-1') return Response.json({id: 'page-1', name: 'Page'});
      throw new Error('Unexpected request: ' + path);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    expect(ticket).toBeTruthy();
    const finish = await request(app).post(base + '/connections/' + ticket).set('Cookie', cookie(user.id)).send({identities: ['page-1']});
    expect(finish.status).toBe(200);
    const account = await prisma.socialAccount.findFirstOrThrow({where: {workspaceId: workspace.id, platform: 'FACEBOOK'}});
    expect(account.scopes).toContain('pages_manage_posts');
    if (mode === 'granted') expect(account.scopes).toEqual(['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'business_management']);
    if (mode === 'declined') expect(account.scopes).not.toContain('business_management');
    else expect(account.scopes).toContain('business_management');
  });
});

describe('Facebook portfolio pages', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it.each([false, true])('discovers a portfolio-only page when present: %s', async hasPage => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: [{permission: 'business_management', status: 'granted'}]});
      if (path === 'me/accounts') return Response.json({data: []});
      if (path === 'me/businesses') return Response.json({data: [{id: 'business-1'}]});
      if (path === 'business-1/owned_pages') return Response.json({data: hasPage ? [{id: 'page-1', name: 'Page', access_token: 'page-token'}] : []});
      if (path === 'business-1/client_pages') return Response.json({data: []});
      if (path === 'page-1') return Response.json({id: 'page-1'});
      throw new Error(`Unexpected request: ${path}`);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const result = new URL(callback.headers.location!);
    if (!hasPage) {
      expect(result.searchParams.get('socialFailure')).toBe('no_pages');
      expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
      return;
    }
    expect(result.searchParams.get('socialResult')).toBe('select');
    const endpoint = `${base}/connections/${result.searchParams.get('socialConnection')}`;
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).body.data.identities).toEqual([expect.objectContaining({id: 'page-1'})]);
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'ADMIN'}});
    expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({identities: ['page-1']})).status).toBe(200);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id, platform: 'FACEBOOK', platformUserId: 'page-1'}})).toBe(1);
  });

  it('merges direct and portfolio pages and preserves their page tokens', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = '/workspaces/' + workspace.id + '/social-channels/facebook';
    const start = await request(app).post(base + '/connect').set('Cookie', cookie(user.id)).send({});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: [{permission: 'business_management', status: 'granted'}]});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', name: 'Direct', access_token: 'direct-token'}]});
      if (path === 'me/businesses') return Response.json({data: [{id: 'business-1'}]});
      if (path === 'business-1/owned_pages') return Response.json({data: [{id: 'page-1', name: 'Duplicate', access_token: 'duplicate-token'}, {id: 'page-2', name: 'Portfolio', access_token: 'portfolio-token'}]});
      if (path === 'business-1/client_pages') return Response.json({data: [{id: 'page-3', name: 'Client', access_token: 'client-token'}]});
      if (path === 'page-2' || path === 'page-3') return Response.json({id: path});
      throw new Error('Unexpected request: ' + path);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    const offer = await request(app).get(base + '/connections/' + ticket).set('Cookie', cookie(user.id));
    expect(offer.status).toBe(200);
    expect(offer.body.data.identities.map((identity: {id: string}) => identity.id)).toEqual(['page-1', 'page-2', 'page-3']);
    const finish = await request(app).post(base + '/connections/' + ticket).set('Cookie', cookie(user.id)).send({identities: ['page-2', 'page-3']});
    expect(finish.status).toBe(200);
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id, platform: 'FACEBOOK'}, orderBy: {platformUserId: 'asc'}});
    expect(accounts.map(account => decryptSocialToken(account.accessToken!, 'a'.repeat(64)))).toEqual(['portfolio-token', 'client-token']);
  });
});

describe('Facebook reconnect', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('FACEBOOK_SCOPES', 'pages_show_list,pages_read_engagement,pages_manage_posts');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it.each([false, true])('retains the original channel only when its page is offered: missing=%s', async missing => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'FACEBOOK', platformUserId: 'page-1',
      status: 'TOKEN_EXPIRED', accessToken: 'old-token', timezone: 'America/Sao_Paulo', postingGoal: 5, position: 7,
    }});
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const started = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({accountId: old.id});
    expect(started.status).toBe(200);
    const state = new URL(started.body.data.url).searchParams.get('state')!;
    const nonce = (started.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [
        ...(!missing ? [{id: 'page-1', name: 'Original', access_token: 'new-token'}] : []),
        {id: 'page-2', name: 'Other', access_token: 'other-token'},
      ]});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'page-1') return Response.json({id: 'page-1', name: 'Original'});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const result = new URL(callback.headers.location!);
    if (missing) expect(result.searchParams.get('socialFailure')).toBe('page_not_found');
    else {
      const endpoint = `${base}/connections/${result.searchParams.get('socialConnection')}`;
      const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
      expect(offer.body.data.identities.map((identity: {id: string}) => identity.id)).toEqual(['page-1']);
      expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({identities: ['page-1']})).status).toBe(200);
    }
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({id: old.id, platformUserId: 'page-1', timezone: old.timezone, postingGoal: 5, position: 7});
    if (missing) expect(accounts[0]).toMatchObject({status: 'TOKEN_EXPIRED', accessToken: 'old-token'});
    else expect(decryptSocialToken(accounts[0]!.accessToken!, 'a'.repeat(64))).toBe('new-token');
  });
});

describe('Facebook portfolio reconnect', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('ignores a stored reconnect id belonging to another network', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: 'instagram-1', status: 'CONNECTED', accessToken: 'old-token'}});
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions' || path === 'me/businesses') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', name: 'Page', access_token: 'page-token'}]});
      if (path === 'page-1') return Response.json({id: 'page-1'});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    const selectionKey = `social:oauth:facebook:selection:${ticket}`;
    const stored = JSON.parse((await redis.get(selectionKey))!);
    stored.payload.accountId = other.id;
    await redis.set(selectionKey, JSON.stringify(stored), 'EX', 900);
    const finish = await request(app).post(`${base}/connections/${ticket}`).set('Cookie', cookie(user.id)).send({identities: ['page-1']});
    expect(finish.status).toBe(200);
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: other.id}})).toMatchObject({platform: 'INSTAGRAM', accessToken: 'old-token'});
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id, platform: 'FACEBOOK'}})).toBe(1);
  });

  it('reconnects the original page when it is only reachable through a portfolio', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'FACEBOOK', platformUserId: 'page-1', status: 'DISCONNECTED', accessToken: 'old-token'}});
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({accountId: old.id});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: [{permission: 'business_management', status: 'granted'}]});
      if (path === 'me/accounts') return Response.json({data: []});
      if (path === 'me/businesses') return Response.json({data: [{id: 'business-1'}]});
      if (path === 'business-1/owned_pages') return Response.json({data: [{id: 'page-1', name: 'Reconnected Page', access_token: 'fresh-token'}, {id: 'page-2', name: 'Other', access_token: 'other-token'}]});
      if (path === 'business-1/client_pages') return Response.json({data: []});
      if (path === 'page-1') return Response.json({id: 'page-1'});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const endpoint = `${base}/connections/${new URL(callback.headers.location!).searchParams.get('socialConnection')}`;
    const offer = await request(app).get(endpoint).set('Cookie', cookie(user.id));
    expect(offer.body.data.identities).toEqual([expect.objectContaining({id: 'page-1'})]);
    expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({identities: ['page-1']})).status).toBe(200);
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({id: old.id, displayName: 'Reconnected Page', status: 'CONNECTED'});
    expect(decryptSocialToken(accounts[0]!.accessToken!, 'a'.repeat(64))).toBe('fresh-token');
  });
});

describe('Facebook selection and callback reuse', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('FACEBOOK_SCOPES', 'pages_show_list,pages_read_engagement,pages_manage_posts');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('connects several selected pages and refuses to replay the callback', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const started = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(started.status).toBe(200);
    const state = new URL(started.body.data.url).searchParams.get('state')!;
    const nonce = (started.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const fetch = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [
        {id: 'page-1', name: 'First', access_token: 'token-1'},
        {id: 'page-2', name: 'Second', access_token: 'token-2'},
      ]});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'page-1' || path === 'page-2') return Response.json({id: path});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal('fetch', fetch);
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    expect(ticket).toBeTruthy();
    const calls = fetch.mock.calls.length;
    const replay = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    expect(new URL(replay.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(fetch).toHaveBeenCalledTimes(calls);
    const finish = await request(app).post(`${base}/connections/${ticket}`).set('Cookie', cookie(user.id))
      .send({identities: ['page-1', 'page-2']});
    expect(finish.status).toBe(200);
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id, platform: 'FACEBOOK'}, orderBy: {platformUserId: 'asc'}});
    expect(accounts.map(account => account.platformUserId)).toEqual(['page-1', 'page-2']);
    expect(accounts.map(account => decryptSocialToken(account.accessToken!, 'a'.repeat(64)))).toEqual(['token-1', 'token-2']);
  });

  it('consumes a Facebook callback only once when requests race', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = '/workspaces/' + workspace.id + '/social-channels/facebook';
    const started = await request(app).post(base + '/connect').set('Cookie', cookie(user.id)).send({});
    const state = new URL(started.body.data.url).searchParams.get('state')!;
    const nonce = (started.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const fetch = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions' || path === 'me/businesses') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', access_token: 'page-token'}]});
      throw new Error('Unexpected Graph request: ' + path);
    });
    vi.stubGlobal('fetch', fetch);
    const callbacks = await Promise.all([1, 2].map(() =>
      request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'})));
    expect(callbacks.map(result => new URL(result.headers.location!).searchParams.get('socialResult')).sort()).toEqual(['error', 'select']);
    expect(fetch.mock.calls.filter(([input]) => new URL(input).searchParams.get('code') === 'code')).toHaveLength(1);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('connects only a selected subset of offered pages', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const started = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(started.status).toBe(200);
    const state = new URL(started.body.data.url).searchParams.get('state')!;
    const nonce = (started.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const fetch = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [
        {id: 'page-1', name: 'First', access_token: 'token-1'},
        {id: 'page-2', name: 'Second', access_token: 'token-2'},
        {id: 'page-3', name: 'Third', access_token: 'token-3'},
      ]});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'page-1' || path === 'page-3') return Response.json({id: path});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal('fetch', fetch);
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    expect(ticket).toBeTruthy();
    const calls = fetch.mock.calls.length;
    const replay = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    expect(new URL(replay.headers.location!).searchParams.get('socialResult')).toBe('error');
    expect(fetch).toHaveBeenCalledTimes(calls);
    const finish = await request(app).post(`${base}/connections/${ticket}`).set('Cookie', cookie(user.id))
      .send({identities: ['page-1', 'page-3']});
    expect(finish.status).toBe(200);
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id, platform: 'FACEBOOK'}, orderBy: {platformUserId: 'asc'}});
    expect(accounts.map(account => account.platformUserId)).toEqual(['page-1', 'page-3']);
    expect(accounts.map(account => decryptSocialToken(account.accessToken!, 'a'.repeat(64)))).toEqual(['token-1', 'token-3']);
  });

  it('does not finish an expired page selection', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const started = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(started.status).toBe(200);
    const state = new URL(started.body.data.url).searchParams.get('state')!;
    const nonce = (started.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const fetch = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [
        {id: 'page-1', name: 'First', access_token: 'token-1'},
        {id: 'page-2', name: 'Second', access_token: 'token-2'},
        {id: 'page-3', name: 'Third', access_token: 'token-3'},
      ]});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'page-1' || path === 'page-3') return Response.json({id: path});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal('fetch', fetch);
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    expect(ticket).toBeTruthy();
    const endpoint = `${base}/connections/${ticket}`;
    await redis.expire(`social:oauth:facebook:selection:${ticket}`, 0);
    expect((await request(app).get(endpoint).set('Cookie', cookie(user.id))).status).toBe(404);
    expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({identities: ['page-1']})).status).toBe(404);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

});

describe('Facebook incomplete portfolio discovery', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it.each([[false, false], [true, false], [true, true]])('distinguishes an incomplete portfolio walk with a page: %s, connected: %s', async (hasPage, connected) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    if (connected) await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'FACEBOOK', platformUserId: 'page-1', status: 'CONNECTED', accessToken: 'old-token'}});
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const started = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(started.status).toBe(200);
    const state = new URL(started.body.data.url).searchParams.get('state')!;
    const nonce = (started.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: [{permission: 'business_management', status: 'granted'}]});
      if (path === 'me/accounts') return Response.json({data: hasPage ? [{id: 'page-1', name: 'Page', access_token: 'page-token'}] : []});
      if (path === 'me/businesses') return Response.json({data: [{id: 'business-1'}]});
      if (path === 'business-1/owned_pages') return Response.json({error: {code: 4}}, {status: 400});
      if (path === 'business-1/client_pages') return Response.json({data: []});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const result = new URL(callback.headers.location!);
    if (hasPage) {
      expect(result.searchParams.get('socialResult')).toBe('select');
      const offer = await request(app).get(`${base}/connections/${result.searchParams.get('socialConnection')}`).set('Cookie', cookie(user.id));
      expect(offer.body.data.identities.map((identity: {id: string}) => identity.id)).toEqual(['page-1']);
      if (connected) expect(offer.body.data.identities[0].locked).toBe(true);
    } else expect(result.searchParams.get('socialFailure')).toBe('pages_read_incomplete');
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(connected ? 1 : 0);
  });
});

describe('Facebook paginated discovery', () => {
  beforeEach(() => {
    vi.stubEnv('FACEBOOK_ENABLED', 'true');
    vi.stubEnv('FACEBOOK_APP_ID', '123456');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it.each([null, 42, '   ', {}])('stops at an unusable Page continuation: %s', async next => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = '/workspaces/' + workspace.id + '/social-channels/facebook';
    const start = await request(app).post(base + '/connect').set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const fetch = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', access_token: 'page-token'}], paging: {next}});
      if (path === 'page-1') return Response.json({id: 'page-1'});
      throw new Error('Unexpected Graph request: ' + path);
    });
    vi.stubGlobal('fetch', fetch);
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    expect(ticket).toBeTruthy();
    expect(fetch.mock.calls.filter(([input]) => new URL(input).pathname.endsWith('/me/accounts'))).toHaveLength(1);
    expect((await request(app).post(base + '/connections/' + ticket).set('Cookie', cookie(user.id)).send({identities: ['page-1']})).status).toBe(200);
  });

  it('finds an authorized page after an empty first accounts page', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const started = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    expect(started.status).toBe(200);
    const state = new URL(started.body.data.url).searchParams.get('state')!;
    const nonce = (started.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      if (path === 'me/accounts') return url.searchParams.has('after')
        ? Response.json({data: [{id: 'page-1', name: 'Page', access_token: 'page-token'}]})
        : Response.json({data: [], paging: {next: 'https://graph.facebook.com/v25.0/me/accounts?after=next'}});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'page-1') return Response.json({id: 'page-1', name: 'Page'});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    expect(ticket).toBeTruthy();
    const finish = await request(app).post(`${base}/connections/${ticket}`).set('Cookie', cookie(user.id)).send({identities: ['page-1']});
    expect(finish.status).toBe(200);
    const account = await prisma.socialAccount.findFirstOrThrow({where: {workspaceId: workspace.id, platform: 'FACEBOOK'}});
    expect(account.platformUserId).toBe('page-1');
    expect(decryptSocialToken(account.accessToken!, 'a'.repeat(64))).toBe('page-token');
  });
});

describe("Facebook connection lifecycle guards", () => {
  beforeEach(() => {
    vi.stubEnv("FACEBOOK_ENABLED", "true");
    vi.stubEnv("FACEBOOK_APP_ID", "123456");
    vi.stubEnv("FACEBOOK_APP_SECRET", "secret");
    vi.stubEnv("FACEBOOK_SCOPES", "pages_show_list,pages_read_engagement,pages_manage_posts");
    vi.stubEnv("SOCIAL_TOKEN_ENCRYPTION_KEY", "a".repeat(64));
    vi.stubEnv("API_URI", "https://api.example.com");
    vi.stubEnv("DASHBOARD_URI", "https://app.example.com");
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("reports a provider error as a failed connection without exchanging a token", async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const start = await request(app).post(`/workspaces/${workspace.id}/social-channels/facebook/connect`)
      .set("Cookie", cookie(user.id)).send({});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get("state")!;
    const nonce = (start.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const callback = await request(app).get("/facebook/callback").set("Cookie", nonce)
      .query({state, error: "server_error"});
    expect(callback.status).toBe(302);
    expect(new URL(callback.headers.location!).searchParams.get("socialResult")).toBe("error");
    expect(fetch).not.toHaveBeenCalled();
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it("refuses confirmation after Facebook is disabled", async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set("Cookie", cookie(user.id)).send({});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get("state")!;
    const nonce = (start.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
    vi.stubGlobal("fetch", vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split("/").slice(2).join("/");
      if (path === "oauth/access_token") return Response.json({access_token: "user-token"});
      if (path === "me") return Response.json({id: "user-1"});
      if (path === "me/permissions" || path === "me/businesses") return Response.json({data: []});
      if (path === "me/accounts") return Response.json({data: [{id: "page-1", name: "Page", access_token: "page-token"}]});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const callback = await request(app).get("/facebook/callback").set("Cookie", nonce).query({state, code: "code"});
    const ticket = new URL(callback.headers.location!).searchParams.get("socialConnection");
    expect(ticket).toBeTruthy();
    vi.stubEnv("FACEBOOK_ENABLED", "false");
    const finish = await request(app).post(`${base}/connections/${ticket}`).set("Cookie", cookie(user.id)).send({identities: ["page-1"]});
    expect([403, 404]).toContain(finish.status);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });
});

describe("Facebook reconnect isolation", () => {
  beforeEach(() => {
    vi.stubEnv("FACEBOOK_ENABLED", "true");
    vi.stubEnv("FACEBOOK_APP_ID", "123456");
    vi.stubEnv("FACEBOOK_APP_SECRET", "secret");
    vi.stubEnv("FACEBOOK_SCOPES", "pages_show_list,pages_read_engagement,pages_manage_posts");
    vi.stubEnv("SOCIAL_TOKEN_ENCRYPTION_KEY", "a".repeat(64));
    vi.stubEnv("API_URI", "https://api.example.com");
    vi.stubEnv("DASHBOARD_URI", "https://app.example.com");
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it.each(["other workspace", "other network"])("ignores a reconnect account from %s", async origin => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const account = await prisma.socialAccount.create({data: {
      workspaceId: origin === "other workspace" ? other.workspace.id : workspace.id,
      platform: origin === "other network" ? "LINKEDIN" : "FACEBOOK",
      platformUserId: "unrelated", status: "TOKEN_EXPIRED", accessToken: "old-token",
    }});
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set("Cookie", cookie(user.id)).send({accountId: account.id});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get("state")!;
    const nonce = (start.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
    vi.stubGlobal("fetch", vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split("/").slice(2).join("/");
      if (path === "oauth/access_token") return Response.json({access_token: "user-token"});
      if (path === "me") return Response.json({id: "user-1"});
      if (path === "me/permissions" || path === "me/businesses") return Response.json({data: []});
      if (path === "me/accounts") return Response.json({data: [{id: "page-1", name: "Page", access_token: "page-token"}]});
      if (path === "page-1") return Response.json({id: "page-1", name: "Page"});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const callback = await request(app).get("/facebook/callback").set("Cookie", nonce).query({state, code: "code"});
    const ticket = new URL(callback.headers.location!).searchParams.get("socialConnection");
    expect(ticket).toBeTruthy();
    const finish = await request(app).post(`${base}/connections/${ticket}`).set("Cookie", cookie(user.id)).send({identities: ["page-1"]});
    expect(finish.status).toBe(200);
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: account.id}})).toMatchObject({platformUserId: "unrelated", accessToken: "old-token"});
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id, platform: "FACEBOOK", platformUserId: "page-1"}})).toBe(1);
  });
});

describe("Facebook existing pages and permission pagination", () => {
  beforeEach(() => {
    vi.stubEnv("FACEBOOK_ENABLED", "true");
    vi.stubEnv("FACEBOOK_APP_ID", "123456");
    vi.stubEnv("FACEBOOK_APP_SECRET", "secret");
    vi.stubEnv("FACEBOOK_SCOPES", "pages_show_list,pages_read_engagement,pages_manage_posts,business_management");
    vi.stubEnv("SOCIAL_TOKEN_ENCRYPTION_KEY", "a".repeat(64));
    vi.stubEnv("API_URI", "https://api.example.com");
    vi.stubEnv("DASHBOARD_URI", "https://app.example.com");
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it.each(['CONNECTED', 'TOKEN_EXPIRED', 'DISCONNECTED'] as const)("offers an existing %s page as locked without exposing credentials", async status => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: "FACEBOOK", platformUserId: "page-1",
      status, accessToken: "old-token",
    }});
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set("Cookie", cookie(user.id)).send({});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get("state")!;
    const nonce = (start.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
    vi.stubGlobal("fetch", vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split("/").slice(2).join("/");
      if (path === "oauth/access_token") return Response.json({access_token: "user-token"});
      if (path === "me") return Response.json({id: "user-1"});
      if (path === "me/permissions" || path === "me/businesses") return Response.json({data: []});
      if (path === "me/accounts") return Response.json({data: [{id: "page-1", name: "Page", access_token: "page-token"}]});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const callback = await request(app).get("/facebook/callback").set("Cookie", nonce).query({state, code: "code"});
    const ticket = new URL(callback.headers.location!).searchParams.get("socialConnection");
    expect(ticket).toBeTruthy();
    const offer = await request(app).get(`${base}/connections/${ticket}`).set("Cookie", cookie(user.id));
    expect(offer.body.data.identities).toEqual([expect.objectContaining({id: "page-1", locked: true})]);
    expect(JSON.stringify(offer.body)).not.toMatch(/page-token|user-token|old-token/);
    expect((await request(app).post(`${base}/connections/${ticket}`).set('Cookie', cookie(user.id)).send({identities: ['page-1']})).status).toBe(400);
    expect((await prisma.socialAccount.findFirstOrThrow({where: {workspaceId: workspace.id}})).accessToken).toBe('old-token');
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(1);
  });

  it("does not follow permission pagination when the requested scopes were recorded", async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set("Cookie", cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get("state")!;
    const nonce = (start.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
    const fetch = vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split("/").slice(2).join("/");
      if (path === "oauth/access_token") return Response.json({access_token: "user-token"});
      if (path === "me") return Response.json({id: "user-1"});
      if (path === "me/permissions") return Response.json({data: [], paging: {next: "https://graph.facebook.com/v25.0/me/permissions?after=next"}});
      if (path === "me/accounts") return Response.json({data: [{id: "page-1", name: "Page", access_token: "page-token"}]});
      if (path === "me/businesses") return Response.json({data: []});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    const callback = await request(app).get("/facebook/callback").set("Cookie", nonce).query({state, code: "code"});
    expect(new URL(callback.headers.location!).searchParams.get("socialResult")).toBe("select");
    expect(fetch.mock.calls.filter(([input]) => new URL(input).pathname.endsWith("/me/permissions"))).toHaveLength(1);
  });

  it.each(["unknown", "failed", "unknown status", "connection failure"])("restarts legacy consent when the publishing grant is %s", async mode => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set("Cookie", cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get("state")!;
    const nonce = (start.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
    const stateKey = `social:oauth:instagram:${state}`;
    const stored = JSON.parse((await redis.get(stateKey))!);
    delete stored.requestedScopes;
    await redis.set(stateKey, JSON.stringify(stored), "EX", 600);
    const fetch = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split("/").slice(2).join("/");
      if (path === "oauth/access_token") return Response.json({access_token: "user-token"});
      if (path === "me") return Response.json({id: "user-1"});
      if (path === "me/permissions") {
        if (mode === "connection failure") throw new Error("connection failed");
        if (mode === "failed") return Response.json({}, {status: 503});
        if (mode === "unknown status") return Response.json({data: [{permission: "pages_manage_posts", status: "unrecognized"}]});
        return Response.json({data: [{permission: "pages_show_list", status: "granted"}]});
      }
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    const callback = await request(app).get("/facebook/callback").set("Cookie", nonce).query({state, code: "code"});
    expect(new URL(callback.headers.location!).origin).toBe("https://www.facebook.com");
    expect(fetch.mock.calls.some(([input]) => new URL(input).pathname.endsWith("/me/accounts"))).toBe(false);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it.each(['declined', 'expired'])('refuses a legacy consent with publishing %s', async status => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const stateKey = `social:oauth:instagram:${state}`;
    const stored = JSON.parse((await redis.get(stateKey))!);
    delete stored.requestedScopes;
    await redis.set(stateKey, JSON.stringify(stored), 'EX', 600);
    const fetch = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: [{permission: 'pages_manage_posts', status}]});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal('fetch', fetch);
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    expect(new URL(callback.headers.location!).searchParams.get('socialFailure')).toBe('publish_permission_missing');
    expect(fetch.mock.calls.some(([input]) => new URL(input).pathname.endsWith('/me/accounts'))).toBe(false);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it.each(['granted', 'declined'])('handles an incomplete legacy permission walk with publishing %s', async status => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const stateKey = `social:oauth:instagram:${state}`;
    const stored = JSON.parse((await redis.get(stateKey))!);
    delete stored.requestedScopes;
    await redis.set(stateKey, JSON.stringify(stored), 'EX', 600);
    const fetch = vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return url.searchParams.has('after')
        ? Response.json({}, {status: 503})
        : Response.json({data: [{permission: 'pages_manage_posts', status}], paging: {next: 'https://graph.facebook.com/v25.0/me/permissions?after=next'}});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal('fetch', fetch);
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const result = new URL(callback.headers.location!);
    if (status === 'declined') expect(result.searchParams.get('socialFailure')).toBe('publish_permission_missing');
    else expect(result.origin).toBe('https://www.facebook.com');
    expect(fetch.mock.calls.some(([input]) => new URL(input).pathname.endsWith('/me/accounts'))).toBe(false);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('stores only explicitly granted legacy permissions across pages', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const stateKey = `social:oauth:instagram:${state}`;
    const stored = JSON.parse((await redis.get(stateKey))!);
    delete stored.requestedScopes;
    await redis.set(stateKey, JSON.stringify(stored), 'EX', 600);
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return url.searchParams.has('after')
        ? Response.json({data: [{permission: 'pages_manage_posts', status: 'granted'}, {permission: 'business_management', status: 'declined'}]})
        : Response.json({data: [{permission: 'pages_show_list', status: 'granted'}], paging: {next: 'https://graph.facebook.com/v25.0/me/permissions?after=next'}});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', access_token: 'page-token'}]});
      if (path === 'page-1') return Response.json({id: 'page-1'});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const ticket = new URL(callback.headers.location!).searchParams.get('socialConnection');
    expect(ticket).toBeTruthy();
    const finish = await request(app).post(`${base}/connections/${ticket}`).set('Cookie', cookie(user.id)).send({identities: ['page-1']});
    expect(finish.status).toBe(200);
    const account = await prisma.socialAccount.findFirstOrThrow({where: {workspaceId: workspace.id, platform: 'FACEBOOK'}});
    expect(account.scopes).toEqual(['pages_show_list', 'pages_manage_posts']);
  });

  it('does not carry a reconnect from another workspace into restarted legacy consent', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const foreign = await prisma.socialAccount.create({data: {
      workspaceId: other.workspace.id, platform: 'FACEBOOK', platformUserId: 'foreign-page',
      status: 'TOKEN_EXPIRED', accessToken: 'old-token',
    }});
    const base = '/workspaces/' + workspace.id + '/social-channels/facebook';
    const start = await request(app).post(base + '/connect').set('Cookie', cookie(user.id)).send({});
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const nonce = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const stateKey = 'social:oauth:instagram:' + state;
    const stored = JSON.parse((await redis.get(stateKey))!);
    delete stored.requestedScopes;
    stored.accountId = foreign.id;
    await redis.set(stateKey, JSON.stringify(stored), 'EX', 600);
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions') return Response.json({data: []});
      throw new Error('Unexpected Graph request: ' + path);
    }));
    const callback = await request(app).get('/facebook/callback').set('Cookie', nonce).query({state, code: 'code'});
    const restart = new URL(callback.headers.location!);
    expect(restart.origin).toBe('https://www.facebook.com');
    const nextState = restart.searchParams.get('state');
    expect(nextState).toBeTruthy();
    const next = JSON.parse((await redis.get('social:oauth:instagram:' + nextState))!);
    expect(next.workspaceId).toBe(workspace.id);
    expect(next.accountId).toBeNull();
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: foreign.id}})).accessToken).toBe('old-token');
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
    const nextNonce = (callback.headers['set-cookie'] as unknown as string[]).filter(value => value.startsWith('ig_oauth_nonce=')).at(-1)!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'new-user-token'});
      if (path === 'me') return Response.json({id: 'user-1'});
      if (path === 'me/permissions' || path === 'me/businesses') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', name: 'Page', access_token: 'page-token'}]});
      if (path === 'page-1') return Response.json({id: 'page-1'});
      throw new Error('Unexpected Graph request: ' + path);
    }));
    const resumed = await request(app).get('/facebook/callback').set('Cookie', nextNonce).query({state: nextState, code: 'new-code'});
    const ticket = new URL(resumed.headers.location!).searchParams.get('socialConnection');
    expect(ticket).toBeTruthy();
    const finish = await request(app).post(base + '/connections/' + ticket).set('Cookie', cookie(user.id)).send({identities: ['page-1']});
    expect(finish.status).toBe(200);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id, platformUserId: 'page-1'}})).toBe(1);
  });

  it("honors a publishing permission refusal on a later permissions page", async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const base = `/workspaces/${workspace.id}/social-channels/facebook`;
    const start = await request(app).post(`${base}/connect`).set("Cookie", cookie(user.id)).send({});
    expect(start.status).toBe(200);
    const state = new URL(start.body.data.url).searchParams.get("state")!;
    const nonce = (start.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
    const stateKey = `social:oauth:instagram:${state}`;
    const stored = JSON.parse((await redis.get(stateKey))!);
    delete stored.requestedScopes;
    await redis.set(stateKey, JSON.stringify(stored), 'EX', 600);
    const fetch = vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split("/").slice(2).join("/");
      if (path === "oauth/access_token") return Response.json({access_token: "user-token"});
      if (path === "me") return Response.json({id: "user-1"});
      if (path === "me/permissions") return url.searchParams.has("after")
        ? Response.json({data: [{permission: "pages_manage_posts", status: "expired"}]})
        : Response.json({data: [{permission: "pages_read_engagement", status: "granted"}], paging: {next: "https://graph.facebook.com/v25.0/me/permissions?after=next"}});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    const callback = await request(app).get("/facebook/callback").set("Cookie", nonce).query({state, code: "code"});
    expect(new URL(callback.headers.location!).searchParams.get("socialFailure")).toBe("publish_permission_missing");
    expect(fetch.mock.calls.some(([input]) => new URL(input).pathname.endsWith("/me/accounts"))).toBe(false);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });
});

describe('Facebook channel management', () => {
  it('lists Facebook pages without credentials and disconnects only the selected page', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const page = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'FACEBOOK', platformUserId: 'page-1',
      status: 'CONNECTED', accessToken: 'secret-page-token', scopes: ['pages_manage_posts'],
    }});
    const base = `/workspaces/${workspace.id}/social-channels`;
    const list = await request(app).get(base).set('Cookie', cookie(user.id));
    expect(list.status).toBe(200);
    expect(list.body.data).toContainEqual(expect.objectContaining({id: page.id, platform: 'FACEBOOK'}));
    expect(JSON.stringify(list.body)).not.toContain('secret-page-token');
    expect((await request(app).delete(`${base}/${page.id}`).set('Cookie', cookie(user.id))).status).toBe(204);
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: page.id}})).toMatchObject({status: 'DISCONNECTED', accessToken: null});
  });
});
