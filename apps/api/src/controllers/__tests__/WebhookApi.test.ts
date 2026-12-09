/** The webhook REST API (TryPost `WebhookApiTest`, `WebhookTest`): admins only, secret shown on create/show/rotate, paging by cursor, key or session. */
import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {HttpException} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {createApiKey} from '../../services/ApiKeyService.js';
import {dispatchEvent} from '../../services/webhooks/WebhookService.js';
import {hook, prisma, scene, unwire, wireNet, type Net} from '../../services/webhooks/__tests__/support';
import {ApiKeys} from '../ApiKeys.js';
import {SocialWebhooks} from '../SocialWebhooks.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new SocialWebhooks(), new ApiKeys()]);
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error instanceof HttpException ? error.code : 500).json({success: false, message: (error as Error).message, errors: (error as {errors?: unknown}).errors});
    });
  }
}
const app = new TestServer().app;

let net: Net;
beforeEach(() => void (net = wireNet()));
afterEach(unwire);

const as = (userId: string, workspaceId: string) => ({Cookie: `next_token=${jwt.sign(userId)}`, 'X-Workspace-Id': workspaceId});
const valid = {endpoint: 'https://hooks.example.com/in', events: ['post.published']};

describe('webhooks API', () => {
  it('lists without the signing secret, only of the workspace, newest first, by cursor', async () => {
    const s = await scene();
    const other = await scene();
    for (let i = 0; i < 3; i++) await hook(s.workspace.id, {endpoint: `https://hooks.example.com/${i}`});
    await hook(other.workspace.id);
    const page = await request(app).get('/social/webhooks?limit=2').set(as(s.user.id, s.workspace.id));
    expect(page.status).toBe(200);
    expect(page.body.data).toHaveLength(2);
    expect(page.body.data[0]).not.toHaveProperty('signing_secret');
    expect(page.body.data[0].endpoint).toBe('https://hooks.example.com/2');
    const next = await request(app).get(`/social/webhooks?limit=2&cursor=${page.body.nextCursor}`).set(as(s.user.id, s.workspace.id));
    expect(next.body.data).toHaveLength(1);
    expect(next.body.nextCursor).toBeNull();
  });

  it('creates with the secret, without pinging, and validates', async () => {
    const s = await scene();
    const created = await request(app).post('/social/webhooks').set(as(s.user.id, s.workspace.id)).send(valid);
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({endpoint: valid.endpoint, status: 'enabled', events: ['post.published']});
    expect(created.body.data.signing_secret).toMatch(/^whsec_/);
    expect(net.sent).toHaveLength(0);
    for (const body of [{}, {endpoint: 'x', events: ['post.published']}, {endpoint: valid.endpoint, events: ['*']}, {endpoint: valid.endpoint, events: ['post.bogus']}, {endpoint: valid.endpoint, events: []}]) {
      expect((await request(app).post('/social/webhooks').set(as(s.user.id, s.workspace.id)).send(body)).status).toBe(422);
    }
    const blocked = await request(app).post('/social/webhooks').set(as(s.user.id, s.workspace.id)).send({endpoint: 'http://10.0.0.1/x', events: ['post.created']});
    expect(blocked.status).toBe(422);
    expect(blocked.body.errors[0].field).toBe('endpoint');
  });

  it('shows with the secret, updates, refuses paused as a status, and re-enabling resets the failures', async () => {
    const s = await scene();
    const row = await hook(s.workspace.id, {status: 'paused', consecutiveFailures: 5});
    const auth = as(s.user.id, s.workspace.id);
    expect((await request(app).get(`/social/webhooks/${row.id}`).set(auth)).body.data.signing_secret).toBe('whsec_test');
    expect((await request(app).put(`/social/webhooks/${row.id}`).set(auth).send({status: 'paused'})).status).toBe(422);
    const updated = await request(app).put(`/social/webhooks/${row.id}`).set(auth).send({status: 'enabled', events: ['post.failed']});
    expect(updated.body.data).toMatchObject({status: 'enabled', consecutive_failures: 0, events: ['post.failed']});
    expect(updated.body.data).not.toHaveProperty('signing_secret');
  });

  it('sends a test, answers 422 when it fails, rotates the secret', async () => {
    const s = await scene();
    const row = await hook(s.workspace.id);
    const auth = as(s.user.id, s.workspace.id);
    expect((await request(app).post(`/social/webhooks/${row.id}/send-test`).set(auth)).body.data).toEqual({tested: true});
    net.reply = {status: 500, body: ''};
    const failed = await request(app).post(`/social/webhooks/${row.id}/send-test`).set(auth);
    expect(failed.status).toBe(422);
    expect(failed.body.errors[0].field).toBe('endpoint');
    const rotated = await request(app).post(`/social/webhooks/${row.id}/rotate-secret`).set(auth);
    expect(rotated.body.data.signing_secret).toMatch(/^whsec_/);
    expect(rotated.body.data.signing_secret).not.toBe('whsec_test');
  });

  it('lists logs by cursor and replays one', async () => {
    const s = await scene();
    const row = await hook(s.workspace.id);
    const auth = as(s.user.id, s.workspace.id);
    for (let i = 0; i < 3; i++) await dispatchEvent(s.workspace.id, 'post.published', {i});
    const logs = await request(app).get(`/social/webhooks/${row.id}/logs?limit=2`).set(auth);
    expect(logs.body.data).toHaveLength(2);
    expect(logs.body.nextCursor).not.toBeNull();
    const replay = await request(app).post(`/social/webhooks/${row.id}/logs/${logs.body.data[0].id}/replay`).set(auth);
    expect(replay.body.data).toEqual({replayed: true});
    expect(net.queued.at(-1)).toMatchObject({data: {force: true}});
    const another = await hook(s.workspace.id);
    expect((await request(app).post(`/social/webhooks/${another.id}/logs/${logs.body.data[0].id}/replay`).set(auth)).status).toBe(404);
  });

  it('deletes, and treats the webhooks of another workspace as not found', async () => {
    const s = await scene();
    const other = await scene();
    const mine = await hook(s.workspace.id);
    const theirs = await hook(other.workspace.id);
    const auth = as(s.user.id, s.workspace.id);
    expect((await request(app).delete(`/social/webhooks/${mine.id}`).set(auth)).status).toBe(204);
    expect(await prisma.outboundWebhook.count({where: {id: mine.id}})).toBe(0);
    for (const call of [request(app).get(`/social/webhooks/${theirs.id}`), request(app).put(`/social/webhooks/${theirs.id}`), request(app).delete(`/social/webhooks/${theirs.id}`), request(app).get(`/social/webhooks/${theirs.id}/logs`), request(app).post(`/social/webhooks/${theirs.id}/rotate-secret`)]) {
      expect((await call.set(auth)).status).toBe(404);
    }
  });

  it('is for admins: a member, a stranger and a guest are refused', async () => {
    const s = await scene();
    const member = await factories.createUser();
    await prisma.membership.create({data: {userId: member.id, workspaceId: s.workspace.id, role: 'MEMBER'}});
    const stranger = await scene();
    expect((await request(app).get('/social/webhooks').set(as(member.id, s.workspace.id))).status).toBe(403);
    expect((await request(app).post('/social/webhooks').set(as(member.id, s.workspace.id)).send(valid)).status).toBe(403);
    expect((await request(app).get('/social/webhooks').set(as(stranger.user.id, s.workspace.id))).status).toBe(403);
    expect((await request(app).get('/social/webhooks')).status).toBe(401);
  });

  it('works with a user API key, with the role of its owner', async () => {
    const s = await scene();
    const member = await factories.createUser();
    await prisma.membership.create({data: {userId: member.id, workspaceId: s.workspace.id, role: 'MEMBER'}});
    const admin = await createApiKey(s.workspace.id, s.user.id, {name: 'ci'});
    const weak = await createApiKey(s.workspace.id, member.id, {name: 'member'});
    expect((await request(app).post('/social/webhooks').set('Authorization', `Bearer ${admin.plain}`).send(valid)).status).toBe(201);
    expect((await request(app).post('/social/webhooks').set('Authorization', `Bearer ${weak.plain}`).send(valid)).status).toBe(403);
  });
});
