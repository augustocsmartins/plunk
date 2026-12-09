/** The REST API of a user API key (TryPost `PostApiTest`, `LabelApiTest`, `SignatureApiTest`, `SocialAccountApiTest`, `PostApprovalApiTest`, `PlatformApiTest`, `WorkspaceApiTest`, `ApiRouteSweepTest`). */
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {createApiKey} from '../../services/ApiKeyService.js';
import {approvalScene, member} from '../../services/posts/__tests__/approvalSupport';
import {freeze, prisma, resetStorage, schedulePost, unfreeze, upload} from '../../services/posts/__tests__/support';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const {Server} = await import('@overnightjs/core');
const {default: cookieParser} = await import('cookie-parser');
const {json} = await import('express');
const {HttpException, ValidationError} = await import('../../exceptions/index.js');
const {Posts} = await import('../Posts.js');
const {PostsPublishPage} = await import('../PostsPublishPage.js');
const {WorkspaceLabels} = await import('../WorkspaceLabels.js');
const {WorkspaceSignatures} = await import('../WorkspaceSignatures.js');
const {Ideas} = await import('../Ideas.js');
const {PostTemplates} = await import('../PostTemplates.js');
const {PostApprovals} = await import('../PostApprovals.js');
const {PostNotes} = await import('../PostNotes.js');
const {SocialChannels} = await import('../SocialChannels.js');
const {SocialApi} = await import('../SocialApi.js');
const {ApiKeys} = await import('../ApiKeys.js');
const {SocialWebhooks} = await import('../SocialWebhooks.js');
const {InAppNotifications} = await import('../InAppNotifications.js');
const {ComposerData} = await import('../ComposerData.js');
const {PostsSchedule} = await import('../PostsSchedule.js');
const controllers = [new Posts(), new PostsPublishPage(), new WorkspaceLabels(), new WorkspaceSignatures(), new Ideas(), new PostTemplates(), new PostApprovals(), new PostNotes(), new SocialChannels(), new SocialApi(), new ApiKeys(), new SocialWebhooks(), new InAppNotifications(), new ComposerData(), new PostsSchedule()];
class PublicServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers(controllers as never);
    this.app.use((error: unknown, _req: unknown, res: {status: (code: number) => {json: (body: unknown) => void}}, _next: unknown) => {
      res.status(error instanceof HttpException ? error.code : 500).json({success: false, message: (error as Error).message, errors: error instanceof ValidationError ? error.errors : undefined});
    });
  }
}
const app = new PublicServer().app;
const bearer = (plain: string) => ({Authorization: `Bearer ${plain}`});

beforeEach(() => {
  resetStorage();
  freeze();
});
afterEach(unfreeze);

async function keys() {
  const base = await approvalScene();
  const owner = await createApiKey(base.workspace.id, base.owner.id, {name: 'owner'});
  return {...base, ownerKey: bearer(owner.plain)};
}

describe('posts through a key', () => {
  it('creates a post from the API with the API as its origin, and the MCP client marks its own', async () => {
    const {workspace, ig, ownerKey} = await keys();
    const media = (await upload(workspace.id)).item;
    const body = {status: 'draft', content: 'Hello', media: [media], destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}]};
    const created = await request(app).post(`/workspaces/${workspace.id}/posts`).set(ownerKey).send(body);
    expect(created.status).toBe(201);
    expect(created.body.data[0]).toMatchObject({content: 'Hello', status: 'draft', createdVia: 'api'});
    const viaMcp = await request(app).post(`/workspaces/${workspace.id}/posts`).set({...ownerKey, 'User-Agent': 'plunk-mcp'}).send({...body, media: [(await upload(workspace.id)).item]});
    expect(viaMcp.body.data[0].createdVia).toBe('mcp');
  });

  it('reads, edits, lists and deletes', async () => {
    const {workspace, owner, ig, ownerKey} = await keys();
    const post = await schedulePost(workspace.id, owner.id, ig.id, {status: 'draft'});
    const base = `/workspaces/${workspace.id}/posts/${post.id}`;
    expect((await request(app).get(base).set(ownerKey)).body.data.id).toBe(post.id);
    const edited = await request(app).put(base).set(ownerKey).send({content: 'Changed'});
    expect(edited.body.data.post.content).toBe('Changed');
    const list = await request(app).get(`/workspaces/${workspace.id}/publish/list?tab=drafts`).set(ownerKey);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).toContain(post.id);
    expect((await request(app).delete(base).set(ownerKey)).status).toBe(204);
    expect((await request(app).get(base).set(ownerKey)).status).toBe(404);
  });

  it('keeps the role of the key owner: a member who needs approval cannot approve, an admin can', async () => {
    const {workspace, owner, ig} = await keys();
    const requester = await member(workspace.id, true);
    const requesterKey = bearer((await createApiKey(workspace.id, requester.id, {name: 'member'})).plain);
    const ownerKey = bearer((await createApiKey(workspace.id, owner.id, {name: 'owner2'})).plain);
    const media = (await upload(workspace.id)).item;
    const asked = await request(app).post(`/workspaces/${workspace.id}/posts`).set(requesterKey).send({status: 'scheduled', content: 'x', media: [media], scheduled_at: new Date(Date.now() + 40 * 3_600_000).toISOString(), destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}]});
    expect(asked.body.data[0].status).toBe('pending_approval');
    const postId = asked.body.data[0].id as string;
    expect((await request(app).post(`/workspaces/${workspace.id}/posts/${postId}/approve`).set(requesterKey).send({})).status).toBeGreaterThanOrEqual(403);
    const approved = await request(app).post(`/workspaces/${workspace.id}/posts/${postId}/approve`).set(ownerKey).send({});
    expect(approved.status).toBe(200);
    expect(approved.body.data.post.status).toBe('scheduled');
  });
});

describe('labels, signatures, channels and the workspace through a key', () => {
  it('manages labels and signatures', async () => {
    const {workspace, ownerKey} = await keys();
    const labels = `/workspaces/${workspace.id}/labels`;
    const created = await request(app).post(labels).set(ownerKey).send({name: 'Promo', color: '#ff0000'});
    expect(created.status).toBe(201);
    expect((await request(app).put(`${labels}/${created.body.data.id}`).set(ownerKey).send({name: 'Sale', color: '#00ff00'})).body.data.name).toBe('Sale');
    expect((await request(app).get(labels).set(ownerKey)).body.data.data.map((row: {name: string}) => row.name)).toEqual(['Sale']);
    expect((await request(app).delete(`${labels}/${created.body.data.id}`).set(ownerKey)).status).toBe(204);
    const signatures = `/workspaces/${workspace.id}/signatures`;
    const signature = await request(app).post(signatures).set(ownerKey).send({name: 'Sign', content: '#hello'});
    expect(signature.status).toBe(201);
    expect((await request(app).delete(`${signatures}/${signature.body.data.id}`).set(ownerKey)).status).toBe(204);
  });

  it('lists channels, and the workspace and content types answer without a workspace id', async () => {
    const {workspace, ig, ownerKey} = await keys();
    const channels = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set(ownerKey);
    expect(channels.body.data.map((row: {id: string}) => row.id)).toContain(ig.id);
    const mine = await request(app).get('/social/workspace').set(ownerKey);
    expect(mine.body.data).toMatchObject({id: workspace.id, name: workspace.name, role: 'OWNER'});
    const types = await request(app).get('/social/content-types').set(ownerKey);
    expect(types.body.data.find((row: {platform: string}) => row.platform === 'INSTAGRAM')).toMatchObject({enabled: true, content_types: expect.arrayContaining(['instagram_feed', 'instagram_reel'])});
  });
});

describe('what a key may not do', () => {
  it('refuses another workspace, the members, the connection of channels, and an unknown, revoked or session-less call', async () => {
    const {workspace, ownerKey} = await keys();
    const other = await factories.createUserWithWorkspace();
    expect((await request(app).get(`/workspaces/${other.workspace.id}/labels`).set(ownerKey)).status).toBe(403);
    expect((await request(app).put(`/workspaces/${workspace.id}/members/${workspace.id}/requires-approval`).set(ownerKey).send({requires_approval: true})).status).toBe(403);
    expect((await request(app).post(`/workspaces/${workspace.id}/social-channels/instagram/connect`).set(ownerKey).send({})).status).toBe(403);
    expect((await request(app).get(`/workspaces/${workspace.id}/labels`).set(bearer('ak_nope'))).status).toBe(401);
    expect((await request(app).get(`/workspaces/${workspace.id}/labels`)).status).toBe(401);
    const user = await factories.createUser();
    expect((await request(app).get('/social/workspace').set(bearer((await createApiKey(workspace.id, user.id, {name: 'stranger'})).plain))).status).toBe(401);
  });

  it('is limited to 60 requests a minute for the workspace, with the limit in the headers', async () => {
    const {ownerKey} = await keys();
    const first = await request(app).get('/social/workspace').set(ownerKey);
    expect(first.status).toBe(200);
    if (first.headers['ratelimit-limit'] === undefined) return; // the limiter is off in this environment (RATE_LIMIT_ENABLED)
    expect(first.headers['ratelimit-limit']).toBe('60');
    let status = 200;
    for (let i = 0; i < 70 && status === 200; i++) status = (await request(app).get('/social/workspace').set(ownerKey)).status;
    expect(status).toBe(429);
  });
});

describe('route sweep', () => {
  it('every workspace route and every API route refuses a request with no credentials', async () => {
    const routes: Array<{method: string; path: string}> = [];
    type Layer = {route?: {path: string; methods: Record<string, boolean>}; handle?: {stack?: Layer[]}; regexp?: RegExp};
    const mount = (layer: Layer): string => (layer.regexp?.source ?? '').replace('^\\/', '/').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/');
    const walk = (stack: Layer[], prefix = '') => {
      for (const layer of stack) {
        if (layer.route) for (const method of Object.keys(layer.route.methods)) routes.push({method, path: prefix + layer.route.path});
        else if (layer.handle?.stack) walk(layer.handle.stack, prefix + (mount(layer) === '/' ? '' : mount(layer)));
      }
    };
    const legacy = (app as unknown as {_router?: {stack: Layer[]}})._router;
    walk(legacy?.stack ?? []);
    const swept = routes.filter(route => /^\/(workspaces|social|api-keys|users\/@me\/notifications)/.test(route.path));
    expect(swept.length).toBeGreaterThan(40);
    const failures: string[] = [];
    for (const route of swept) {
      const path = route.path.replace(/:[A-Za-z]+/g, '00000000-0000-0000-0000-000000000000');
      const res = await (request(app) as never as Record<string, (p: string) => request.Test>)[route.method]!(path);
      if (res.status !== 401) failures.push(`${route.method.toUpperCase()} ${route.path} -> ${res.status}`);
    }
    expect(failures).toEqual([]);
  });
});
