/** User API keys (TryPost `ApiKeyApiTest`, `ApiKeyControllerTest`, `LoadWorkspaceFromTokenTest`): created by admins, shown once, acting as their owner. */
import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {HttpException} from '../../exceptions/index.js';
import {jwt, requireAuth} from '../../middleware/auth.js';
import {apiGuard} from '../../middleware/publicApi.js';
import {MembershipService} from '../../services/MembershipService.js';
import {authenticateUserApiKey, createApiKey, findActiveApiKey, generateApiKey, hashApiKey, regenerateApiKey, statusOf, validateApiKeyInput} from '../../services/ApiKeyService.js';
import {ApiKeys} from '../ApiKeys.js';

const prisma = getPrismaClient();

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new ApiKeys()]);
    this.app.get('/whoami', requireAuth, (_req, res) => void res.json(res.locals.auth));
    this.app.get('/guarded', apiGuard, (_req, res) => void res.json({ok: true}));
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error instanceof HttpException ? error.code : 500).json({success: false, message: (error as Error).message, errors: (error as {errors?: unknown}).errors});
    });
  }
}
const app = new TestServer().app;
const as = (userId: string, workspaceId: string) => ({Cookie: `next_token=${jwt.sign(userId)}`, 'X-Workspace-Id': workspaceId});

async function scene() {
  const {user, workspace} = await factories.createUserWithWorkspace();
  const member = await factories.createUser();
  await prisma.membership.create({data: {userId: member.id, workspaceId: workspace.id, role: 'MEMBER'}});
  return {user, member, workspace, auth: as(user.id, workspace.id), memberAuth: as(member.id, workspace.id)};
}
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('the key', () => {
  it('is ak_ plus random text, stored only as a SHA-256 hash with a recognizable prefix', async () => {
    const made = generateApiKey();
    expect(made.plain).toMatch(/^ak_[A-Za-z0-9_-]{43}$/);
    expect(made.hash).toBe(hashApiKey(made.plain));
    expect(made.prefix).toBe(made.plain.slice(0, 8));
    const s = await scene();
    const {key, plain} = await createApiKey(s.workspace.id, s.user.id, {name: 'ci'});
    expect(Object.values(key)).not.toContain(plain);
    expect((await findActiveApiKey(plain))?.id).toBe(key.id);
    expect(await findActiveApiKey('sk_something')).toBeNull();
  });

  it('classifies active, expiring soon and expired', () => {
    const now = new Date('2030-01-10T12:00:00Z');
    expect(statusOf({expiresAt: null}, now)).toBe('active');
    expect(statusOf({expiresAt: new Date('2030-03-01T00:00:00Z')}, now)).toBe('active');
    expect(statusOf({expiresAt: new Date('2030-01-15T00:00:00Z')}, now)).toBe('expiring_soon');
    expect(statusOf({expiresAt: new Date('2030-01-10T11:00:00Z')}, now)).toBe('expired');
  });

  it('validates the name (required, 255) and the expiration (a date, today or later, end of that day)', () => {
    const now = new Date('2030-01-10T12:00:00Z');
    expect(() => validateApiKeyInput({}, now)).toThrow();
    expect(() => validateApiKeyInput({name: ' '}, now)).toThrow();
    expect(() => validateApiKeyInput({name: 'x'.repeat(256)}, now)).toThrow();
    expect(() => validateApiKeyInput({name: 'a', expires_at: '2030-01-09'}, now)).toThrow();
    expect(() => validateApiKeyInput({name: 'a', expires_at: 'tomorrow'}, now)).toThrow();
    expect(validateApiKeyInput({name: 'a'}, now)).toEqual({name: 'a', expiresAt: null});
    expect(validateApiKeyInput({name: 'a', expires_at: '2030-01-10'}, now).expiresAt?.toISOString()).toBe('2030-01-10T23:59:59.999Z');
    expect(validateApiKeyInput({name: 'x'.repeat(255), expires_at: ''}, now).expiresAt).toBeNull();
  });
});

describe('the API of keys', () => {
  it('creates with the plain token once, lists without it, newest first and without revoked ones', async () => {
    const s = await scene();
    const created = await request(app).post('/api-keys').set(s.auth).send({name: 'ci', expires_at: day(30)});
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({name: 'ci', status: 'active'});
    expect(created.body.data.token).toMatch(/^ak_/);
    await request(app).post('/api-keys').set(s.auth).send({name: 'second'});
    const gone = await request(app).post('/api-keys').set(s.auth).send({name: 'gone'});
    await request(app).delete(`/api-keys/${gone.body.data.id}`).set(s.auth);
    const other = await scene();
    await createApiKey(other.workspace.id, other.user.id, {name: 'foreign'});
    const list = await request(app).get('/api-keys').set(s.auth);
    expect(list.body.data.map((k: {name: string}) => k.name)).toEqual(['second', 'ci']);
    expect(JSON.stringify(list.body)).not.toContain('"token"');
    expect(JSON.stringify(list.body)).not.toContain(created.body.data.token);
  });

  it('refuses invalid input with 422 and members with 403, and needs a login', async () => {
    const s = await scene();
    expect((await request(app).post('/api-keys').set(s.auth).send({})).status).toBe(422);
    expect((await request(app).post('/api-keys').set(s.auth).send({name: 'a', expires_at: day(-1)})).status).toBe(422);
    expect((await request(app).post('/api-keys').set(s.auth).send({name: 'a', expires_at: day(0)})).status).toBe(201);
    expect((await request(app).post('/api-keys').set(s.memberAuth).send({name: 'a'})).status).toBe(403);
    expect((await request(app).get('/api-keys').set(s.memberAuth)).status).toBe(403);
    expect((await request(app).get('/api-keys')).status).toBe(401);
  });

  it('revokes, and a revoked key stops working at once', async () => {
    const s = await scene();
    const {key, plain} = await createApiKey(s.workspace.id, s.user.id, {name: 'ci'});
    expect((await request(app).get('/whoami').set('Authorization', `Bearer ${plain}`)).status).toBe(200);
    expect((await request(app).delete(`/api-keys/${key.id}`).set(s.memberAuth)).status).toBe(403);
    expect((await request(app).delete(`/api-keys/${key.id}`).set(s.auth)).status).toBe(204);
    expect((await request(app).get('/whoami').set('Authorization', `Bearer ${plain}`)).status).toBe(401);
    expect((await request(app).delete(`/api-keys/${key.id}`).set(s.auth)).status).toBe(404);
  });

  it('cannot revoke or regenerate the key of another workspace', async () => {
    const s = await scene();
    const other = await scene();
    const {key} = await createApiKey(other.workspace.id, other.user.id, {name: 'foreign'});
    expect((await request(app).delete(`/api-keys/${key.id}`).set(s.auth)).status).toBe(404);
    expect((await request(app).post(`/api-keys/${key.id}/regenerate`).set(s.auth)).status).toBe(404);
  });

  it('regenerates with the same name and expiry, revoking the old key; an expired key comes back without expiry; a revoked one cannot', async () => {
    const s = await scene();
    const {key, plain} = await createApiKey(s.workspace.id, s.user.id, {name: 'ci', expires_at: day(30)});
    const again = await request(app).post(`/api-keys/${key.id}/regenerate`).set(s.auth);
    expect(again.status).toBe(201);
    expect(again.body.data).toMatchObject({name: 'ci', expires_at: key.expiresAt!.toISOString()});
    expect(again.body.data.token).not.toBe(plain);
    expect(await findActiveApiKey(plain)).toBeNull();
    expect((await request(app).post(`/api-keys/${key.id}/regenerate`).set(s.auth)).status).toBe(404);
    expect((await request(app).post(`/api-keys/${again.body.data.id}/regenerate`).set(s.memberAuth)).status).toBe(403);
    const old = await prisma.apiKey.create({data: {workspaceId: s.workspace.id, userId: s.user.id, name: 'old', prefix: 'ak_old00', hash: hashApiKey('ak_old'), expiresAt: new Date(Date.now() - 1000)}});
    expect((await regenerateApiKey(s.workspace.id, s.user.id, old.id)).key.expiresAt).toBeNull();
  });
});

describe('signing a request with a key', () => {
  it('acts as the owner with the workspace of the key, as the session type, and records the last use', async () => {
    const s = await scene();
    const {key, plain} = await createApiKey(s.workspace.id, s.user.id, {name: 'ci'});
    const res = await request(app).get('/whoami').set('Authorization', `Bearer ${plain}`);
    expect(res.body).toEqual({type: 'jwt', userId: s.user.id, workspaceId: s.workspace.id, apiKeyId: key.id});
    await new Promise(resolve => setTimeout(resolve, 100));
    expect((await prisma.apiKey.findUniqueOrThrow({where: {id: key.id}})).lastUsedAt).not.toBeNull();
  });

  it('refuses unknown, expired, and secret-key-shaped tokens; the workspace secret key still works elsewhere', async () => {
    const s = await scene();
    expect((await request(app).get('/whoami').set('Authorization', 'Bearer ak_unknown')).status).toBe(401);
    const expired = await prisma.apiKey.create({data: {workspaceId: s.workspace.id, userId: s.user.id, name: 'old', prefix: 'ak_exp00', hash: hashApiKey('ak_expired'), expiresAt: new Date(Date.now() - 1000)}});
    expect((await request(app).get('/whoami').set('Authorization', 'Bearer ak_expired')).status).toBe(401);
    expect(expired.id).toBeDefined();
    const workspace = await prisma.workspace.findUniqueOrThrow({where: {id: s.workspace.id}});
    const secret = await request(app).get('/whoami').set('Authorization', `Bearer ${workspace.secret}`);
    expect(secret.body).toEqual({type: 'apiKey', workspaceId: s.workspace.id});
  });

  it('stops working when its owner leaves the workspace', async () => {
    const s = await scene();
    const {plain} = await createApiKey(s.workspace.id, s.member.id, {name: 'member'});
    expect((await request(app).get('/whoami').set('Authorization', `Bearer ${plain}`)).status).toBe(200);
    await prisma.membership.deleteMany({where: {userId: s.member.id, workspaceId: s.workspace.id}});
    await MembershipService.invalidateCache(s.workspace.id, s.member.id);
    expect((await request(app).get('/whoami').set('Authorization', `Bearer ${plain}`)).status).toBe(401);
  });

  it('blocks writes of a key in a disabled workspace but still reads', async () => {
    const s = await scene();
    const {plain} = await createApiKey(s.workspace.id, s.user.id, {name: 'ci'});
    await prisma.workspace.update({where: {id: s.workspace.id}, data: {disabled: true}});
    await expect(authenticateUserApiKey(plain, 'GET')).resolves.toMatchObject({workspaceId: s.workspace.id});
    await expect(authenticateUserApiKey(plain, 'POST')).rejects.toMatchObject({code: 403});
  });

  it('is limited to the requests a minute of the workspace, for keys only', async () => {
    const s = await scene();
    const {plain} = await createApiKey(s.workspace.id, s.user.id, {name: 'ci'});
    const viaKey = await request(app).get('/guarded').set('Authorization', `Bearer ${plain}`);
    expect(viaKey.status).toBe(200);
    const viaSession = await request(app).get('/guarded').set(s.auth);
    expect(viaSession.status).toBe(200);
    expect(viaSession.headers['ratelimit-limit']).toBeUndefined();
  });
});
