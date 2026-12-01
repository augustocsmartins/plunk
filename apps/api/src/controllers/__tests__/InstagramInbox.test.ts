import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {HttpException} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {InstagramAdapter, InstagramAdapterError} from '../../services/social/InstagramAdapter.js';
import {encryptSocialToken} from '../../services/social/socialTokenCrypto.js';
import {InstagramInbox} from '../InstagramInbox.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json(), cookieParser());
    this.addControllers(new InstagramInbox());
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (!(error instanceof HttpException)) return res.status(500).json({success: false});
      return res.status(error.code).json({success: false, error: {code: error.errorCode, details: error.details}});
    });
  }
  get handler() {
    return this.app;
  }
}

const app = new TestServer().handler;
const db = getPrismaClient();
const businessId = '17841400001';
const participant = {id: '555', username: 'viewer'};
const business = {id: '190000001'};
const thread = {id: 'thread', participants: {data: [business, participant]}};

async function setup(mode: 'ACTIVE' | 'SHADOW' = 'ACTIVE') {
  const {workspace, user} = await factories.createUserWithWorkspace();
  const account = await db.socialAccount.create({data: {
    workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: businessId,
    username: 'loja', meta: {appScopedId: business.id},
    accessToken: encryptSocialToken('token', 'a'.repeat(64)),
  }});
  await db.instagramAutomationChannel.create({data: {
    platformUserId: businessId, workspaceId: workspace.id, socialAccountId: account.id,
    mode, epoch: 1, activatedAt: new Date(Date.now() - 60_000),
  }});
  const path = `/workspaces/${workspace.id}/social-channels/${account.id}/inbox`;
  const cookie = `next_token=${jwt.sign(user.id)}`;
  const get = (suffix = '') => request(app).get(path + suffix).set('Cookie', cookie);
  const send = (text = 'Hello', key = 'manual-send-1') => request(app).post(path + '/thread/messages')
    .set('Cookie', cookie).set('Idempotency-Key', key).send({text});
  return {path, cookie, get, send, account, workspace};
}

describe('Instagram inbox', () => {
  beforeEach(() => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'true');
    vi.stubEnv('INSTAGRAM_APP_ID', '123456');
    vi.stubEnv('INSTAGRAM_APP_SECRET', 's');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'f');
    vi.stubEnv('INSTAGRAM_WEBHOOK_VERIFY_TOKEN', 'v');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('requires a cookie session, membership and trusted write origin before calling Meta', async () => {
    const {path, cookie, workspace} = await setup();
    const outsider = await factories.createUserWithWorkspace();
    const list = vi.spyOn(InstagramAdapter.prototype, 'listConversations');
    expect((await request(app).get(path).auth(workspace.secret, {type: 'bearer'})).status).toBe(401);
    expect((await request(app).get(path).set('Cookie', `next_token=${jwt.sign(outsider.user.id)}`)).status).toBe(404);
    expect((await request(app).post(path + '/thread/messages').set('Cookie', cookie)
      .set('Origin', 'https://foreign.example').send({text: 'Hello'})).status).toBe(403);
    expect(list).not.toHaveBeenCalled();
  });

  it('refuses an account without active inbox ownership', async () => {
    const {get} = await setup('SHADOW');
    const list = vi.spyOn(InstagramAdapter.prototype, 'listConversations');
    expect((await get()).status).toBe(409);
    expect(list).not.toHaveBeenCalled();
  });

  it('preserves the cursor and incomplete list entries and caches the same page', async () => {
    const {get} = await setup();
    const list = vi.spyOn(InstagramAdapter.prototype, 'listConversations').mockResolvedValue({
      data: [{id: 'limited', detailsUnavailable: true}], nextCursor: 'older',
    });
    const first = await get('?after=current');
    const second = await get('?after=current');
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({conversations: [{id: 'limited', detailsUnavailable: true}], nextCursor: 'older'});
    expect(second.body).toEqual(first.body);
    expect(list).toHaveBeenCalledExactlyOnceWith('token', businessId, {after: 'current', limit: 25});
  });

  it('orders messages chronologically and refuses a thread that lacks the account participant', async () => {
    const {get, send} = await setup();
    const details = vi.spyOn(InstagramAdapter.prototype, 'getConversation').mockResolvedValueOnce({
      ...thread, messages: {data: [
        {id: '3', created_time: '2026-01-01T12:00:00Z', from: business},
        {id: '1', created_time: '2026-01-01T10:00:00Z', from: participant},
        {id: '2', created_time: '2026-01-01T11:00:00Z', from: participant},
      ]},
    }).mockResolvedValue({id: 'foreign', participants: {data: [participant, {id: '666'}]}});
    const result = await get('/thread');
    expect(result.status).toBe(200);
    expect(result.body.data.messages.map(({id}: {id: string}) => id)).toEqual(['1', '2', '3']);
    expect(result.body.data.messages[2].fromMe).toBe(true);
    expect((await get('/foreign')).status).toBe(404);
    expect((await send()).status).toBe(404);
    details.mockResolvedValueOnce({id: 'incomplete'});
    const incomplete = await get('/incomplete');
    expect(incomplete.status).toBe(409);
    expect(incomplete.body.error.details.reason).toBe('CONVERSATION_DETAILS_UNAVAILABLE');
    expect(details).toHaveBeenCalledTimes(4);
  });

  it('returns a translated window code without sending and rejects key reuse for changed text', async () => {
    const {send, account} = await setup();
    vi.spyOn(InstagramAdapter.prototype, 'getConversation').mockResolvedValue(thread);
    await db.instagramLastInteraction.create({data: {
      socialAccountId: account.id, networkUserId: participant.id, kind: 'DM',
      lastEventAt: new Date(Date.now() - 25 * 60 * 60_000),
    }});
    const transport = vi.spyOn(InstagramAdapter.prototype, 'sendDirectMessage');
    const first = await send();
    expect(first.status).toBe(409);
    expect(first.body.error.details.reason).toBe('WINDOW_CLOSED');
    expect((await send('Different')).body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(transport).not.toHaveBeenCalled();
  });

  it('returns the durable uncertain operation on a repeated send and on thread detail', async () => {
    const {get, send, account} = await setup();
    vi.spyOn(InstagramAdapter.prototype, 'getConversation').mockResolvedValue(thread);
    await db.instagramLastInteraction.create({data: {
      socialAccountId: account.id, networkUserId: participant.id, kind: 'DM', lastEventAt: new Date(),
    }});
    const transport = vi.spyOn(InstagramAdapter.prototype, 'sendDirectMessage')
      .mockRejectedValue(new InstagramAdapterError('DELIVERY_UNCONFIRMED'));
    const first = await send();
    const repeated = await send();
    expect(first.status).toBe(202);
    expect(first.body.data.status).toBe('UNCERTAIN');
    expect(repeated.body).toEqual(first.body);
    expect(transport).toHaveBeenCalledTimes(1);
    expect((await get('/thread')).body.data.sendsToReview).toMatchObject([{id: first.body.data.id, status: 'UNCERTAIN'}]);
  });
});
