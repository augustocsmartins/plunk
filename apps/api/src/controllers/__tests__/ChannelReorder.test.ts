import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {HttpException, ValidationError} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {newChannelDefaults} from '../../services/social/ChannelDefaults.js';
import {CHANNEL_REORDER_STALE} from '../../services/social/ChannelSettings.js';
import {SocialAccountService} from '../../services/social/SocialAccountService.js';
import {SocialChannels} from '../SocialChannels.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers(new SocialChannels());
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(error instanceof HttpException ? error.code : 500).json({success: false, errors: error instanceof ValidationError ? error.errors : undefined});
    });
  }
  get handler() {
    return this.app;
  }
}

const app = new TestServer().handler;
const prisma = getPrismaClient();
const session = (userId: string) => `next_token=${jwt.sign(userId)}`;

async function channel(workspaceId: string, overrides: Record<string, unknown> = {}) {
  return prisma.socialAccount.create({
    data: {workspaceId, platform: 'TIKTOK', platformUserId: `id-${Math.random().toString(36).slice(2)}`, accessToken: 'enc', ...overrides},
  });
}

async function setup(count = 3) {
  const {user, workspace} = await factories.createUserWithWorkspace();
  const channels = [];
  for (let index = 1; index <= count; index++) channels.push(await channel(workspace.id, {position: index - 1, createdAt: new Date(Date.now() - (10 - index) * 86_400_000)}));
  return {user, workspace, channels, cookie: session(user.id), url: `/workspaces/${workspace.id}/social-channels/order`};
}

const order = async (workspaceId: string) => (await SocialAccountService.list(workspaceId)).map(dto => dto.id);

describe('reordering channels', () => {
  it('reorder persists the new order and the list follows it', async () => {
    const {workspace, channels: [a, b, c], cookie, url} = await setup();
    const res = await request(app).put(url).set('Cookie', cookie).send({ids: [c!.id, a!.id, b!.id]});
    expect(res.status).toBe(200);
    expect(res.body.data.map((dto: {id: string; position: number}) => [dto.id, dto.position])).toEqual([[c!.id, 0], [a!.id, 1], [b!.id, 2]]);
    expect(await order(workspace.id)).toEqual([c!.id, a!.id, b!.id]);
    const list = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', cookie);
    expect(list.body.data.map((dto: {id: string}) => dto.id)).toEqual([c!.id, a!.id, b!.id]);
  });

  it.each(['missing', 'extra', 'foreign', 'duplicate', 'unknown'])('reorder rejects a stale id list and changes nothing: %s', async kind => {
    const {workspace, channels: [a, b], cookie, url} = await setup(2);
    const foreign = await channel((await factories.createUserWithWorkspace()).workspace.id);
    const ids = {
      missing: [b!.id],
      extra: [b!.id, a!.id, foreign.id],
      foreign: [b!.id, foreign.id],
      duplicate: [a!.id, a!.id],
      unknown: [b!.id, '0199a000-0000-7000-8000-000000000000'],
    }[kind]!;
    const res = await request(app).put(url).set('Cookie', cookie).send({ids});
    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual([expect.objectContaining({field: 'ids', message: CHANNEL_REORDER_STALE})]);
    expect(await order(workspace.id)).toEqual([a!.id, b!.id]);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: foreign.id}})).position).toBe(0);
  });

  it('reorder requires a list of ids', async () => {
    const {cookie, url} = await setup(1);
    expect((await request(app).put(url).set('Cookie', cookie).send({ids: [3]})).status).toBe(400);
    expect((await request(app).put(url).set('Cookie', cookie).send({})).status).toBe(400);
    expect((await request(app).put(url).set('Cookie', cookie).send({ids: [''], extra: 1})).status).toBe(400);
  });

  it('only members who manage channels can reorder them', async () => {
    const {user, workspace, channels: [a, b], cookie, url} = await setup(2);
    await prisma.membership.updateMany({where: {userId: user.id}, data: {role: 'MEMBER'}});
    expect((await request(app).put(url).set('Cookie', cookie).send({ids: [b!.id, a!.id]})).status).toBe(403);
    expect(await order(workspace.id)).toEqual([a!.id, b!.id]);
  });

  it('a new channel is appended after the workspace channels', async () => {
    const {workspace, channels: [a, b]} = await setup(2);
    await prisma.socialAccount.update({where: {id: b!.id}, data: {position: 7}});
    await channel((await factories.createUserWithWorkspace()).workspace.id, {position: 50});

    const fresh = await newChannelDefaults(prisma, workspace.id, 'TIKTOK');
    const connected = await channel(workspace.id, {position: fresh.position});
    const otherWorkspaceFirst = await newChannelDefaults(prisma, (await factories.createUserWithWorkspace()).workspace.id, 'TIKTOK');

    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: a!.id}})).position).toBe(0);
    expect(connected.position).toBe(8);
    expect(otherWorkspaceFirst.position).toBe(0);
    expect((await order(workspace.id)).at(-1)).toBe(connected.id);
  });

  it('reconnecting a channel keeps its position', async () => {
    const {workspace, channels: [first, second], cookie, url} = await setup(2);
    await request(app).put(url).set('Cookie', cookie).send({ids: [second!.id, first!.id]});
    // What every network's finish does for a card it already knows: refresh the connection fields, never the position.
    await prisma.socialAccount.update({where: {id: first!.id}, data: {status: 'CONNECTED', accessToken: 'again'}});
    expect(await order(workspace.id)).toEqual([second!.id, first!.id]);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: first!.id}})).position).toBe(1);
  });

  it('every list orders by position, then created_at and id', async () => {
    const {workspace, channels: [a, b, c]} = await setup();
    await prisma.socialAccount.update({where: {id: a!.id}, data: {position: 2}});
    await prisma.socialAccount.update({where: {id: b!.id}, data: {position: 0}});
    await prisma.socialAccount.update({where: {id: c!.id}, data: {position: 0, createdAt: new Date(b!.createdAt.getTime() + 60_000)}});
    expect(await order(workspace.id)).toEqual([b!.id, c!.id, a!.id]);

    const tied = await Promise.all([channel(workspace.id, {position: 5, createdAt: new Date(0)}), channel(workspace.id, {position: 5, createdAt: new Date(0)})]);
    expect((await order(workspace.id)).slice(-2)).toEqual(tied.map(row => row.id).sort());
  });
});
