/** The results API of the social networks: membership, validation, the report, a channel's insights, exports and a post's metrics. */
import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {HttpException} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {resolveAccountKey, upsertPublication, writePublicationSnapshot} from '../../services/analytics/AnalyticsStorage.js';
import {runExport} from '../../services/analytics/InsightsExport.js';
import {installationTimeZone} from '../../services/analytics/InsightsRange.js';
import {SocialInsights} from '../SocialInsights.js';
import {SocialInsightsApi} from '../SocialInsightsApi.js';

const prisma = getPrismaClient();

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new SocialInsights(), new SocialInsightsApi()]);
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error instanceof HttpException ? error.code : 500).json({success: false, message: (error as Error).message});
    });
  }
}
const app = new TestServer().app;
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;

async function scene() {
  const {user, workspace} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: 'u1', username: 'acme', displayName: 'Acme', createdAt: new Date('2020-01-01')}});
  const key = await resolveAccountKey(account);
  const publication = await upsertPublication({account, accountKey: key, discovered: {remoteId: 'm1', publishedAt: new Date(Date.now() - 2 * 86_400_000), contentType: 'image', excerpt: 'hello'}, origin: 'external'});
  await writePublicationSnapshot(publication.id, new Date().toISOString().slice(0, 10), {metrics: {reactions: {value: 5, unit: 'count', timeBasis: 'lifetime', precision: 'exact', availability: 'available', providerMetric: 'likes'}}});
  return {user, workspace, account, publication};
}
const get = (path: string, userId: string) => request(app).get(path).set('Cookie', cookie(userId));

describe('social insights API', () => {
  it('requires a member of the workspace', async () => {
    const s = await scene();
    const outsider = await factories.createUserWithWorkspace();
    expect((await request(app).get(`/workspaces/${s.workspace.id}/insights`)).status).toBe(401);
    expect((await get(`/workspaces/${s.workspace.id}/insights`, outsider.user.id)).status).toBe(404);
  });

  it('answers the workspace report and validates the query', async () => {
    const s = await scene();
    const ok = await get(`/workspaces/${s.workspace.id}/insights?range=7d&tz=UTC`, s.user.id);
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.body.data.summary[0]).toMatchObject({key: 'posts', figure: {current: 1}});
    expect(ok.body.data.channels[0]).toMatchObject({id: s.account.id, supported: true});
    for (const query of ['range=bogus', 'range=custom', 'range=custom&start=2026-01-01', 'labels=nope', 'channels=nope']) {
      expect((await get(`/workspaces/${s.workspace.id}/insights?${query}`, s.user.id)).status).toBe(422);
    }
    expect((await get(`/workspaces/${s.workspace.id}/insights?range=custom&start=2026-01-01&end=2026-01-31`, s.user.id)).status).toBe(200);
    expect((await get(`/workspaces/${s.workspace.id}/insights?channels=${s.account.id}`, s.user.id)).body.data.performance).toHaveLength(1);
  });

  it('answers activity and streak', async () => {
    const s = await scene();
    const sentZone = await get(`/workspaces/${s.workspace.id}/insights?range=7d&tz=Pacific/Kiritimati`, s.user.id);
    expect(sentZone.body.data.range.timeZone).toBe(installationTimeZone());
    const activity = await get(`/workspaces/${s.workspace.id}/insights/activity?tz=UTC`, s.user.id);
    expect(activity.body.data).toMatchObject({total: 1});
    expect(activity.body.data.days).toHaveLength(365);
    expect((await get(`/workspaces/${s.workspace.id}/insights/streak?tz=UTC`, s.user.id)).body.data).toMatchObject({weeks: expect.any(Number)});
  });

  it('answers a channel\'s insights, its best posts and its series, and 404s an unknown channel', async () => {
    const s = await scene();
    const base = `/workspaces/${s.workspace.id}/social-channels/${s.account.id}/insights`;
    const insights = await get(`${base}?range=30d&tz=UTC`, s.user.id);
    expect(insights.status).toBe(200);
    expect(insights.body.data).toMatchObject({supported: true, channel: {id: s.account.id}});
    expect(insights.body.data.available).toContain('reactions');
    const posts = await get(`${base}/publications?sort=reactions`, s.user.id);
    expect(posts.body.data.posts[0]).toMatchObject({excerpt: 'hello', reactions: 5});
    expect((await get(`${base}/publications?sort=nope`, s.user.id)).status).toBe(422);
    expect((await get(`${base}/series?range=7d&tz=UTC`, s.user.id)).body.data).toMatchObject({resolution: 'daily', totals: {posts: 1}});
    expect((await get(`/workspaces/${s.workspace.id}/social-channels/${s.workspace.id}/insights`, s.user.id)).status).toBe(404);
  });

  it('streams a small export as CSV or Markdown and refuses another format', async () => {
    const s = await scene();
    const csv = await get(`/workspaces/${s.workspace.id}/insights/export/csv?tz=UTC`, s.user.id);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toMatch(/^attachment; filename="plunk-insights-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(csv.text.startsWith('﻿')).toBe(true);
    const md = await get(`/workspaces/${s.workspace.id}/social-channels/${s.account.id}/insights/export/md?tz=UTC`, s.user.id);
    expect(md.headers['content-type']).toContain('text/markdown');
    expect(md.text).toContain('## Posts');
    expect((await get(`/workspaces/${s.workspace.id}/insights/export/pdf`, s.user.id)).status).toBe(404);
    const other = await scene();
    expect((await get(`/workspaces/${s.workspace.id}/social-channels/${other.account.id}/insights/export/csv`, s.user.id)).status).toBe(404);
  });

  it('serves a stored export to its own workspace only', async () => {
    const s = await scene();
    const {queueExport} = await import('../../services/analytics/InsightsExport.js');
    const queued = await queueExport({workspaceId: s.workspace.id, format: 'csv', options: {timeZone: 'UTC'}});
    expect((await get(`/workspaces/${s.workspace.id}/insights/exports/${queued.id}`, s.user.id)).body.data.status).toBe('queued');
    await runExport(queued.id);
    const status = (await get(`/workspaces/${s.workspace.id}/insights/exports/${queued.id}`, s.user.id)).body.data;
    expect(status.status).toBe('ready');
    if (status.url.startsWith('/workspaces/')) {
      const download = await get(status.url, s.user.id);
      expect(download.status).toBe(200);
      expect(download.text).toContain('Posts');
    }
    const other = await scene();
    expect((await get(`/workspaces/${other.workspace.id}/insights/exports/${queued.id}`, other.user.id)).status).toBe(404);
  });

  it('answers a post\'s metrics by publication and by Plunk post', async () => {
    const s = await scene();
    const read = await get(`/workspaces/${s.workspace.id}/insights/publications/${s.publication.id}`, s.user.id);
    expect(read.body.data).toMatchObject({status: 'available', metrics: expect.arrayContaining([expect.objectContaining({key: 'reactions', value: 5})])});
    const post = await prisma.post.create({data: {workspaceId: s.workspace.id, socialAccountId: s.account.id, platform: 'INSTAGRAM', publishStatus: 'published'}});
    expect((await get(`/workspaces/${s.workspace.id}/posts/${post.id}/metrics`, s.user.id)).body.data).toMatchObject({status: 'pending'});
    expect((await get(`/workspaces/${s.workspace.id}/insights/publications/${post.id}`, s.user.id)).status).toBe(404);
  });
});

describe('social insights API by key (API and MCP)', () => {
  const byKey = (path: string, secret: string) => request(app).get(path).set('Authorization', `Bearer ${secret}`);

  it('reads the workspace of the secret key: report, channel, best posts and a post\'s metrics', async () => {
    const s = await scene();
    const secret = (await prisma.workspace.findUnique({where: {id: s.workspace.id}}))!.secret;
    const report = await byKey('/analytics/social?range=7d', secret);
    expect(report.status).toBe(200);
    expect(report.body.data.summary[0]).toMatchObject({key: 'posts', figure: {current: 1}});
    expect((await byKey(`/analytics/social/channels/${s.account.id}`, secret)).body.data).toMatchObject({supported: true});
    expect((await byKey(`/analytics/social/channels/${s.account.id}/publications?sort=reactions&limit=1`, secret)).body.data.posts).toHaveLength(1);
    expect((await byKey(`/analytics/social/publications/${s.publication.id}`, secret)).body.data.status).toBe('available');
    expect((await byKey('/analytics/social/channels/nope', secret)).status).toBe(404);
    expect((await byKey('/analytics/social?range=bogus', secret)).status).toBe(422);
  });

  it('never reads another workspace and refuses a missing or public key', async () => {
    const s = await scene();
    const other = await scene();
    const secret = (await prisma.workspace.findUnique({where: {id: other.workspace.id}}))!.secret;
    expect((await byKey(`/analytics/social/channels/${s.account.id}`, secret)).status).toBe(404);
    expect((await byKey(`/analytics/social/publications/${s.publication.id}`, secret)).status).toBe(404);
    expect((await request(app).get('/analytics/social')).status).toBe(401);
    const publicKey = (await prisma.workspace.findUnique({where: {id: s.workspace.id}}))!.public;
    expect((await byKey('/analytics/social', publicKey)).status).toBe(401);
  });
});
