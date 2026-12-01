import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {SocialChannels} from '../../controllers/SocialChannels.js';
import {HttpException} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';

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
}

const app = new TestServer().app;
const prisma = getPrismaClient();

describe('channel list parity', () => {
  it('listing channels returns the accounts with their timezone and posting goal', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const created = await prisma.socialAccount.create({
      data: {workspaceId: workspace.id, platform: 'THREADS', platformUserId: 't-1', accessToken: 'enc', scopes: ['threads_basic', 'threads_content_publish'],
        timezone: 'Europe/Warsaw', postingGoal: 5},
    });
    const res = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', `next_token=${jwt.sign(user.id)}`);
    expect(res.body.data).toEqual([expect.objectContaining({
      id: created.id, platform: 'THREADS', timezone: 'Europe/Warsaw', postingGoal: 5, postingSchedule: null, position: 0,
    })]);
  });

  it('the list says what a channel cannot do until it is reconnected', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const create = (platform: string, id: string, scopes: string[] | null) =>
      prisma.socialAccount.create({data: {workspaceId: workspace.id, platform, platformUserId: id, accessToken: 'enc', scopes: scopes ?? undefined, position: Number(id)}});
    await create('THREADS', '0', ['threads_basic']);
    await create('TIKTOK', '1', ['user.info.basic', 'video.publish', 'user.info.stats', 'video.list']);
    await create('YOUTUBE', '2', null);
    await create('TELEGRAM', '3', []);

    const res = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', `next_token=${jwt.sign(user.id)}`);
    const [threads, tiktok, youtube, telegram] = res.body.data;
    expect(Object.keys(threads.missingPermissions)).toEqual(['publish', 'thread_replies', 'followers', 'post_insights']);
    expect(threads.missingPermissions.publish).toEqual({
      message: "Plunk can't publish to {network} on this channel yet. Reconnect it and allow Plunk to publish.",
      memberMessage: "Plunk can't publish to {network} on this channel yet. A workspace admin needs to reconnect it.",
    });
    expect(tiktok.missingPermissions).toEqual({});
    expect(youtube.missingPermissions).toEqual({});
    expect(telegram.missingPermissions).toEqual({});
  });
});
