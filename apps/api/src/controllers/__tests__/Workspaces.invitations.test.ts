import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import express from 'express';
import type {NextFunction, Request, Response} from 'express';
import request from 'supertest';
import {beforeEach, describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {redis} from '../../database/redis.js';
import {jwt} from '../../middleware/auth.js';
import {databaseRequestLogger} from '../../middleware/requestLogger.js';
import {Invitations} from '../Invitations.js';
import {Workspaces} from '../Workspaces.js';

class InviteServer extends Server {
  constructor(trustProxyHops?: number) {
    super();
    if (trustProxyHops !== undefined) this.app.set('trust proxy', trustProxyHops);
    this.app.use(databaseRequestLogger);
    this.app.use(cookieParser());
    this.app.use(express.json());
    this.addControllers([new Workspaces(), new Invitations()]);
    this.app.use((error: {code?: number; message?: string}, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error.code || 500).json({error: error.message});
    });
  }
  get handler() {
    return this.app;
  }
}

const app = new InviteServer().handler;
const proxiedApp = new InviteServer(1).handler;
const session = (userId: string) => `next_token=${jwt.sign(userId)}`;
const prisma = () => getPrismaClient();

// The lookup counters live in Redis and are keyed by client address, which is the same for every test
beforeEach(async () => {
  const keys = await redis.keys('invitation:lookup:ip:*');
  if (keys.length > 0) await redis.del(...keys);
});

describe('POST /workspaces/:id/invitations', () => {
  it('creates an invitation and returns the copyable link', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const res = await request(app)
      .post(`/workspaces/${workspace.id}/invitations`)
      .set('Cookie', session(user.id))
      .send({email: ' New@Person.com ', role: 'ADMIN'});
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({email: 'new@person.com', role: 'ADMIN', status: 'PENDING'});
    expect(res.body.data.inviteUrl).toMatch(/\/auth\/signup#invite=[A-Za-z0-9_-]{24}$/);
    expect(res.body.data).not.toHaveProperty('token');
  });

  it('defaults the role to MEMBER and rejects OWNER', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const ok = await request(app)
      .post(`/workspaces/${workspace.id}/invitations`)
      .set('Cookie', session(user.id))
      .send({email: 'a@x.com'});
    expect(ok.body.data.role).toBe('MEMBER');
    const bad = await request(app)
      .post(`/workspaces/${workspace.id}/invitations`)
      .set('Cookie', session(user.id))
      .send({email: 'b@x.com', role: 'OWNER'});
    expect(bad.status).toBe(400);
  });

  it('refuses MEMBER (403), non-members (404) and anonymous callers (401)', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const member = await factories.createUser();
    await prisma().membership.create({data: {userId: member.id, workspaceId: workspace.id, role: 'MEMBER'}});
    const stranger = await factories.createUser();
    const url = `/workspaces/${workspace.id}/invitations`;
    expect((await request(app).post(url).set('Cookie', session(member.id)).send({email: 'a@x.com'})).status).toBe(403);
    expect((await request(app).post(url).set('Cookie', session(stranger.id)).send({email: 'a@x.com'})).status).toBe(404);
    expect((await request(app).post(url).send({email: 'a@x.com'})).status).toBe(401);
    expect(await prisma().workspaceInvitation.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('reuses the row on a second invitation and answers 409 for an existing member', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const url = `/workspaces/${workspace.id}/invitations`;
    const first = await request(app).post(url).set('Cookie', session(user.id)).send({email: 'dup@x.com'});
    const second = await request(app).post(url).set('Cookie', session(user.id)).send({email: 'DUP@x.com'});
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(second.body.data.inviteUrl).not.toBe(first.body.data.inviteUrl);
    const conflict = await request(app).post(url).set('Cookie', session(user.id)).send({email: user.email});
    expect(conflict.status).toBe(409);
  });
});

describe('GET and DELETE /workspaces/:id/invitations', () => {
  it('lists pending invitations with a cursor and hides other workspaces', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {user: otherUser, workspace: other} = await factories.createUserWithWorkspace();
    for (let i = 0; i < 3; i++) {
      await factories.createWorkspaceInvitation({workspaceId: workspace.id, invitedByUserId: user.id});
    }
    await factories.createWorkspaceInvitation({workspaceId: other.id});

    const p1 = await request(app).get(`/workspaces/${workspace.id}/invitations?limit=2`).set('Cookie', session(user.id));
    expect(p1.status).toBe(200);
    expect(p1.body.data.invitations).toHaveLength(2);
    expect(p1.body.data.hasMore).toBe(true);
    const p2 = await request(app)
      .get(`/workspaces/${workspace.id}/invitations?limit=2&cursor=${p1.body.data.cursor}`)
      .set('Cookie', session(user.id));
    expect(p2.body.data.invitations).toHaveLength(1);

    // an admin of another workspace cannot list this one
    const denied = await request(app).get(`/workspaces/${workspace.id}/invitations`).set('Cookie', session(otherUser.id));
    expect(denied.status).toBe(404);
  });

  it('revokes in the own workspace and refuses another workspace (404, still PENDING)', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {user: otherUser, workspace: other} = await factories.createUserWithWorkspace();
    const mine = await factories.createWorkspaceInvitation({workspaceId: workspace.id});
    const theirs = await factories.createWorkspaceInvitation({workspaceId: other.id});

    // admin of `other` tries to revoke an invitation of `workspace` through their own workspace id
    const cross = await request(app)
      .delete(`/workspaces/${other.id}/invitations/${mine.id}`)
      .set('Cookie', session(otherUser.id));
    expect(cross.status).toBe(404);
    // and through the victim's workspace id
    const direct = await request(app)
      .delete(`/workspaces/${workspace.id}/invitations/${mine.id}`)
      .set('Cookie', session(otherUser.id));
    expect(direct.status).toBe(404);
    expect((await prisma().workspaceInvitation.findUnique({where: {id: mine.id}}))?.status).toBe('PENDING');

    const ok = await request(app)
      .delete(`/workspaces/${workspace.id}/invitations/${mine.id}`)
      .set('Cookie', session(user.id));
    expect(ok.status).toBe(200);
    expect((await prisma().workspaceInvitation.findUnique({where: {id: mine.id}}))?.status).toBe('REVOKED');
    expect((await prisma().workspaceInvitation.findUnique({where: {id: theirs.id}}))?.status).toBe('PENDING');
  });
});

describe('POST /invitations/lookup (public)', () => {
  it('returns only email, workspaceName and role', async () => {
    const {workspace} = await factories.createUserWithWorkspace({}, {name: 'Agency X'});
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id, role: 'ADMIN'});
    const res = await request(app).post('/invitations/lookup').send({token: inv.token});
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({email: inv.email, workspaceName: 'Agency X', role: 'ADMIN'});
  });

  it('answers the same 404 for unknown, revoked, accepted, expired and malformed tokens', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const revoked = await factories.createWorkspaceInvitation({workspaceId: workspace.id, status: 'REVOKED'});
    const accepted = await factories.createWorkspaceInvitation({workspaceId: workspace.id, status: 'ACCEPTED'});
    const expired = await factories.createWorkspaceInvitation({workspaceId: workspace.id, expiresAt: new Date(0)});
    const bodies = [];
    for (const token of ['unknownunknownunknown123', revoked.token, accepted.token, expired.token, 'a']) {
      const res = await request(app).post('/invitations/lookup').send({token});
      expect(res.status).toBe(404);
      bodies.push(JSON.stringify(res.body));
    }
    expect(new Set(bodies).size).toBe(1);
    expect((await prisma().workspaceInvitation.findUnique({where: {id: expired.id}}))?.status).toBe('EXPIRED');
  });

  it('is rate limited per client address', async () => {
    let last = 0;
    for (let i = 0; i < 40; i++) {
      const res = await request(app).post('/invitations/lookup').send({token: 'unknownunknownunknown123'});
      last = res.status;
      if (last === 429) break;
    }
    expect(last).toBe(429);
  });

  it('no longer serves the token in the URL path', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id});
    const res = await request(app).get(`/invitations/${inv.token}`);
    expect(res.status).toBe(404);
    expect(res.body.data).toBeUndefined();
  });

  it('keeps the token out of api_requests and stores the fixed route path', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id});
    const res = await request(app).post('/invitations/lookup').send({token: inv.token});
    expect(res.status).toBe(200);
    for (let i = 0; i < 50; i++) {
      if ((await prisma().apiRequest.count({where: {path: '/invitations/lookup'}})) > 0) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const rows = await prisma().apiRequest.findMany();
    expect(rows.some(row => row.path === '/invitations/lookup')).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(inv.token);
  });
});

describe('invitation lookup rate limit behind a proxy', () => {
  const lookup = (server: typeof app, forwardedFor: string) =>
    request(server).post('/invitations/lookup').set('X-Forwarded-For', forwardedFor).send({token: 'unknownunknownunknown123'});

  it('ignores X-Forwarded-For when no proxy is trusted, so a client cannot spoof its way past the limit', async () => {
    let last = 0;
    for (let i = 0; i < 40; i++) {
      last = (await lookup(app, `198.51.100.${i}`)).status;
      if (last === 429) break;
    }
    expect(last).toBe(429);
  });

  it('counts each real client separately behind one trusted proxy and ignores spoofed prefixes', async () => {
    let last = 0;
    for (let i = 0; i < 40; i++) {
      last = (await lookup(proxiedApp, '203.0.113.7')).status;
      if (last === 429) break;
    }
    expect(last).toBe(429);
    // another visitor behind the same proxy is not blocked
    expect((await lookup(proxiedApp, '203.0.113.8')).status).toBe(404);
    // a forged leading entry does not change who the proxy saw
    expect((await lookup(proxiedApp, '9.9.9.9, 203.0.113.7')).status).toBe(429);
    expect((await lookup(proxiedApp, `${Math.random()}, 203.0.113.9`)).status).toBe(404);
  });
});

describe('POST /workspaces/:id/invitations in a disabled workspace', () => {
  it('answers 403 and stores nothing', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace({}, {disabled: true});
    const res = await request(app)
      .post(`/workspaces/${workspace.id}/invitations`)
      .set('Cookie', session(user.id))
      .send({email: 'a@x.com'});
    expect(res.status).toBe(403);
    expect(await prisma().workspaceInvitation.count({where: {workspaceId: workspace.id}})).toBe(0);
  });
});

describe('POST /invitations/accept', () => {
  it('adds the logged-in user with the invitation role', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const user = await factories.createUser();
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: user.email, role: 'ADMIN'});
    const res = await request(app).post('/invitations/accept').set('Cookie', session(user.id)).send({token: inv.token});
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({workspaceId: workspace.id, role: 'ADMIN'});
  });

  it('answers 403 for another e-mail, 404 for a bad token and 401 when anonymous', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const user = await factories.createUser();
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: 'someone@else.com'});
    expect((await request(app).post('/invitations/accept').set('Cookie', session(user.id)).send({token: inv.token})).status).toBe(403);
    expect((await request(app).post('/invitations/accept').set('Cookie', session(user.id)).send({token: 'nope'})).status).toBe(404);
    expect((await request(app).post('/invitations/accept').send({token: inv.token})).status).toBe(401);
  });
});
