import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {HttpException} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {
  InstagramAdapter,
  InstagramAdapterError,
  INSTAGRAM_REQUIRED_SCOPES,
  INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION,
} from '../../services/social/InstagramAdapter.js';
import {decryptSocialToken, encryptSocialToken} from '../../services/social/socialTokenCrypto.js';
import {InstagramOAuth} from '../InstagramOAuth.js';
import {SocialChannels} from '../SocialChannels.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new SocialChannels(), new InstagramOAuth()]);
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error instanceof HttpException ? error.code : 500).json({success: false});
    });
  }
  get handler() {
    return this.app;
  }
}

const app = new TestServer().handler;
const prisma = getPrismaClient();
const KEY = 'a'.repeat(64);
const session = (userId: string) => `next_token=${jwt.sign(userId)}`;

const connection = (overrides: Record<string, unknown> = {}) => ({
  platformUserId: '17841400000000001',
  username: 'loja',
  displayName: 'Loja',
  avatarUrl: 'https://cdn.example.com/a.jpg',
  meta: {appScopedId: '999'},
  accessToken: 'long-token',
  refreshToken: null,
  tokenExpiresAt: new Date(Date.now() + 60 * 86400_000),
  scopes: [...INSTAGRAM_REQUIRED_SCOPES, 'instagram_business_content_publish'],
  ...overrides,
});

async function start(userId: string, workspaceId: string, body: object = {}) {
  const res = await request(app)
    .post(`/workspaces/${workspaceId}/social-channels/instagram/connect`)
    .set('Cookie', session(userId))
    .send(body);
  expect(res.status).toBe(200);
  const state = new URL(res.body.data.url).searchParams.get('state')!;
  const cookie = (res.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
  return {state, cookie};
}

const callback = (query: Record<string, string>, cookie?: string) => {
  const r = request(app).get('/instagram/callback').query(query);
  return cookie ? r.set('Cookie', cookie) : r;
};
const location = (res: request.Response) => new URL(res.headers.location!);

describe('Instagram OAuth callback', () => {
  let complete: ReturnType<typeof vi.spyOn>;
  let subscribe: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'true');
    vi.stubEnv('INSTAGRAM_APP_ID', '123456');
    vi.stubEnv('INSTAGRAM_APP_SECRET', 's');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'f');
    vi.stubEnv('FACEBOOK_APP_ID', '');
    vi.stubEnv('INSTAGRAM_WEBHOOK_VERIFY_TOKEN', 'v');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', KEY);
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
    complete = vi.spyOn(InstagramAdapter.prototype, 'completeConnection').mockResolvedValue(connection() as never);
    subscribe = vi.spyOn(InstagramAdapter.prototype, 'subscribeWebhooks').mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('connects: encrypted token, scopes, connectedAt now, subscription flag and fixed redirect', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {state, cookie} = await start(user.id, workspace.id);
    const before = Date.now();
    const res = await callback({code: 'c', state}, cookie);
    expect(res.status).toBe(302);
    const url = location(res);
    expect(url.origin + url.pathname).toBe('https://app.example.com/settings');
    expect(Object.fromEntries(url.searchParams)).toEqual({tab: 'social', workspaceId: workspace.id, socialResult: 'connected'});

    const row = await prisma.socialAccount.findFirstOrThrow({where: {workspaceId: workspace.id}});
    expect(row.status).toBe('CONNECTED');
    expect(row.accessToken).not.toBe('long-token');
    expect(decryptSocialToken(row.accessToken!, KEY)).toBe('long-token');
    expect(row.refreshToken).toBeNull();
    expect(row.scopes).toContain('instagram_business_basic');
    expect(row.webhookSubscribed).toBe(true);
    expect(row.webhookSubscriptionRevision).toBe(INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION);
    expect(row.connectedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(subscribe).toHaveBeenCalledWith('17841400000000001', 'long-token');
    expect(JSON.stringify(location(res))).not.toContain('long-token');
  });

  it('keeps the account connected with the subscription pending when it fails', async () => {
    subscribe.mockRejectedValue(new InstagramAdapterError('REQUEST_REJECTED'));
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {state, cookie} = await start(user.id, workspace.id);
    expect(location(await callback({code: 'c', state}, cookie)).searchParams.get('socialResult')).toBe('connected');
    const row = await prisma.socialAccount.findFirstOrThrow({where: {workspaceId: workspace.id}});
    expect(row).toMatchObject({status: 'CONNECTED', webhookSubscribed: false, webhookSubscriptionRevision: 0});
  });

  it.each([
    ['without a cookie', (s: string) => ({q: {code: 'c', state: s}, cookie: undefined})],
    ['with a tampered state', (s: string) => ({q: {code: 'c', state: s.replace(/.$/, c => (c === '0' ? '1' : '0'))}, cookie: 'k'})],
    ['with a malformed state', () => ({q: {code: 'c', state: 'abc'}, cookie: 'k'})],
    ['with a foreign nonce cookie', (s: string) => ({q: {code: 'c', state: s}, cookie: 'ig_oauth_nonce=' + 'b'.repeat(64)})],
  ])('rejects %s without touching the database', async (_n, build) => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {state, cookie} = await start(user.id, workspace.id);
    const {q, cookie: override} = build(state);
    const res = await callback(q, override === 'k' ? cookie : override);
    expect(Object.fromEntries(location(res).searchParams)).toEqual({tab: 'social', socialResult: 'error'});
    expect(complete).not.toHaveBeenCalled();
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('accepts a state once: replay and concurrent callbacks yield a single connection', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {state, cookie} = await start(user.id, workspace.id);
    const results = await Promise.all([callback({code: 'c', state}, cookie), callback({code: 'c', state}, cookie)]);
    const outcomes = results.map(r => location(r).searchParams.get('socialResult')).sort();
    expect(outcomes).toEqual(['connected', 'error']);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(1);
    expect(location(await callback({code: 'c', state}, cookie)).searchParams.get('socialResult')).toBe('error');
  });

  it('rejects an expired state', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {state, cookie} = await start(user.id, workspace.id);
    const {redis} = await import('../../database/redis.js');
    await redis.del(`social:oauth:instagram:${state}`);
    expect(location(await callback({code: 'c', state}, cookie)).searchParams.get('socialResult')).toBe('error');
    expect(complete).not.toHaveBeenCalled();
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('connects distinct Instagram identities in the same workspace', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    complete.mockResolvedValueOnce(connection() as never)
      .mockResolvedValueOnce(connection({platformUserId: '17841400000000002', username: 'outra'}) as never);
    for (let i = 0; i < 2; i++) {
      const {state, cookie} = await start(user.id, workspace.id);
      expect(location(await callback({code: 'c', state}, cookie)).searchParams.get('socialResult')).toBe('connected');
    }
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
    expect(accounts.map(account => account.platformUserId).sort()).toEqual(['17841400000000001', '17841400000000002']);
  });

  it('refuses a new direct connection for an identity already connected through Facebook', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const existing = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '17841400000000001',
      metaLogin: 'UNIFIED', status: 'CONNECTED', accessToken: 'old',
    }});
    const {state, cookie} = await start(user.id, workspace.id, {method: 'INSTAGRAM'});
    const result = location(await callback({code: 'c', state}, cookie));
    expect(result.searchParams.get('socialResult')).toBe('error');
    expect(result.searchParams.get('socialFailure')).toBe('all_connected');
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({id: existing.id, metaLogin: 'UNIFIED', accessToken: 'old'});
  });

  it.each([false, true])('uses the provider professional ID when a Facebook connection exists: %s', async alreadyConnected => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const professionalId = '17841400000000001';
    const existing = alreadyConnected ? await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: professionalId,
      metaLogin: 'UNIFIED', status: 'CONNECTED', accessToken: 'old',
    }}) : null;
    complete.mockRestore();
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({access_token: 'short-token', permissions: [...INSTAGRAM_REQUIRED_SCOPES, 'instagram_business_content_publish']}))
      .mockResolvedValueOnce(Response.json({access_token: 'long-token', expires_in: 3600}))
      .mockResolvedValueOnce(new Response(`{"id":"999","user_id":${professionalId},"username":"brand","account_type":"BUSINESS"}`));
    vi.stubGlobal('fetch', fetch);
    const {state, cookie} = await start(user.id, workspace.id, {method: 'INSTAGRAM'});
    const result = location(await callback({code: 'c', state}, cookie));
    if (!existing) {
      expect(result.searchParams.get('socialResult')).toBe('select');
      fetch.mockResolvedValueOnce(new Response(`{"id":"999","user_id":${professionalId},"username":"brand","account_type":"BUSINESS"}`));
      const endpoint = `/workspaces/${workspace.id}/social-channels/instagram/connections/${result.searchParams.get('socialConnection')}`;
      expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: [professionalId]})).status).toBe(200);
    }
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
    expect(accounts).toHaveLength(1);
    expect(accounts[0]!.platformUserId).toBe(professionalId);
    if (existing) {
      expect(result.searchParams.get('socialFailure')).toBe('all_connected');
      expect(accounts[0]).toMatchObject({id: existing.id, metaLogin: 'UNIFIED', accessToken: 'old'});
    } else {
      expect(accounts[0]!.meta).toMatchObject({appScopedId: '999'});
    }
  });

  it('reports cancellation with the validated Workspace id and does not connect', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {state, cookie} = await start(user.id, workspace.id);
    const res = await callback({error: 'access_denied', error_reason: 'user_denied', state}, cookie);
    expect(Object.fromEntries(location(res).searchParams)).toEqual({tab: 'social', workspaceId: workspace.id, socialResult: 'cancelled'});
    expect(complete).not.toHaveBeenCalled();
  });

  it('refuses when a required permission was not granted', async () => {
    complete.mockResolvedValue(connection({scopes: ['instagram_business_basic']}) as never);
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {state, cookie} = await start(user.id, workspace.id);
    expect(location(await callback({code: 'c', state}, cookie)).searchParams.get('socialResult')).toBe('error');
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('reports provider failures as error with no leak', async () => {
    complete.mockRejectedValue(new InstagramAdapterError('TOKEN_REJECTED'));
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {state, cookie} = await start(user.id, workspace.id);
    const res = await callback({code: 'c', state}, cookie);
    expect(location(res).searchParams.get('socialResult')).toBe('error');
    expect(location(res).searchParams.get('workspaceId')).toBe(workspace.id);
  });

  it('checks the role in the database when the callback arrives (revoked during OAuth)', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {state, cookie} = await start(user.id, workspace.id);
    await prisma.membership.deleteMany({where: {userId: user.id, workspaceId: workspace.id}});
    const res = await callback({code: 'c', state}, cookie);
    expect(Object.fromEntries(location(res).searchParams)).toEqual({tab: 'social', socialResult: 'error'});
    expect(complete).not.toHaveBeenCalled();
    const demoted = await factories.createUserWithWorkspace();
    const second = await start(demoted.user.id, demoted.workspace.id);
    await prisma.membership.updateMany({where: {userId: demoted.user.id}, data: {role: 'MEMBER'}});
    expect(location(await callback({code: 'c', state: second.state}, second.cookie)).searchParams.get('socialResult')).toBe('error');
  });

  describe('reconnect', () => {
    async function existing(workspaceId: string, status: 'TOKEN_EXPIRED' | 'DISCONNECTED') {
      return prisma.socialAccount.create({
        data: {
          workspaceId,
          platform: 'INSTAGRAM',
          platformUserId: '17841400000000001',
          status,
          accessToken: status === 'DISCONNECTED' ? null : 'old',
          connectedAt: new Date('2026-01-01'),
        },
      });
    }

    it.each(['TOKEN_EXPIRED', 'DISCONNECTED'] as const)('keeps the local id, re-encrypts and moves connectedAt from %s', async status => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const old = await existing(workspace.id, status);
      const {state, cookie} = await start(user.id, workspace.id, {accountId: old.id});
      const res = await callback({code: 'c', state}, cookie);
      expect(location(res).searchParams.get('socialResult')).toBe('connected');
      const rows = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({id: old.id, status: 'CONNECTED', errorMessage: null, disconnectedAt: null});
      expect(decryptSocialToken(rows[0]!.accessToken!, KEY)).toBe('long-token');
      expect(rows[0]!.connectedAt.getTime()).toBeGreaterThan(new Date('2026-06-01').getTime());
    });

    it('refuses a different Instagram identity and leaves the row untouched', async () => {
      complete.mockResolvedValue(connection({platformUserId: '17841499999999999'}) as never);
      const {user, workspace} = await factories.createUserWithWorkspace();
      const old = await existing(workspace.id, 'TOKEN_EXPIRED');
      const {state, cookie} = await start(user.id, workspace.id, {accountId: old.id});
      const res = await callback({code: 'c', state}, cookie);
      expect(location(res).searchParams.get('socialResult')).toBe('error');
      const rows = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({id: old.id, status: 'TOKEN_EXPIRED', accessToken: 'old'});
    });

    it.each([false, true])('reconnects a Facebook-linked card through Instagram only for the same identity: %s', async wrongAccount => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const old = await prisma.socialAccount.create({data: {
        workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '17841400000000001',
        metaLogin: 'UNIFIED', status: 'CONNECTED', accessToken: 'old-page-token',
        timezone: 'America/Sao_Paulo', postingGoal: 5, position: 7,
      }});
      if (wrongAccount) complete.mockResolvedValue(connection({platformUserId: '17841400000000002'}) as never);
      const {state, cookie} = await start(user.id, workspace.id, {accountId: old.id, method: 'INSTAGRAM'});
      const result = location(await callback({code: 'c', state}, cookie));
      if (wrongAccount) {
        expect(result.searchParams.get('socialFailure')).toBe('wrong_account');
      } else {
        expect(result.searchParams.get('socialResult')).toBe('select');
        const endpoint = `/workspaces/${workspace.id}/social-channels/instagram/connections/${result.searchParams.get('socialConnection')}`;
        expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: [old.platformUserId]})).status).toBe(200);
      }
      const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
      expect(accounts).toHaveLength(1);
      expect(accounts[0]).toMatchObject({id: old.id, platformUserId: old.platformUserId, timezone: old.timezone, postingGoal: 5, position: 7});
      if (wrongAccount) expect(accounts[0]).toMatchObject({metaLogin: 'UNIFIED', accessToken: 'old-page-token'});
      else {
        expect(accounts[0]!.metaLogin).toBe('INSTAGRAM');
        expect(decryptSocialToken(accounts[0]!.accessToken!, KEY)).toBe('long-token');
      }
    });

    it('the same identity can be linked to two Workspaces independently', async () => {
      const a = await factories.createUserWithWorkspace();
      const b = await factories.createUserWithWorkspace();
      for (const {user, workspace} of [a, b]) {
        const {state, cookie} = await start(user.id, workspace.id);
        await callback({code: 'c', state}, cookie);
      }
      expect(await prisma.socialAccount.count({where: {platformUserId: '17841400000000001'}})).toBe(2);
    });
  });

  it('is 404 when Instagram is disabled', async () => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'false');
    expect((await callback({code: 'c', state: 'x'})).status).toBe(404);
  });
});

describe('Instagram through Facebook', () => {
  const base = (workspaceId: string) => `/workspaces/${workspaceId}/social-channels/instagram`;
  const facebookScopes = [
    'pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish',
    'instagram_manage_comments', 'instagram_manage_messages', 'pages_manage_metadata',
  ];

  beforeEach(() => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'false');
    vi.stubEnv('FACEBOOK_APP_ID', '2001');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'facebook-secret');
    vi.stubEnv('INSTAGRAM_WEBHOOK_VERIFY_TOKEN', 'v');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', KEY);
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('preserves state for configured Meta login and refuses a missing publishing grant', async () => {
    vi.stubEnv('INSTAGRAM_FACEBOOK_CONFIG_ID', '123456');
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    expect(started.status).toBe(200);
    const authorization = new URL(started.body.data.url);
    expect(authorization.searchParams.get('config_id')).toBe('123456');
    expect(authorization.searchParams.get('response_type')).toBe('code');
    expect(authorization.searchParams.get('override_default_response_type')).toBe('true');
    expect(authorization.searchParams.has('scope')).toBe(false);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    const fetch = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.filter(scope => scope !== 'instagram_content_publish').map(permission => ({permission, status: 'granted'}))});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal('fetch', fetch);
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialFailure')).toBe('missing_permission');
    expect(result.searchParams.has('socialConnection')).toBe(false);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect(fetch.mock.calls.every(([input]) => !new URL(input).pathname.endsWith('/me/accounts'))).toBe(true);
  });

  it.each([
    ['', false], ['123456', false], ['', true],
  ])('offers identities from paginated Facebook pages (configuration %s, empty first page %s)', async (configId, emptyFirst) => {
    vi.stubEnv('INSTAGRAM_FACEBOOK_CONFIG_ID', configId);
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    expect(started.status).toBe(200);
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    const page = (id: string) => ({id: `10${id}`, name: `Page ${id}`, access_token: `token-${id}`, instagram_business_account: {id: `90${id}`}});
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/accounts') return url.searchParams.has('after')
        ? Response.json({data: [page('2')]})
        : Response.json({data: emptyFirst ? [] : [page('1')], paging: {next: 'https://graph.facebook.com/v25.0/me/accounts?after=next', cursors: {after: 'next'}}});
      if (path === '901' || path === '902') return Response.json({id: path, username: `shop${path}`});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialResult')).toBe('select');
    const chooser = await request(app).get(`${base(workspace.id)}/connections/${result.searchParams.get('socialConnection')}`)
      .set('Cookie', session(user.id));
    expect(chooser.status).toBe(200);
    expect(chooser.body.data.identities.map((identity: {id: string}) => identity.id)).toEqual(emptyFirst ? ['902'] : ['901', '902']);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('does not offer or connect accounts when Facebook pagination fails partway through', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    expect(started.status).toBe(200);
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    const fetch = vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/accounts') return url.searchParams.has('after')
        ? Response.json({error: {code: 4, message: 'rate limit'}}, {status: 400})
        : Response.json({data: [{id: '1001', name: 'Page', access_token: 'page-token', instagram_business_account: {id: '9001'}}], paging: {next: 'https://graph.facebook.com/v25.0/me/accounts?after=next', cursors: {after: 'next'}}});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal('fetch', fetch);
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialResult')).toBe('error');
    expect(result.searchParams.has('socialConnection')).toBe(false);
    expect(fetch.mock.calls.some(([input]) => new URL(input).pathname.endsWith('/9001'))).toBe(false);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('offers and connects the linked identity when its Instagram profile lookup times out', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/accounts') return Response.json({data: [{id: '1001', name: 'My Page', access_token: 'page-token', instagram_business_account: {id: '9001'}}]});
      if (path === '9001') throw new DOMException('Profile request timed out', 'TimeoutError');
      if (path === '1001') return Response.json({id: '1001', instagram_business_account: {id: '9001'}});
      if (path === '1001/subscribed_apps') return Response.json({success: true});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialResult')).toBe('select');
    const endpoint = `${base(workspace.id)}/connections/${result.searchParams.get('socialConnection')}`;
    const chooser = await request(app).get(endpoint).set('Cookie', session(user.id));
    expect(chooser.body.data.identities).toEqual([expect.objectContaining({id: '9001', username: null, displayName: 'My Page'})]);
    expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: ['9001']})).status).toBe(200);
    expect(await prisma.socialAccount.findFirstOrThrow({where: {workspaceId: workspace.id}}))
      .toMatchObject({platformUserId: '9001', username: null, displayName: 'My Page', metaLogin: 'UNIFIED'});
  });

  it('uses the Instagram username when Meta returns a null profile name in the callback', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/accounts') return Response.json({data: [{id: '1001', name: 'My Page', access_token: 'page-token', instagram_business_account: {id: '9001'}}]});
      if (path === '9001') return Response.json({id: '9001', username: 'shop', name: null});
      if (path === '1001') return Response.json({id: '1001', instagram_business_account: {id: '9001'}});
      if (path === '1001/subscribed_apps') return Response.json({success: true});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    const endpoint = `${base(workspace.id)}/connections/${result.searchParams.get('socialConnection')}`;
    const chooser = await request(app).get(endpoint).set('Cookie', session(user.id));
    expect(chooser.body.data.identities).toEqual([expect.objectContaining({id: '9001', username: 'shop', displayName: 'shop'})]);
    expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: ['9001']})).status).toBe(200);
    expect(await prisma.socialAccount.findFirstOrThrow({where: {workspaceId: workspace.id}}))
      .toMatchObject({platformUserId: '9001', username: 'shop', displayName: 'shop'});
  });

  it('skips unlinked Facebook pages across paginated callback results', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/accounts') return url.searchParams.has('after')
        ? Response.json({data: [{id: '1002', name: 'Linked', access_token: 'page-token', instagram_business_account: {id: '9002'}}]})
        : Response.json({data: [{id: '1001', name: 'Unlinked', access_token: 'other-token'}], paging: {next: 'https://graph.facebook.com/v25.0/me/accounts?after=next', cursors: {after: 'next'}}});
      if (path === '9002') return Response.json({id: '9002', username: 'shop'});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialResult')).toBe('select');
    const chooser = await request(app).get(`${base(workspace.id)}/connections/${result.searchParams.get('socialConnection')}`)
      .set('Cookie', session(user.id));
    expect(chooser.body.data.identities).toEqual([expect.objectContaining({id: '9002', username: 'shop'})]);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('connects an Instagram identity discovered through a Facebook business portfolio', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: [...facebookScopes, 'business_management'].map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/accounts' || path === '2001/client_pages') return Response.json({data: []});
      if (path === 'me/businesses') return Response.json({data: [{id: '2001'}]});
      if (path === '2001/owned_pages') return Response.json({data: [{id: '1001', name: 'Portfolio Page', access_token: 'portfolio-token', instagram_business_account: {id: '9001'}}]});
      if (path === '9001') return Response.json({id: '9001', username: 'portfolio_ig', name: 'Portfolio IG'});
      if (path === '1001') return Response.json({id: '1001', instagram_business_account: {id: '9001'}});
      if (path === '1001/subscribed_apps') return Response.json({success: true});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialResult')).toBe('select');
    const endpoint = `${base(workspace.id)}/connections/${result.searchParams.get('socialConnection')}`;
    const chooser = await request(app).get(endpoint).set('Cookie', session(user.id));
    expect(chooser.body.data.identities).toEqual([expect.objectContaining({id: '9001', username: 'portfolio_ig'})]);
    expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: ['9001']})).status).toBe(200);
    const account = await prisma.socialAccount.findFirstOrThrow({where: {workspaceId: workspace.id}});
    expect(account).toMatchObject({platformUserId: '9001', username: 'portfolio_ig', status: 'CONNECTED', metaLogin: 'UNIFIED'});
    expect(decryptSocialToken(account.accessToken!, KEY)).toBe('portfolio-token');
  });

  it('reports missing page access when Facebook lists a linked page without its token', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    const fetchMock = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: '1001', name: 'Page', instagram_business_account: {id: '9001'}}]});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialFailure')).toBe('page_access');
    expect(result.searchParams.has('socialConnection')).toBe(false);
    expect(fetchMock.mock.calls.some(([input]) => new URL(input).pathname.endsWith('/9001'))).toBe(false);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('offers all 45 identities after describing linked pages in batches', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    const pages = Array.from({length: 45}, (_, index) => ({
      id: String(1001 + index), name: `Page ${index}`, access_token: `token-${index}`,
      instagram_business_account: {id: String(9001 + index)},
    }));
    const fetchMock = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/accounts') return Response.json({data: pages});
      if (/^9\d+$/.test(path)) return Response.json({id: path, username: `shop${path}`});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialResult')).toBe('select');
    const chooser = await request(app).get(`${base(workspace.id)}/connections/${result.searchParams.get('socialConnection')}`)
      .set('Cookie', session(user.id));
    expect(chooser.body.data.identities).toHaveLength(45);
    expect(fetchMock.mock.calls.filter(([input]) => /\/9\d+$/.test(new URL(input).pathname))).toHaveLength(45);
  });

  it('hides an Instagram identity already connected directly when Facebook discovers it', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '9001',
      meta: {appScopedId: '999'}, metaLogin: 'INSTAGRAM', status: 'CONNECTED', accessToken: 'old',
    }});
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    expect(started.status).toBe(200);
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: '1001', name: 'Page', access_token: 'page-token', instagram_business_account: {id: '9001'}}]});
      if (path === '9001') return Response.json({id: '9001', username: 'shop'});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialFailure')).toBe('all_connected');
    expect(result.searchParams.has('socialConnection')).toBe(false);
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({id: old.id, accessToken: 'old', metaLogin: 'INSTAGRAM'});
  });

  it('does not look up an already connected Instagram identity before offering the available page', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '9001',
      metaLogin: 'INSTAGRAM', status: 'CONNECTED', accessToken: 'old',
    }});
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    const fetchMock = vi.fn(async (input: URL | string) => {
      const path = new URL(input).pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/accounts') return Response.json({data: [
        {id: '1001', name: 'Taken', access_token: 'taken-token', instagram_business_account: {id: '9001'}},
        {id: '1002', name: 'Available', access_token: 'free-token', instagram_business_account: {id: '9002'}},
      ]});
      if (path === '9001' || path === '9002') return Response.json({id: path, username: `shop${path}`});
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialResult')).toBe('select');
    const chooser = await request(app).get(`${base(workspace.id)}/connections/${result.searchParams.get('socialConnection')}`)
      .set('Cookie', session(user.id));
    expect(chooser.body.data.identities).toEqual([expect.objectContaining({id: '9002'})]);
    expect(fetchMock.mock.calls.some(([input]) => new URL(input).pathname.endsWith('/9001'))).toBe(false);
  });

  it('reports a missing Facebook selection ticket as expired', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const endpoint = `${base(workspace.id)}/connections/${'a'.repeat(64)}`;
    expect((await request(app).get(endpoint).set('Cookie', session(user.id))).status).toBe(404);
    expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: ['9001']})).status).toBe(404);
  });

  it('offers two linked Instagram accounts, then verifies and stores only the selected Page token', async () => {
    vi.stubEnv('INSTAGRAM_FACEBOOK_SCOPES', [...facebookScopes, 'old_scope'].join(','));
    const {user, workspace} = await factories.createUserWithWorkspace();
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED'});
    expect(started.status).toBe(200);
    const authorization = new URL(started.body.data.url);
    expect(authorization.hostname).toBe('www.facebook.com');
    expect(authorization.searchParams.get('scope')?.split(',')).toEqual(expect.arrayContaining(facebookScopes));
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    vi.stubEnv('INSTAGRAM_FACEBOOK_SCOPES', [...facebookScopes, 'new_scope'].join(','));
    const fetchMock = vi.fn(async (input: URL | string, init?: RequestInit) => {
      const url = new URL(input);
      expect(url.hostname).toBe('graph.facebook.com');
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') {
        return Response.json({access_token: url.searchParams.has('fb_exchange_token') ? 'long-user' : 'short-user'});
      }
      if (path === 'me/permissions') return Response.json({
        data: facebookScopes.map(permission => ({permission, status: 'granted'})),
      });
      if (path === 'me/accounts') return Response.json({data: [
        {id: '1001', name: 'First Page', access_token: 'secret-first', instagram_business_account: {id: '9001'}},
        {id: '1002', name: 'Second Page', access_token: 'secret-second', instagram_business_account: {id: '9002'}},
        {id: '1003', name: 'Unlinked Page', access_token: 'secret-third'},
      ]});
      if (path === '9001' || path === '9002') return Response.json({id: path, username: `shop${path}`});
      if (path === '1002') return Response.json({id: '1002', instagram_business_account: {id: '9002'}});
      if (path === '1002/subscribed_apps') {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret-second');
        return Response.json({success: true});
      }
      throw new Error(`Unexpected Graph request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const returned = await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce);
    expect(returned.status).toBe(302);
    const ticket = location(returned).searchParams.get('socialConnection');
    expect(ticket).toBeTruthy();
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);

    const endpoint = `${base(workspace.id)}/connections/${ticket}`;
    const chooser = await request(app).get(endpoint).set('Cookie', session(user.id));
    expect(chooser.status).toBe(200);
    expect(chooser.body.data.identities).toEqual([
      expect.objectContaining({id: '9001', username: 'shop9001', locked: false}),
      expect.objectContaining({id: '9002', username: 'shop9002', locked: false}),
    ]);
    expect(JSON.stringify(chooser.body)).not.toMatch(/secret-(first|second|third)|long-user/);

    expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: ['9999']})).status).toBe(400);
    const finished = await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: ['9002']});
    expect(finished.status).toBe(200);
    const account = await prisma.socialAccount.findFirstOrThrow({where: {workspaceId: workspace.id}});
    expect(account).toMatchObject({platformUserId: '9002', metaLogin: 'UNIFIED', tokenExpiresAt: null, webhookSubscribed: true});
    expect(decryptSocialToken(account.accessToken!, KEY)).toBe('secret-second');
    expect(account.meta).toMatchObject({pageId: '1002', pageName: 'Second Page'});
    expect(account.scopes).toContain('old_scope');
    expect(account.scopes).not.toContain('new_scope');
    expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: ['9002']})).status).toBe(404);
  });

  it.each([false, true])('reconnects an Instagram card through Facebook only for the same identity: %s', async wrongAccount => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '9001',
      metaLogin: 'INSTAGRAM', status: 'CONNECTED', accessToken: 'old-instagram-token',
      timezone: 'America/Sao_Paulo', postingGoal: 5, position: 7,
    }});
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED', accountId: old.id});
    expect(started.status).toBe(200);
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    const identity = wrongAccount ? '9002' : '9001';
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: '1001', name: 'Page', access_token: 'page-token', instagram_business_account: {id: identity}}]});
      if (path === identity) return Response.json({id: identity, username: 'shop'});
      if (path === '1001') return Response.json({id: '1001', instagram_business_account: {id: identity}});
      if (path === '1001/subscribed_apps') return Response.json({success: true});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    if (wrongAccount) {
      expect(result.searchParams.get('socialFailure')).toBe('page_not_found');
    } else {
      expect(result.searchParams.get('socialResult')).toBe('select');
      const endpoint = `${base(workspace.id)}/connections/${result.searchParams.get('socialConnection')}`;
      expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: [identity]})).status).toBe(200);
    }
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({id: old.id, platformUserId: old.platformUserId, timezone: old.timezone, postingGoal: 5, position: 7});
    if (wrongAccount) expect(accounts[0]).toMatchObject({metaLogin: 'INSTAGRAM', accessToken: 'old-instagram-token'});
    else {
      expect(accounts[0]!.metaLogin).toBe('UNIFIED');
      expect(decryptSocialToken(accounts[0]!.accessToken!, KEY)).toBe('page-token');
    }
  });

  it('reconnects a Facebook-linked Instagram card in place with a fresh page token', async () => {
    const wrongAccount = false;
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '9001',
      metaLogin: 'UNIFIED', status: 'CONNECTED', accessToken: 'old-instagram-token',
      timezone: 'America/Sao_Paulo', postingGoal: 5, position: 7,
    }});
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED', accountId: old.id});
    expect(started.status).toBe(200);
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    const identity = wrongAccount ? '9002' : '9001';
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: '1001', name: 'Page', access_token: 'page-token', instagram_business_account: {id: identity}}]});
      if (path === identity) return Response.json({id: identity, username: 'shop'});
      if (path === '1001') return Response.json({id: '1001', instagram_business_account: {id: identity}});
      if (path === '1001/subscribed_apps') return Response.json({success: true});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    if (wrongAccount) {
      expect(result.searchParams.get('socialFailure')).toBe('page_not_found');
    } else {
      expect(result.searchParams.get('socialResult')).toBe('select');
      const endpoint = `${base(workspace.id)}/connections/${result.searchParams.get('socialConnection')}`;
      expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: [identity]})).status).toBe(200);
    }
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({id: old.id, platformUserId: old.platformUserId, timezone: old.timezone, postingGoal: 5, position: 7});
    if (wrongAccount) expect(accounts[0]).toMatchObject({metaLogin: 'INSTAGRAM', accessToken: 'old-instagram-token'});
    else {
      expect(accounts[0]!.metaLogin).toBe('UNIFIED');
      expect(decryptSocialToken(accounts[0]!.accessToken!, KEY)).toBe('page-token');
    }
  });

  it('looks up the professional identity when reconnecting a legacy Instagram card through Facebook', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: 'app-scoped-1',
      metaLogin: 'INSTAGRAM', status: 'CONNECTED', accessToken: encryptSocialToken('instagram-token', KEY),
    }});
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED', accountId: old.id});
    expect(started.status).toBe(200);
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    const fetchMock = vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (url.hostname === 'graph.instagram.com' && path === 'me') return Response.json({id: 'app-scoped-1', user_id: 'ig-pro-1', username: 'shop'});
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: 'page-1', name: 'Page', access_token: 'page-token', instagram_business_account: {id: 'ig-pro-1'}}]});
      if (path === 'ig-pro-1') return Response.json({id: 'ig-pro-1', username: 'shop'});
      if (path === 'page-1') return Response.json({id: 'page-1', instagram_business_account: {id: 'ig-pro-1'}});
      if (path === 'page-1/subscribed_apps') return Response.json({success: true});
      throw new Error(`Unexpected Graph request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialResult')).toBe('select');
    const endpoint = `${base(workspace.id)}/connections/${result.searchParams.get('socialConnection')}`;
    expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: ['ig-pro-1']})).status).toBe(200);
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({id: old.id, platformUserId: 'ig-pro-1', metaLogin: 'UNIFIED'});
    expect(decryptSocialToken(accounts[0]!.accessToken!, KEY)).toBe('page-token');
  });

  it('preserves the handle and avatar when reconnect profile lookup times out', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await prisma.socialAccount.create({data: {
      workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '9001',
      metaLogin: 'INSTAGRAM', status: 'CONNECTED', accessToken: 'old-instagram-token', username: 'old_handle', avatarUrl: 'https://example.com/avatar.jpg',
      timezone: 'America/Sao_Paulo', postingGoal: 5, position: 7,
    }});
    const started = await request(app).post(`${base(workspace.id)}/connect`)
      .set('Cookie', session(user.id)).send({method: 'UNIFIED', accountId: old.id});
    expect(started.status).toBe(200);
    const authorization = new URL(started.body.data.url);
    const nonce = (started.headers['set-cookie'] as unknown as string[]).find(value => value.startsWith('ig_oauth_nonce='))!.split(';')[0]!;
    const identity = '9001';
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = new URL(input);
      const path = url.pathname.split('/').slice(2).join('/');
      if (path === 'oauth/access_token') return Response.json({access_token: 'user-token'});
      if (path === 'me/permissions') return Response.json({data: facebookScopes.map(permission => ({permission, status: 'granted'}))});
      if (path === 'me/businesses') return Response.json({data: []});
      if (path === 'me/accounts') return Response.json({data: [{id: '1001', name: 'Page', access_token: 'page-token', instagram_business_account: {id: identity}}]});
      if (path === identity) throw new DOMException('Timed out', 'TimeoutError');
      if (path === '1001') return Response.json({id: '1001', instagram_business_account: {id: identity}});
      if (path === '1001/subscribed_apps') return Response.json({success: true});
      throw new Error(`Unexpected Graph request: ${path}`);
    }));
    const result = location(await request(app).get('/instagram/facebook/callback')
      .query({code: 'test-code', state: authorization.searchParams.get('state')}).set('Cookie', nonce));
    expect(result.searchParams.get('socialResult')).toBe('select');
    const endpoint = base(workspace.id) + '/connections/' + result.searchParams.get('socialConnection');
    expect((await request(app).post(endpoint).set('Cookie', session(user.id)).send({identities: [identity]})).status).toBe(200);
    const accounts = await prisma.socialAccount.findMany({where: {workspaceId: workspace.id}});
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({id: old.id, platformUserId: old.platformUserId, timezone: old.timezone, postingGoal: 5, position: 7});
    expect(accounts[0]).toMatchObject({metaLogin: 'UNIFIED', username: 'old_handle', avatarUrl: 'https://example.com/avatar.jpg'});
    expect(decryptSocialToken(accounts[0]!.accessToken!, KEY)).toBe('page-token');
  });

});
