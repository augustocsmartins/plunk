import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {applyEnv, buildApp, flushRedis, queued, resetHarness, restoreEnv, sessionFor} from './mediaSourcesHarness';

vi.mock('../../database/prisma.js', async () => ({prisma: (await import('../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../services/S3Service.js', async () => (await import('./mediaSourcesHarness')).s3Module());
vi.mock('../../services/media/MediaImportQueue.js', async importOriginal => (await import('./mediaSourcesHarness')).queueModule(importOriginal as never));

const {MediaImport} = await import('../MediaImport.js');
const {completeImport, failImport, pendingImport} = await import('../../services/media/MediaImports.js');
const {getPrismaClient} = await import('../../../../../test/helpers');
const app = await buildApp(new MediaImport());
const prisma = getPrismaClient();

// Ported from TryPost: tests/Feature/Media/MediaImportControllerTest.php.
describe('media imports', () => {
  let workspaceId: string;
  let userId: string;
  let cookie: string;
  beforeEach(async () => {
    applyEnv();
    resetHarness();
    await flushRedis();
    const {user, workspace} = await factories.createUserWithWorkspace();
    workspaceId = workspace.id;
    userId = user.id;
    cookie = await sessionFor(user.id);
  });
  afterEach(() => restoreEnv());
  const start = (body: Record<string, unknown>, who = cookie, id = workspaceId) => request(app).post(`/workspaces/${id}/media/imports`).set('Cookie', who).send(body);
  const gif = {source: 'giphy', url: 'https://media1.giphy.com/media/abc1/giphy.gif', gif_id: 'abc1'};

  it('a source that cannot be imported is rejected', async () => {
    for (const source of ['ai', 'canva', 'nope', undefined, 7]) expect((await start({...gif, source})).status).toBe(422);
    expect(queued).toHaveLength(0);
  });

  it('a disabled source is rejected', async () => {
    applyEnv({GIPHY_ENABLED: 'false'});
    expect((await start(gif)).status).toBe(422);
    applyEnv({GOOGLE_DRIVE_ENABLED: 'false'});
    expect((await start({source: 'google_drive', access_token: 'tok', file: {id: 'f1', name: 'a.png'}})).status).toBe(422);
  });

  it('a files array is rejected', async () => {
    expect((await start({...gif, files: [{url: 'https://media1.giphy.com/x.gif'}]})).status).toBe(422);
    expect(queued).toHaveLength(0);
  });

  it('a user outside the workspace cannot start an import', async () => {
    const stranger = await factories.createUserWithWorkspace();
    expect((await start(gif, await sessionFor(stranger.user.id))).status).toBe(404);
    expect((await request(app).post(`/workspaces/${workspaceId}/media/imports`).send(gif)).status).toBe(401);
    expect(queued).toHaveLength(0);
  });

  it('starting imports is throttled per user', async () => {
    for (let i = 0; i < 30; i += 1) expect((await start({...gif, gif_id: `g${i}`})).status).toBe(202);
    expect((await start(gif)).status).toBe(429);
    const other = await factories.createUserWithWorkspace();
    expect((await start(gif, await sessionFor(other.user.id), other.workspace.id)).status).toBe(202);
  });

  const status = (importId: string, who = cookie, id = workspaceId) => request(app).get(`/workspaces/${id}/media/imports/${importId}`).set('Cookie', who);
  const ID = '6f1c1c1e-1b0e-4c53-9d0e-2a2d6d6a8c01';

  it('the status of a pending import is returned to its owner', async () => {
    await pendingImport(ID, userId, workspaceId, 'media-1');
    expect((await status(ID)).body.data).toEqual({status: 'pending', media: null, reason: null, replaces: 'media-1'});
  });

  it('a finished import returns its temporary upload', async () => {
    const media = await prisma.media.create({data: {workspaceId, uploadToken: crypto.randomUUID(), type: 'image', path: `plunk/${workspaceId}/uploads/a.png`, originalFilename: 'a.png', mimeType: 'image/png', size: BigInt(10)}});
    await pendingImport(ID, userId, workspaceId);
    await completeImport(ID, media.id);
    const done = (await status(ID)).body.data;
    expect(done).toMatchObject({status: 'done', reason: null, media: {id: media.id, type: 'image', url: `https://midia.example.com/${media.path}`, uploadToken: media.uploadToken}});
  });

  it('a failed import returns its reason', async () => {
    await pendingImport(ID, userId, workspaceId);
    await failImport(ID, 'too_large');
    expect((await status(ID)).body.data).toMatchObject({status: 'failed', reason: 'too_large', media: null});
  });

  it('the status is hidden from another user, another workspace and for an unknown id', async () => {
    await pendingImport(ID, userId, workspaceId);
    const mate = await factories.createUser();
    await prisma.membership.create({data: {userId: mate.id, workspaceId, role: 'MEMBER'}});
    expect((await status(ID, await sessionFor(mate.id))).status).toBe(404);
    const other = await factories.createUserWithWorkspace();
    expect((await status(ID, await sessionFor(other.user.id), other.workspace.id)).status).toBe(404);
    expect((await status('7f1c1c1e-1b0e-4c53-9d0e-2a2d6d6a8c02')).status).toBe(404);
    expect((await status('not-a-uuid')).status).toBe(404);
  });
});
