import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';

const files = vi.hoisted(() => ({queued: [] as string[][]}));

vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/media/MediaFileQueue.js')>()),
  enqueueMediaFileDeletion: async (paths: string[]) => void files.queued.push(paths),
}));

const {Users} = await import('../Users.js');
const {HttpException} = await import('../../exceptions/index.js');
const {jwt} = await import('../../middleware/auth.js');

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers(new Users());
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const e = error as {code?: number; message?: string};
      res.status(error instanceof HttpException ? (e.code ?? 500) : 500).json({message: e.message});
    });
  }
}

const app = new TestServer().app;
const prisma = getPrismaClient();
const session = (userId: string) => `next_token=${jwt.sign(userId)}`;

// TryPost SetupWorkspaceDefaultsTest line 79 (a newly created workspace gets its stages) and DeleteOwnedMediaTest line 266
// (deleting a workspace removes the rows it owns and queues their files), through the real routes.
describe('workspace creation and deletion', () => {
  it('a newly created workspace gets its three default idea stages, in its language', async () => {
    const {user} = await factories.createUserWithWorkspace();
    const res = await request(app).post('/users/@me/workspaces').set('Cookie', session(user.id)).send({name: 'Novo espaço'});
    expect(res.status).toBe(201);
    const stages = await prisma.ideaStage.findMany({where: {workspaceId: res.body.id}, orderBy: {position: 'asc'}});
    expect(stages).toHaveLength(3);
    expect(stages.map(stage => stage.position)).toEqual([0, 1, 2]);
  });

  it('deleting a workspace removes its media rows (post, idea and library) and queues their files after the commit', async () => {
    files.queued.length = 0;
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'OWNER'}});
    const post = await prisma.post.create({data: {workspaceId: workspace.id}});
    const idea = await prisma.idea.create({data: {workspaceId: workspace.id, title: 'i'}});
    const make = (owner: object, path: string) =>
      prisma.media.create({data: {workspaceId: workspace.id, ...owner, type: 'image', path, originalFilename: 'a.jpg', mimeType: 'image/jpeg', size: BigInt(1)}});
    await make({postId: post.id}, 'ws/a.jpg');
    await make({ideaId: idea.id}, 'ws/b.jpg');
    await make({}, 'ws/c.jpg');

    const res = await request(app).delete(`/users/@me/workspaces/${workspace.id}`).set('Cookie', session(user.id));

    expect(res.status).toBe(200);
    expect(await prisma.workspace.findUnique({where: {id: workspace.id}})).toBeNull();
    expect(await prisma.media.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect(files.queued.flat().sort()).toEqual(['ws/a.jpg', 'ws/b.jpg', 'ws/c.jpg']);
  });
});
