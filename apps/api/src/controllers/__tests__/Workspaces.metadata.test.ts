import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import type {NextFunction, Request, Response} from 'express';
import request from 'supertest';
import {describe, expect, it} from 'vitest';
import {factories} from '../../../../../test/helpers';
import {jwt} from '../../middleware/auth.js';
import {Workspaces} from '../Workspaces.js';

class MetadataServer extends Server {
  constructor() {
    super();
    this.app.use(cookieParser());
    this.addControllers(new Workspaces());
    this.app.use((error: {code?: number; message?: string}, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error.code || 500).json({error: error.message});
    });
  }
  get handler() { return this.app; }
}

describe('workspace metadata authorization', () => {
  const app = new MetadataServer().handler;

  it('lists memberships with a session and no selected workspace, without exposing keys', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await factories.createUserWithWorkspace();
    const result = await request(app).get('/workspaces').set('Cookie', `next_token=${jwt.sign(user.id)}`);
    expect(result.status).toBe(200);
    expect(result.body.data).toHaveLength(1);
    expect(result.body.data[0]).toMatchObject({id: workspace.id, name: workspace.name});
    expect(result.body.data[0]).not.toHaveProperty('secret');
    expect(result.body.data[0]).not.toHaveProperty('public');
  });

  it('limits secret keys to their workspace and refuses public keys', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const {workspace: other} = await factories.createUserWithWorkspace();
    const result = await request(app).get('/workspaces').auth(workspace.secret, {type: 'bearer'});
    expect(result.status).toBe(200);
    expect(result.body.data.id).toBe(workspace.id);
    expect(result.body.data).not.toHaveProperty('secret');
    expect((await request(app).get(`/workspaces/${other.id}`).auth(workspace.secret, {type: 'bearer'})).status).toBe(403);
    expect((await request(app).get('/workspaces').auth(workspace.public, {type: 'bearer'})).status).toBe(401);
  });

  it('checks membership on details and rejects unauthenticated requests', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {workspace: other} = await factories.createUserWithWorkspace();
    const session = `next_token=${jwt.sign(user.id)}`;
    expect((await request(app).get(`/workspaces/${workspace.id}`).set('Cookie', session)).status).toBe(200);
    expect((await request(app).get(`/workspaces/${other.id}`).set('Cookie', session)).status).toBe(404);
    expect((await request(app).get('/workspaces')).status).toBe(401);
  });
});
