import {Server} from '@overnightjs/core';
import {json, type NextFunction, type Request, type Response} from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {HttpException} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {AutomationStats} from '../AutomationStats.js';
import {PublicReports} from '../PublicReports.js';

const prisma = getPrismaClient();

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new AutomationStats(), new PublicReports()]);
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error instanceof HttpException ? error.code : 500).json({success: false, message: (error as Error).message});
    });
  }
}
const app = new TestServer().app;
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;

async function scene() {
  const {user, workspace} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '1784', username: 'acme'}});
  const workflow = await prisma.workflow.create({data: {workspaceId: workspace.id, name: 'Drop', triggerType: 'INSTAGRAM', triggerConfig: {socialAccountId: account.id, match: {mode: 'ANY_TEXT'}}}});
  await prisma.dmLog.create({data: {workspaceId: workspace.id, workflowId: workflow.id, socialAccountId: account.id, commenterId: 'u1', commentText: 'LINK', commentId: 'c1', status: 'SENT', matchedKeyword: 'LINK'}});
  return {user, workspace, account, workflow};
}
const base = (workspaceId: string) => `/workspaces/${workspaceId}/instagram`;

describe('automation stats API', () => {
  it('requires a member of the workspace', async () => {
    const s = await scene();
    const outsider = await factories.createUserWithWorkspace();
    expect((await request(app).get(`${base(s.workspace.id)}/stats`)).status).toBe(401);
    expect((await request(app).get(`${base(s.workspace.id)}/stats`).set('Cookie', cookie(outsider.user.id))).status).toBe(404);
    expect((await request(app).get(`${base(s.workspace.id)}/dm-logs`).set('Cookie', cookie(outsider.user.id))).status).toBe(404);
  });

  it('returns the dashboard numbers, never cached by the browser', async () => {
    const s = await scene();
    const res = await request(app).get(`${base(s.workspace.id)}/stats`).query({tz: 'America/Sao_Paulo'}).set('Cookie', cookie(s.user.id));
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toMatchObject({timeZone: 'America/Sao_Paulo', totalAutomations: 1, totalDMs: 1, topKeywords: [{keyword: 'LINK', count: 1}]});
    expect(res.body.data.dailyDMs).toHaveLength(7);
  });

  it('lists logs by cursor with the page size capped at 50 and a status filter', async () => {
    const s = await scene();
    for (let i = 2; i <= 4; i++) await prisma.dmLog.create({data: {workspaceId: s.workspace.id, workflowId: s.workflow.id, socialAccountId: s.account.id, commenterId: `u${i}`, commentText: 'x', commentId: `c${i}`, status: 'FAILED'}});
    const first = await request(app).get(`${base(s.workspace.id)}/dm-logs`).query({limit: 2}).set('Cookie', cookie(s.user.id));
    expect(first.body.data.logs).toHaveLength(2);
    expect(first.body.data).not.toHaveProperty('total');
    const next = await request(app).get(`${base(s.workspace.id)}/dm-logs`).query({limit: 2, cursor: first.body.data.nextCursor}).set('Cookie', cookie(s.user.id));
    expect(next.body.data.logs).toHaveLength(2);
    expect(next.body.data.nextCursor).toBeNull();
    const failed = await request(app).get(`${base(s.workspace.id)}/dm-logs`).query({status: 'FAILED', limit: 999}).set('Cookie', cookie(s.user.id));
    expect(failed.body.data.logs).toHaveLength(3);
    expect(failed.body.data.logs[0]).toMatchObject({workflow: {name: 'Drop'}, socialAccount: {username: 'acme'}});
  });

  it('reports one automation and manages its share link', async () => {
    const s = await scene();
    const stats = await request(app).get(`${base(s.workspace.id)}/workflows/${s.workflow.id}/stats`).set('Cookie', cookie(s.user.id));
    expect(stats.status).toBe(200);
    expect(stats.body.data).toMatchObject({metrics: {sent: 1}, share: {reportShareSlug: null, reportShareEnabled: true, reportUrl: null}});

    const on = await request(app).put(`${base(s.workspace.id)}/workflows/${s.workflow.id}/report-share`).send({enabled: true}).set('Cookie', cookie(s.user.id));
    expect(on.status).toBe(200);
    expect(on.body.data.reportUrl).toMatch(/\/reports\/[A-Za-z0-9_-]{12}$/);
    expect((await request(app).get(`${base(s.workspace.id)}/workflows/missing/stats`).set('Cookie', cookie(s.user.id))).status).toBe(404);
  });
});

describe('public report', () => {
  it('serves the report without login, marked noindex, and 404s when it is off', async () => {
    const s = await scene();
    const slug = (await prisma.workflow.update({where: {id: s.workflow.id}, data: {reportShareSlug: 'abc_DEF-123x'}})).reportShareSlug!;
    const res = await request(app).get(`/public/reports/${slug}`);
    expect(res.status).toBe(200);
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.body.data).toMatchObject({shareSlug: slug, branded: false, campaign: {name: 'Drop', instagramUsername: 'acme'}, metrics: {sent: 1}});
    expect(JSON.stringify(res.body)).not.toContain('u1');
    await prisma.workflow.update({where: {id: s.workflow.id}, data: {reportShareEnabled: false}});
    expect((await request(app).get(`/public/reports/${slug}`)).status).toBe(404);
    expect((await request(app).get('/public/reports/nope')).status).toBe(404);
  });
});
