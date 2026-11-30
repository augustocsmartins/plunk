import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {HttpException} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {InstagramAdapter} from '../../services/social/InstagramAdapter.js';
import {encryptSocialToken} from '../../services/social/socialTokenCrypto.js';
import {SocialChannels} from '../SocialChannels.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers(new SocialChannels());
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
const session = (userId: string) => `next_token=${jwt.sign(userId)}`;

async function account(workspaceId: string, overrides: Record<string, unknown> = {}) {
  return prisma.socialAccount.create({
    data: {
      workspaceId,
      platform: 'INSTAGRAM',
      platformUserId: String(Math.floor(Math.random() * 1e12) + 1),
      username: 'loja',
      accessToken: 'enc',
      tokenExpiresAt: new Date(Date.now() + 1e9),
      scopes: ['instagram_business_basic', 'instagram_business_content_publish'],
      webhookSubscribed: true,
      ...overrides,
    },
  });
}

describe('SocialChannels controller', () => {
  beforeEach(() => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'true');
    vi.stubEnv('INSTAGRAM_APP_ID', '123456');
    vi.stubEnv('INSTAGRAM_APP_SECRET', 's');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'f');
    vi.stubEnv('INSTAGRAM_WEBHOOK_VERIFY_TOKEN', 'v');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('requires a session: none or an API key give 401', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const path = `/workspaces/${workspace.id}/social-channels`;
    expect((await request(app).get(path)).status).toBe(401);
    expect((await request(app).get(path).auth(workspace.secret, {type: 'bearer'})).status).toBe(401);
    expect((await request(app).post(`${path}/instagram/connect`).auth(workspace.secret, {type: 'bearer'})).status).toBe(401);
    expect((await request(app).delete(`${path}/x`).auth(workspace.secret, {type: 'bearer'})).status).toBe(401);
  });

  it('lists accounts (disconnected included) as public DTOs for any member, and hides other Workspaces', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {workspace: other} = await factories.createUserWithWorkspace();
    const a = await account(workspace.id);
    await account(workspace.id, {status: 'DISCONNECTED', accessToken: null});
    await account(other.id);
    await prisma.membership.updateMany({where: {userId: user.id}, data: {role: 'MEMBER'}});

    const res = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', session(user.id));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveLength(2);
    const dto = res.body.data.find((d: {id: string}) => d.id === a.id);
    expect(dto.capabilities).toMatchObject({publish: true, insights: false, refresh: true, webhooks: true});
    expect(JSON.stringify(res.body)).not.toMatch(/accessToken|refreshToken|scopes|"meta"|enc/);

    const outsider = await factories.createUserWithWorkspace();
    expect(
      (await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', session(outsider.user.id))).status,
    ).toBe(404);
  });

  it('lists media for the linked account using only its cursor and rejects foreign accounts', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const own = await account(workspace.id, {accessToken: encryptSocialToken('token', 'a'.repeat(64))});
    const foreign = await account(other.workspace.id);
    const listMedia = vi.spyOn(InstagramAdapter.prototype, 'listMedia').mockResolvedValue({
      data: [{id: '555', caption: 'A Reel'}],
      nextCursor: 'next',
    });
    const list = (accountId: string) => request(app)
      .get(`/workspaces/${workspace.id}/social-channels/${accountId}/media?after=current`)
      .set('Cookie', session(user.id));
    try {
      expect((await list(foreign.id)).status).toBe(404);
      expect(listMedia).not.toHaveBeenCalled();

      const res = await list(own.id);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({success: true, data: {data: [{id: '555', caption: 'A Reel'}], nextCursor: 'next'}});
      expect(listMedia).toHaveBeenCalledWith('token', own.platformUserId, {after: 'current'});
    } finally {
      listMedia.mockRestore();
    }
  });

  describe('connect', () => {
    const connect = (workspaceId: string, userId: string, body: object = {}) =>
      request(app)
        .post(`/workspaces/${workspaceId}/social-channels/instagram/connect`)
        .set('Cookie', session(userId))
        .send(body);

    it('returns the consent URL with a state and a browser-bound HttpOnly Lax cookie', async () => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const res = await connect(workspace.id, user.id);
      expect(res.status).toBe(200);
      const url = new URL(res.body.data.url);
      expect(url.hostname).toBe('www.instagram.com');
      expect(url.searchParams.get('state')).toMatch(/^[0-9a-f]{64}$/);
      const cookie = (res.headers['set-cookie'] as unknown as string[])[0]!;
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toContain('Secure');
    });

    it('refuses MEMBER (403), non-members (404) and a foreign origin (403)', async () => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      await prisma.membership.updateMany({where: {userId: user.id}, data: {role: 'MEMBER'}});
      expect((await connect(workspace.id, user.id)).status).toBe(403);
      const {user: outsider} = await factories.createUserWithWorkspace();
      expect((await connect(workspace.id, outsider.id)).status).toBe(404);
      const admin = await factories.createUserWithWorkspace();
      const res = await request(app)
        .post(`/workspaces/${admin.workspace.id}/social-channels/instagram/connect`)
        .set('Cookie', session(admin.user.id))
        .set('Origin', 'https://evil.example')
        .send({});
      expect(res.status).toBe(403);
    });

    it('is 404 when disabled, and 404 for a reconnect id from another Workspace', async () => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const {workspace: other} = await factories.createUserWithWorkspace();
      const foreign = await account(other.id);
      expect((await connect(workspace.id, user.id, {accountId: foreign.id})).status).toBe(404);
      vi.stubEnv('INSTAGRAM_ENABLED', 'false');
      expect((await connect(workspace.id, user.id)).status).toBe(404);
    });

    it('rejects unknown body fields with 400', async () => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      expect((await connect(workspace.id, user.id, {foo: 1})).status).toBe(400);
    });
  });

  describe('automation ownership', () => {
    const put = (workspaceId: string, accountId: string) =>
      request(app).put(`/workspaces/${workspaceId}/social-channels/${accountId}/automation`);

    it('requires a session, trusted origin and a fresh OWNER or ADMIN role', async () => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const a = await account(workspace.id);
      const body = {mode: 'ACTIVE'};
      expect((await put(workspace.id, a.id).auth(workspace.secret, {type: 'bearer'}).send(body)).status).toBe(401);
      expect((await put(workspace.id, a.id).set('Cookie', session(user.id)).set('Origin', 'https://evil.example').send(body)).status).toBe(403);
      await prisma.membership.updateMany({where: {userId: user.id}, data: {role: 'MEMBER'}});
      expect((await put(workspace.id, a.id).set('Cookie', session(user.id)).send(body)).status).toBe(403);
      await prisma.membership.updateMany({where: {userId: user.id}, data: {role: 'ADMIN'}});
      expect((await put(workspace.id, a.id).set('Cookie', session(user.id)).send({mode: 'unknown'})).status).toBe(400);
      expect((await put(workspace.id, a.id).set('Cookie', session(user.id)).send(body)).status).toBe(200);
    });

    it('exposes only local ownership and refuses a foreign account id', async () => {
      const a = await factories.createUserWithWorkspace();
      const b = await factories.createUserWithWorkspace();
      const local = await account(a.workspace.id);
      const foreign = await account(b.workspace.id, {platformUserId: local.platformUserId});

      expect((await put(a.workspace.id, foreign.id).set('Cookie', session(a.user.id)).send({mode: 'ACTIVE'})).status).toBe(404);
      const active = await put(a.workspace.id, local.id).set('Cookie', session(a.user.id)).send({mode: 'ACTIVE'});
      expect(active.body.data.automation).toMatchObject({mode: 'ACTIVE', available: true, draining: false});
      const conflict = await put(b.workspace.id, foreign.id).set('Cookie', session(b.user.id)).send({mode: 'SHADOW'});
      expect(conflict.status).toBe(409);
      expect(conflict.text).not.toContain(a.workspace.id);
      const listed = await request(app).get(`/workspaces/${b.workspace.id}/social-channels`).set('Cookie', session(b.user.id));
      expect(listed.body.data[0].automation).toMatchObject({mode: 'OFF', available: false, draining: false, activatedAt: null});
    });
  });

  describe('disconnect', () => {
    const del = (workspaceId: string, accountId: string, userId: string) =>
      request(app).delete(`/workspaces/${workspaceId}/social-channels/${accountId}`).set('Cookie', session(userId));

    it('clears credentials, keeps the row and is idempotent (204 twice)', async () => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const a = await account(workspace.id, {refreshToken: 'r'});
      const first = await del(workspace.id, a.id, user.id);
      expect(first.status).toBe(204);
      expect(first.text).toBe('');
      const row = await prisma.socialAccount.findUniqueOrThrow({where: {id: a.id}});
      expect(row).toMatchObject({
        status: 'DISCONNECTED',
        accessToken: null,
        refreshToken: null,
        tokenExpiresAt: null,
        webhookSubscribed: false,
      });
      expect(row.disconnectedAt).not.toBeNull();
      expect((await del(workspace.id, a.id, user.id)).status).toBe(204);
      const again = await prisma.socialAccount.findUniqueOrThrow({where: {id: a.id}});
      expect(again.disconnectedAt).toEqual(row.disconnectedAt);
    });

    it('handles concurrent disconnects, MEMBER role, other Workspace ids and unknown ids', async () => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const a = await account(workspace.id);
      const results = await Promise.all([del(workspace.id, a.id, user.id), del(workspace.id, a.id, user.id)]);
      expect(results.map(r => r.status)).toEqual([204, 204]);

      const {workspace: other} = await factories.createUserWithWorkspace();
      const foreign = await account(other.id);
      expect((await del(workspace.id, foreign.id, user.id)).status).toBe(404);
      expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: foreign.id}})).status).toBe('CONNECTED');
      expect((await del(workspace.id, 'nope', user.id)).status).toBe(404);

      const b = await account(workspace.id);
      await prisma.membership.updateMany({where: {userId: user.id}, data: {role: 'MEMBER'}});
      await new Promise(r => setTimeout(r, 0));
      expect((await del(workspace.id, b.id, user.id)).status).toBe(403);
    });

    it('does not let a delayed renewal restore a disconnected link', async () => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const a = await account(workspace.id, {accessToken: 'old'});
      await del(workspace.id, a.id, user.id);
      const renewed = await prisma.socialAccount.updateMany({
        where: {id: a.id, status: 'CONNECTED', accessToken: 'old'},
        data: {accessToken: 'new'},
      });
      expect(renewed.count).toBe(0);
    });
  });
});
