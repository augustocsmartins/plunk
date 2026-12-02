import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {describe, expect, it} from 'vitest';

import {emptySchedule, scheduleWithTime, slotCount} from '@plunk/shared';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {HttpException, ValidationError} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {newChannelDefaults} from '../../services/social/ChannelDefaults.js';
import {toDto} from '../../services/social/SocialAccountService.js';
import {SocialChannels} from '../SocialChannels.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers(new SocialChannels());
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const errors = error instanceof ValidationError ? error.errors : undefined;
      res.status(error instanceof HttpException ? error.code : 500).json({success: false, errors});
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
    data: {
      workspaceId, platform: 'TIKTOK', platformUserId: `id-${Math.random().toString(36).slice(2)}`,
      username: 'loja', accessToken: 'enc', scopes: ['user.info.basic', 'video.publish'], ...overrides,
    },
  });
}

async function setup(role: 'OWNER' | 'ADMIN' | 'MEMBER' = 'ADMIN') {
  const {user, workspace} = await factories.createUserWithWorkspace();
  await prisma.membership.updateMany({where: {userId: user.id}, data: {role}});
  return {user, workspace, cookie: session(user.id), base: `/workspaces/${workspace.id}/social-channels`};
}

const payload = (overrides: Record<string, unknown> = {}) => ({
  timezone: 'Europe/Warsaw',
  postingGoal: 4,
  postingSchedule: scheduleWithTime(scheduleWithTime(emptySchedule(), 1, '09:00'), 3, '18:30'),
  ...overrides,
});

describe('channel defaults', () => {
  it('the posting schedule casts to and from JSON', async () => {
    const {workspace} = await setup();
    const schedule = scheduleWithTime(emptySchedule(), 1, '09:30');
    const created = await channel(workspace.id, {postingSchedule: schedule, postingGoal: 5, timezone: 'Europe/Warsaw'});
    const fresh = await prisma.socialAccount.findUniqueOrThrow({where: {id: created.id}});
    expect(fresh.postingSchedule).toEqual(schedule);
    expect(fresh.postingGoal).toBe(5);
    expect(fresh.timezone).toBe('Europe/Warsaw');
    expect(toDto({...fresh, automationChannel: null})).toMatchObject({postingSchedule: schedule, postingGoal: 5, timezone: 'Europe/Warsaw'});
  });

  it('a channel without a schedule reads null', async () => {
    const {workspace} = await setup();
    const created = await channel(workspace.id);
    expect(created.postingSchedule).toBeNull();
    expect(toDto({...created, automationChannel: null}).postingSchedule).toBeNull();
  });

  it('a new channel takes the default time zone, goal 3 and a generated schedule, appended after the others', async () => {
    const {workspace} = await setup();
    const defaults = await newChannelDefaults(prisma, workspace.id, 'INSTAGRAM');
    expect(defaults).toMatchObject({timezone: 'UTC', postingGoal: 3, position: 0});
    const schedule = defaults.postingSchedule as unknown as ReturnType<typeof emptySchedule>;
    expect(slotCount(schedule)).toBe(3);
    for (const day of schedule) for (const time of day.times) expect(time).toMatch(/^\d\d:\d\d$/);
  });

  it('reconnecting keeps a customised schedule, goal and time zone', async () => {
    const {workspace} = await setup();
    const custom = scheduleWithTime(emptySchedule(), 4, '07:05');
    const created = await channel(workspace.id, {timezone: 'Pacific/Auckland', postingGoal: 9, postingSchedule: custom, status: 'DISCONNECTED'});
    // What every network's finish does for a card it already knows: refresh the connection fields, never the defaults.
    await prisma.socialAccount.update({where: {id: created.id}, data: {status: 'CONNECTED', accessToken: 'new', disconnectedAt: null}});
    const fresh = await prisma.socialAccount.findUniqueOrThrow({where: {id: created.id}});
    expect([fresh.timezone, fresh.postingGoal, fresh.postingSchedule]).toEqual(['Pacific/Auckland', 9, custom]);
  });
});

describe('channel settings routes', () => {
  it('the settings render the channel, its schedule and the other channels that have one', async () => {
    const {workspace, cookie, base} = await setup();
    const current = await channel(workspace.id);
    const other = await channel(workspace.id, {postingSchedule: scheduleWithTime(emptySchedule(), 0, '10:00')});
    await channel(workspace.id);
    const foreign = (await setup()).workspace;
    await channel(foreign.id, {postingSchedule: scheduleWithTime(emptySchedule(), 0, '10:00')});

    const res = await request(app).get(`${base}/${current.id}/settings`).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.channel).toMatchObject({id: current.id, timezone: 'UTC', postingSchedule: null});
    expect(res.body.data.otherChannels).toEqual([expect.objectContaining({id: other.id, platform: 'TIKTOK', slotCount: 1})]);
    expect(JSON.stringify(res.body)).not.toMatch(/accessToken|enc"/);
  });

  it('members cannot open channel settings', async () => {
    const {workspace, cookie, base} = await setup('MEMBER');
    const current = await channel(workspace.id);
    expect((await request(app).get(`${base}/${current.id}/settings`).set('Cookie', cookie)).status).toBe(403);
    expect((await request(app).put(`${base}/${current.id}/settings`).set('Cookie', cookie).send(payload())).status).toBe(403);
  });

  it('requires a session', async () => {
    const {workspace, base} = await setup();
    const current = await channel(workspace.id);
    expect((await request(app).get(`${base}/${current.id}/settings`)).status).toBe(401);
    expect((await request(app).put(`${base}/${current.id}/settings`).send(payload())).status).toBe(401);
    expect((await request(app).put(`${base}/order`).send({ids: []})).status).toBe(401);
  });

  it('updating saves time zone, goal and schedule', async () => {
    const {workspace, cookie, base} = await setup();
    const current = await channel(workspace.id);
    const body = payload();
    const res = await request(app).put(`${base}/${current.id}/settings`).set('Cookie', cookie).send(body);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({timezone: 'Europe/Warsaw', postingGoal: 4});
    const fresh = await prisma.socialAccount.findUniqueOrThrow({where: {id: current.id}});
    expect([fresh.timezone, fresh.postingGoal, fresh.postingSchedule]).toEqual(['Europe/Warsaw', 4, body.postingSchedule]);
  });

  it('an owner can update too', async () => {
    const {workspace, cookie, base} = await setup('OWNER');
    const current = await channel(workspace.id);
    expect((await request(app).put(`${base}/${current.id}/settings`).set('Cookie', cookie).send(payload())).status).toBe(200);
  });

  const days = emptySchedule();
  it.each([
    ['bad timezone', {timezone: 'Mars/Base'}, 'timezone'],
    ['goal too high', {postingGoal: 29}, 'postingGoal'],
    ['goal too low', {postingGoal: 0}, 'postingGoal'],
    ['six days', {postingSchedule: days.slice(0, 6)}, 'postingSchedule'],
    ['bad time', {postingSchedule: days.map(day => (day.day === 1 ? {...day, times: ['9:7']} : day))}, 'postingSchedule.1.times.0'],
    ['duplicate time', {postingSchedule: days.map(day => (day.day === 1 ? {...day, times: ['09:00', '09:00']} : day))}, 'postingSchedule.1.times.0'],
    ['five times', {postingSchedule: days.map(day => (day.day === 1 ? {...day, times: ['01:00', '02:00', '03:00', '04:00', '05:00']} : day))}, 'postingSchedule.1.times'],
    ['duplicate day', {postingSchedule: days.map(day => (day.day === 2 ? {...day, day: 1} : day))}, 'postingSchedule.2.day'],
    ['unknown field', {extra: true}, ''],
  ])('update rejects invalid input and saves nothing: %s', async (_name, overrides, field) => {
    const {workspace, cookie, base} = await setup();
    const current = await channel(workspace.id);
    const res = await request(app).put(`${base}/${current.id}/settings`).set('Cookie', cookie).send(payload(overrides));
    expect(res.status).toBe(field ? 422 : 400);
    if (field) expect(res.body.errors.map((error: {field: string}) => error.field)).toContain(field);
    const fresh = await prisma.socialAccount.findUniqueOrThrow({where: {id: current.id}});
    expect([fresh.timezone, fresh.postingGoal, fresh.postingSchedule]).toEqual(['UTC', null, null]);
  });

  it('the same time on different days is accepted', async () => {
    const {workspace, cookie, base} = await setup();
    const current = await channel(workspace.id);
    const schedule = [1, 2, 5].reduce((acc, day) => scheduleWithTime(acc, day, '18:30'), emptySchedule());
    const res = await request(app).put(`${base}/${current.id}/settings`).set('Cookie', cookie).send(payload({postingSchedule: schedule}));
    expect(res.status).toBe(200);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: current.id}})).postingSchedule).toEqual(schedule);
  });

  it('a duplicate time within one day is rejected even when other days share it', async () => {
    const {workspace, cookie, base} = await setup();
    const current = await channel(workspace.id);
    const schedule = scheduleWithTime(emptySchedule(), 2, '09:00').map(day => (day.day === 1 ? {...day, times: ['09:00', '10:00', '09:00']} : day));
    const res = await request(app).put(`${base}/${current.id}/settings`).set('Cookie', cookie).send(payload({postingSchedule: schedule}));
    expect(res.status).toBe(422);
    const fields = res.body.errors.map((error: {field: string}) => error.field);
    expect(fields).toEqual(expect.arrayContaining(['postingSchedule.1.times.0', 'postingSchedule.1.times.2']));
    expect(fields).not.toContain('postingSchedule.2.times.0');
  });

  it('a legacy time zone alias is saved under its canonical name', async () => {
    const {workspace, cookie, base} = await setup();
    const current = await channel(workspace.id);
    await request(app).put(`${base}/${current.id}/settings`).set('Cookie', cookie).send(payload({timezone: 'Canada/East-Saskatchewan'}));
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: current.id}})).timezone).toBe('America/Regina');
  });

  it('generate from a goal saves the goal and a matching schedule', async () => {
    const {workspace, cookie, base} = await setup();
    const current = await channel(workspace.id);
    const res = await request(app).post(`${base}/${current.id}/settings/generate`).set('Cookie', cookie).send({mode: 'goal', goal: 5});
    expect(res.status).toBe(200);
    expect(res.body.data.postingGoal).toBe(5);
    const fresh = await prisma.socialAccount.findUniqueOrThrow({where: {id: current.id}});
    expect(slotCount(fresh.postingSchedule as unknown as typeof days)).toBe(5);
  });

  it('generate recommended without a goal uses three, and keeps the goal it has', async () => {
    const {workspace, cookie, base} = await setup();
    const current = await channel(workspace.id);
    await request(app).post(`${base}/${current.id}/settings/generate`).set('Cookie', cookie).send({mode: 'recommended'});
    const fresh = await prisma.socialAccount.findUniqueOrThrow({where: {id: current.id}});
    expect(slotCount(fresh.postingSchedule as unknown as typeof days)).toBe(3);
    expect(fresh.postingGoal).toBe(3);

    const goal = await channel(workspace.id, {postingGoal: 6});
    await request(app).post(`${base}/${goal.id}/settings/generate`).set('Cookie', cookie).send({mode: 'recommended'});
    expect(slotCount((await prisma.socialAccount.findUniqueOrThrow({where: {id: goal.id}})).postingSchedule as unknown as typeof days)).toBe(6);
  });

  it('generate rejects a goal out of range and unknown modes', async () => {
    const {workspace, cookie, base} = await setup();
    const current = await channel(workspace.id);
    expect((await request(app).post(`${base}/${current.id}/settings/generate`).set('Cookie', cookie).send({mode: 'goal', goal: 29})).status).toBe(422);
    expect((await request(app).post(`${base}/${current.id}/settings/generate`).set('Cookie', cookie).send({mode: 'goal'})).status).toBe(422);
    expect((await request(app).post(`${base}/${current.id}/settings/generate`).set('Cookie', cookie).send({mode: 'x'})).status).toBe(400);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: current.id}})).postingSchedule).toBeNull();
  });

  it('copy takes the schedule but not the time zone', async () => {
    const {workspace, cookie, base} = await setup();
    const current = await channel(workspace.id);
    const schedule = scheduleWithTime(emptySchedule(), 6, '17:08');
    const source = await channel(workspace.id, {timezone: 'Asia/Tokyo', postingSchedule: schedule});
    const res = await request(app).post(`${base}/${current.id}/settings/copy`).set('Cookie', cookie).send({from: source.id});
    expect(res.status).toBe(200);
    const fresh = await prisma.socialAccount.findUniqueOrThrow({where: {id: current.id}});
    expect(fresh.postingSchedule).toEqual(schedule);
    expect(fresh.timezone).toBe('UTC');
  });

  it('copying from a channel without a schedule is rejected and keeps the target', async () => {
    const {workspace, cookie, base} = await setup();
    const kept = scheduleWithTime(emptySchedule(), 2, '08:00');
    const current = await channel(workspace.id, {postingSchedule: kept});
    const source = await channel(workspace.id);
    const res = await request(app).post(`${base}/${current.id}/settings/copy`).set('Cookie', cookie).send({from: source.id});
    expect(res.status).toBe(422);
    expect(res.body.errors.map((error: {field: string}) => error.field)).toContain('from');
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: current.id}})).postingSchedule).toEqual(kept);
  });

  it('another workspace channel is not found as target or copy source', async () => {
    const {workspace, cookie, base} = await setup();
    const current = await channel(workspace.id);
    const foreign = await channel((await setup()).workspace.id, {postingSchedule: scheduleWithTime(emptySchedule(), 0, '10:00')});

    expect((await request(app).get(`${base}/${foreign.id}/settings`).set('Cookie', cookie)).status).toBe(404);
    expect((await request(app).put(`${base}/${foreign.id}/settings`).set('Cookie', cookie).send(payload())).status).toBe(404);
    expect((await request(app).post(`${base}/${foreign.id}/settings/generate`).set('Cookie', cookie).send({mode: 'goal', goal: 3})).status).toBe(404);
    expect((await request(app).post(`${base}/${current.id}/settings/copy`).set('Cookie', cookie).send({from: foreign.id})).status).toBe(404);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: current.id}})).postingSchedule).toBeNull();
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: foreign.id}})).timezone).toBe('UTC');
  });

  it('members without admin rights cannot change, generate or copy a schedule', async () => {
    const {user, workspace, cookie, base} = await setup('ADMIN');
    const current = await channel(workspace.id);
    const source = await channel(workspace.id, {postingSchedule: scheduleWithTime(emptySchedule(), 0, '10:00')});
    await prisma.membership.updateMany({where: {userId: user.id}, data: {role: 'MEMBER'}});

    expect((await request(app).put(`${base}/${current.id}/settings`).set('Cookie', cookie).send(payload())).status).toBe(403);
    expect((await request(app).post(`${base}/${current.id}/settings/generate`).set('Cookie', cookie).send({mode: 'goal', goal: 5})).status).toBe(403);
    expect((await request(app).post(`${base}/${current.id}/settings/copy`).set('Cookie', cookie).send({from: source.id})).status).toBe(403);
    const fresh = await prisma.socialAccount.findUniqueOrThrow({where: {id: current.id}});
    expect([fresh.timezone, fresh.postingGoal, fresh.postingSchedule]).toEqual(['UTC', null, null]);
  });
});
