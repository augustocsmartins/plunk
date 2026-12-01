import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import signale from 'signale';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {prisma as appPrisma} from '../../database/prisma.js';
import {redis} from '../../database/redis.js';
import {HttpException} from '../../exceptions/index.js';
import {runSocialAccountMaintenance} from '../../jobs/social-account-maintenance.js';
import {jwt} from '../../middleware/auth.js';
import {TelegramConnection, TelegramConnectCode, TELEGRAM_WEBHOOK_PATH, telegramConfig} from '../../services/social/TelegramConnection.js';
import {SocialChannels} from '../SocialChannels.js';
import {TELEGRAM_WEBHOOK_BODY_LIMIT, TelegramWebhooks} from '../TelegramWebhooks.js';

const s3 = vi.hoisted(() => ({enabled: true, upload: vi.fn()}));
vi.mock('../../services/S3Service.js', () => ({isS3Enabled: () => s3.enabled, uploadFile: s3.upload}));

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(TELEGRAM_WEBHOOK_PATH, json({limit: TELEGRAM_WEBHOOK_BODY_LIMIT}));
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new SocialChannels(), new TelegramWebhooks()]);
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const status = error instanceof HttpException ? error.code : typeof error === 'object' && error !== null && 'status' in error ? Number(error.status) : 500;
      res.status(status).json({success: false});
    });
  }
  get handler() { return this.app; }
}

const app = new TestServer().handler;
const prisma = getPrismaClient();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const KEY = 'a'.repeat(64);
const SECRET = 'shh-secret';
const CHAT = '-1001234567890';
const base = (workspaceId: string) => `/workspaces/${workspaceId}/social-channels/telegram`;

function stubEnv(extra: Record<string, string> = {}) {
  vi.stubEnv('TELEGRAM_ENABLED', 'true');
  vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TESTTOKEN');
  vi.stubEnv('TELEGRAM_BOT_USERNAME', 'PlunkBot');
  vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', SECRET);
  vi.stubEnv('TELEGRAM_API', '');
  vi.stubEnv('TELEGRAM_DEEP_LINK', '');
  vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', KEY);
  vi.stubEnv('API_URI', 'https://api.example.com');
  vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
}

type Handlers = Partial<{getChat: (url: URL) => Response; getFile: () => Response; file: () => Response; setWebhook: (body: unknown) => Response}>;

/** Mocks the Telegram Bot API by method; every other request fails the test. */
function mockTelegram(handlers: Handlers = {}) {
  const calls: Array<{url: URL; init?: RequestInit}> = [];
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push({url, init});
    if (url.hostname !== 'api.telegram.org') throw new Error(`Unexpected host: ${url.hostname}`);
    if (url.pathname === '/botTESTTOKEN/getChat') return (handlers.getChat ?? (() => Response.json({ok: true, result: {id: Number(CHAT)}})))(url);
    if (url.pathname === '/botTESTTOKEN/getFile') return (handlers.getFile ?? (() => Response.json({ok: true, result: {file_path: 'photos/file_1.jpg'}})))();
    if (url.pathname === '/file/botTESTTOKEN/photos/file_1.jpg') return (handlers.file ?? (() => new Response('image-bytes', {headers: {'Content-Type': 'image/jpeg'}})))();
    if (url.pathname === '/botTESTTOKEN/setWebhook') return (handlers.setWebhook ?? (() => Response.json({ok: true, result: true})))(JSON.parse(String(init?.body)));
    throw new Error(`Unexpected request: ${url.pathname}`);
  });
  vi.stubGlobal('fetch', fetch);
  return {fetch, calls, methods: () => calls.map(call => call.url.pathname)};
}

const withPhoto = {getChat: () => Response.json({ok: true, result: {photo: {big_file_id: 'BIGFILE'}}})};
const noPhoto = {getChat: () => Response.json({ok: true, result: {}})};

async function begin(userId: string, workspaceId: string, body: object = {}) {
  const response = await request(app).post(`${base(workspaceId)}/connect`).set('Cookie', cookie(userId)).send(body);
  expect(response.status).toBe(200);
  return response.body.data as {code: string; nonce: string; botUsername: string | null; botUrl: string | null; expiresAt: string};
}

function update(code: string, chat: Record<string, unknown> = {}, kind: 'channel_post' | 'message' = 'channel_post') {
  return {[kind]: {message_id: 5, chat: {id: Number(CHAT), title: 'My Channel', username: 'mychannel', type: 'channel', ...chat}, text: `/connect ${code}`}};
}

const post = (body: unknown, secret: string | null = SECRET) => {
  const req = request(app).post(TELEGRAM_WEBHOOK_PATH);
  return (secret === null ? req : req.set('X-Telegram-Bot-Api-Secret-Token', secret)).send(body as object);
};
const status = (userId: string, workspaceId: string, nonce: string) =>
  request(app).get(`${base(workspaceId)}/connections/${nonce}`).set('Cookie', cookie(userId));
const accounts = (workspaceId: string) => prisma.socialAccount.findMany({where: {workspaceId, platform: 'TELEGRAM'}});
const issue = (workspaceId: string, userId: string, extra: {reconnectId?: string; expiresAt?: Date} = {}) =>
  TelegramConnectCode.issue(KEY, {workspaceId, userId, expiresAt: extra.expiresAt ?? new Date(Date.now() + 15 * 60_000), reconnectId: extra.reconnectId});
const nonceOf = (code: string) => TelegramConnectCode.decode(KEY, code)!.nonce;
const channel = (workspaceId: string, platformUserId: string, extra: object = {}) => prisma.socialAccount.create({data: {
  workspaceId, platform: 'TELEGRAM', platformUserId, displayName: 'Existing', username: 'stale', scopes: [], meta: {chatId: platformUserId}, ...extra,
}});

beforeEach(() => {
  stubEnv();
  s3.enabled = true;
  s3.upload.mockReset();
  s3.upload.mockResolvedValue({url: 'https://files.example.com/avatar.jpg', key: 'avatar.jpg'});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Telegram connect command', () => {
  it('issues a signed connect code carrying the workspace', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const data = await begin(user.id, workspace.id);
    expect(data).toMatchObject({botUsername: 'PlunkBot', botUrl: 'https://t.me/PlunkBot'});
    expect(Date.parse(data.expiresAt)).toBeGreaterThan(Date.now() + 14 * 60_000);
    expect(TelegramConnectCode.decode(KEY, data.code)).toMatchObject({workspaceId: workspace.id, userId: user.id, reconnectId: null});
    expect(data.nonce).toBe(TelegramConnectCode.decode(KEY, data.code)!.nonce);
    expect(data.code).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.stringify(data)).not.toContain('TESTTOKEN');
    expect(JSON.stringify(data)).not.toContain(SECRET);
  });

  it('issues a connect code that carries the reconnect card', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const card = await channel(workspace.id, '-1009999999999');
    const data = await begin(user.id, workspace.id, {accountId: card.id});
    expect(TelegramConnectCode.decode(KEY, data.code)?.reconnectId).toBe(card.id);
  });

  it('drops a reconnect card that is not a Telegram channel of this workspace', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const foreign = await channel(other.workspace.id, '-1008888888888');
    const instagram = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '17841'}});
    for (const accountId of [foreign.id, instagram.id, 'missing']) {
      expect(TelegramConnectCode.decode(KEY, (await begin(user.id, workspace.id, {accountId})).code)?.reconnectId).toBeNull();
    }
  });

  it('rejects a body with unknown fields', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const response = await request(app).post(`${base(workspace.id)}/connect`).set('Cookie', cookie(user.id)).send({chatId: CHAT});
    expect(response.status).toBe(400);
  });

  it('has no bot link while no bot username is configured', async () => {
    stubEnv({TELEGRAM_BOT_USERNAME: ''});
    const {user, workspace} = await factories.createUserWithWorkspace();
    expect(await begin(user.id, workspace.id)).toMatchObject({botUsername: null, botUrl: null});
  });
});

describe('Telegram webhook', () => {
  it('links the channel when the webhook receives a matching /connect', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const code = issue(workspace.id, user.id);
    expect((await post(update(code))).status).toBe(204);
    const [account] = await accounts(workspace.id);
    expect(account).toMatchObject({
      platformUserId: CHAT, displayName: 'My Channel', username: 'mychannel', status: 'CONNECTED',
      accessToken: null, refreshToken: null, tokenExpiresAt: null, scopes: [],
    });
    expect(account!.meta).toEqual({chatId: CHAT, username: 'mychannel', type: 'channel', connectNonce: nonceOf(code)});
    expect(account!.lastVerifiedAt).not.toBeNull();
  });

  it('links a group that posts the command with the bot name, and keeps the chat id a string', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const code = issue(workspace.id, user.id);
    const group = {id: -987654321, title: 'Team', type: 'supergroup', username: undefined};
    const body = {message: {chat: group, text: `/connect@PlunkBot ${code}`}};
    expect((await post(body)).status).toBe(204);
    const [account] = await accounts(workspace.id);
    expect(account).toMatchObject({platformUserId: '-987654321', displayName: 'Team', username: null});
    expect(account!.meta).toMatchObject({chatId: '-987654321', type: 'supergroup'});
  });

  it('stores the channel photo as the account avatar on connect', async () => {
    const {fetch, methods} = mockTelegram(withPhoto);
    const {user, workspace} = await factories.createUserWithWorkspace();
    await post(update(issue(workspace.id, user.id)));
    const [account] = await accounts(workspace.id);
    expect(methods()).toEqual(['/botTESTTOKEN/getChat', '/botTESTTOKEN/getFile', '/file/botTESTTOKEN/photos/file_1.jpg']);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(s3.upload).toHaveBeenCalledWith(expect.objectContaining({
      file: Buffer.from('image-bytes'), contentType: 'image/jpeg', workspaceId: workspace.id, filename: expect.stringMatching(/\.jpg$/),
    }));
    expect(account!.avatarUrl).toBe('https://files.example.com/avatar.jpg');
    expect(JSON.stringify(account)).not.toContain('TESTTOKEN');
  });

  it('connects without an avatar when the channel has no photo', async () => {
    mockTelegram(noPhoto);
    const {user, workspace} = await factories.createUserWithWorkspace();
    await post(update(issue(workspace.id, user.id)));
    const [account] = await accounts(workspace.id);
    expect(account).toMatchObject({status: 'CONNECTED', avatarUrl: null});
    expect(s3.upload).not.toHaveBeenCalled();
  });

  it('connects without an avatar when the photo cannot be downloaded or stored', async () => {
    mockTelegram({...withPhoto, file: () => new Response('gone', {status: 404})});
    const {user, workspace} = await factories.createUserWithWorkspace();
    await post(update(issue(workspace.id, user.id)));
    s3.upload.mockRejectedValueOnce(new Error('s3 down'));
    mockTelegram(withPhoto);
    await post(update(issue(workspace.id, user.id), {id: -1002222222222}));
    const rows = await accounts(workspace.id);
    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.status === 'CONNECTED' && row.avatarUrl === null)).toBe(true);
  });

  it('connects without an avatar when storage is not enabled', async () => {
    s3.enabled = false;
    const {fetch} = mockTelegram(withPhoto);
    const {user, workspace} = await factories.createUserWithWorkspace();
    await post(update(issue(workspace.id, user.id)));
    expect((await accounts(workspace.id))[0]).toMatchObject({status: 'CONNECTED', avatarUrl: null});
    expect(fetch).not.toHaveBeenCalled();
  });

  it('links a private channel that has no username', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    await post(update(issue(workspace.id, user.id), {username: undefined}));
    const [account] = await accounts(workspace.id);
    expect(account).toMatchObject({username: null, displayName: 'My Channel'});
    expect((account!.meta as {username: unknown}).username).toBeNull();
  });

  it('names a chat without title or username after its id', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    await post(update(issue(workspace.id, user.id), {title: undefined, username: undefined}));
    expect((await accounts(workspace.id))[0]!.displayName).toBe(`Telegram ${CHAT}`);
  });

  it('connects a second telegram channel alongside the first', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    await channel(workspace.id, '-1009999999999');
    await post(update(issue(workspace.id, user.id)));
    const rows = await accounts(workspace.id);
    expect(rows.map(row => row.platformUserId).sort()).toEqual([CHAT, '-1009999999999'].sort());
  });

  it('reconnects an existing telegram channel', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const old = await channel(workspace.id, CHAT, {status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED', disconnectedAt: new Date()});
    const code = issue(workspace.id, user.id);
    await post(update(code));
    const rows = await accounts(workspace.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({id: old.id, status: 'CONNECTED', errorMessage: null, disconnectedAt: null, username: 'mychannel'});
    expect((await status(user.id, workspace.id, nonceOf(code))).body.data).toEqual({status: 'connected', accountId: old.id, created: false});
  });

  it('keeps the reconnect card on its own chat when a different channel posts the code', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const card = await channel(workspace.id, '-1009999999999');
    const code = issue(workspace.id, user.id, {reconnectId: card.id});
    expect((await post(update(code))).status).toBe(204);
    expect((await status(user.id, workspace.id, nonceOf(code))).body.data).toEqual({status: 'failed', reason: 'wrong_chat'});
    expect(await accounts(workspace.id)).toHaveLength(1);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: card.id}})).platformUserId).toBe('-1009999999999');
    expect(await redis.get(`telegram:connect:${nonceOf(code)}`)).toBeNull();
  });

  it('lets the user retry in the right chat with the same code', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const card = await channel(workspace.id, CHAT);
    const code = issue(workspace.id, user.id, {reconnectId: card.id});
    await post(update(code, {id: -1009999999999}));
    await post(update(code));
    const rows = await accounts(workspace.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({id: card.id, platformUserId: CHAT, username: 'mychannel', status: 'CONNECTED'});
    expect((await status(user.id, workspace.id, nonceOf(code))).body.data).toMatchObject({status: 'connected', created: false});
  });

  it('reconnects the card when its own chat posts the code, keeping its position, schedule and goal', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const card = await channel(workspace.id, CHAT, {position: 3, timezone: 'America/Sao_Paulo', postingGoal: 5, postingSchedule: {days: []}, status: 'TOKEN_EXPIRED'});
    await post(update(issue(workspace.id, user.id, {reconnectId: card.id})));
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: card.id}})).toMatchObject({
      status: 'CONNECTED', position: 3, timezone: 'America/Sao_Paulo', postingGoal: 5, postingSchedule: {days: []}, username: 'mychannel',
    });
    expect(await accounts(workspace.id)).toHaveLength(1);
  });

  it('keeps the earlier avatar of a reconnected card when the new photo cannot be read', async () => {
    mockTelegram(noPhoto);
    const {user, workspace} = await factories.createUserWithWorkspace();
    const card = await channel(workspace.id, CHAT, {avatarUrl: 'https://files.example.com/old.jpg'});
    await post(update(issue(workspace.id, user.id, {reconnectId: card.id})));
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: card.id}})).avatarUrl).toBe('https://files.example.com/old.jpg');
  });

  it('consumes the code once so it cannot be replayed for another chat', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const code = issue(workspace.id, user.id);
    await post(update(code, {id: -1001111111111}));
    await post(update(code, {id: -1002222222222}));
    const rows = await accounts(workspace.id);
    expect(rows.map(row => row.platformUserId)).toEqual(['-1001111111111']);
  });

  it('rejects the webhook without the secret token', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const body = update(issue(workspace.id, user.id));
    expect((await post(body, null)).status).toBe(403);
    expect((await post(body, 'wrong-secret')).status).toBe(403);
    expect((await post(body, SECRET + 'x')).status).toBe(403);
    expect((await post(body, '')).status).toBe(403);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('rejects every webhook while no secret is configured, even an empty one', async () => {
    stubEnv({TELEGRAM_WEBHOOK_SECRET: ''});
    const {user, workspace} = await factories.createUserWithWorkspace();
    expect((await post(update(issue(workspace.id, user.id)), '')).status).toBe(403);
    expect((await post(update(issue(workspace.id, user.id)), null)).status).toBe(403);
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('ignores the webhook for a tampered or expired code', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const expired = issue(workspace.id, user.id, {expiresAt: new Date(Date.now() - 60_000)});
    const forged = TelegramConnectCode.issue('b'.repeat(64), {workspaceId: workspace.id, userId: user.id, expiresAt: new Date(Date.now() + 60_000)});
    const valid = issue(workspace.id, user.id);
    const tampered = valid.slice(0, -4) + (valid.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    for (const code of [expired, forged, tampered, 'not-a-valid-code', 'a'.repeat(300)]) {
      expect((await post(update(code))).status).toBe(204);
    }
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('ignores updates that are not a /connect command', async () => {
    const {fetch} = mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const code = issue(workspace.id, user.id);
    const bodies = [
      {}, {update_id: 1}, {message: {chat: {id: 1}, text: 'hello'}}, {message: {chat: {id: 1}, text: `connect ${code}`}},
      {message: {chat: {id: 1}, text: '/connect'}}, {message: {text: `/connect ${code}`}}, {message: {chat: 'x', text: `/connect ${code}`}},
      {message: {chat: {id: 'abc'}, text: `/connect ${code}`}}, {message: {chat: {id: 1.5}, text: `/connect ${code}`}},
      {message_reaction_count: {chat: {id: 1}, message_id: 4, reactions: []}}, {channel_post: {chat: {id: 1}, text: 42}},
    ];
    for (const body of bodies) expect((await post(body)).status).toBe(204);
    expect(await accounts(workspace.id)).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(await redis.get(`telegram:connect:${nonceOf(code)}`)).toBeNull();
  });

  it('acknowledges a webhook while the network is disabled without linking anything', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const code = issue(workspace.id, user.id);
    stubEnv({TELEGRAM_ENABLED: 'false'});
    expect((await post(update(code))).status).toBe(204);
    expect(await accounts(workspace.id)).toHaveLength(0);
    expect((await post(update(code), 'wrong')).status).toBe(403);
  });

  it('refuses a body above the limit before reading it', async () => {
    const response = await post({message: {text: 'x'.repeat(300 * 1024)}});
    expect(response.status).toBe(413);
  });

  it('does not link a chat when the administrator who issued the code lost the right to manage channels', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const code = issue(workspace.id, user.id);
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    expect((await post(update(code))).status).toBe(204);
    expect(await accounts(workspace.id)).toHaveLength(0);
    const admin = await factories.createUserWithWorkspace();
    await prisma.membership.create({data: {userId: admin.user.id, workspaceId: workspace.id, role: 'ADMIN'}});
    expect((await status(admin.user.id, workspace.id, nonceOf(code))).body.data).toEqual({status: 'failed', reason: 'forbidden'});
  });

  it('does not link a chat for a workspace the issuer was removed from', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const code = issue(workspace.id, user.id);
    await prisma.membership.deleteMany({where: {userId: user.id, workspaceId: workspace.id}});
    await post(update(code));
    expect(await accounts(workspace.id)).toHaveLength(0);
  });

  it('reports a busy connect instead of letting the webhook fail, and accepts the same code afterwards', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const code = issue(workspace.id, user.id);
    const lock = `social_connect:${workspace.id}:telegram`;
    expect(await redis.set(lock, 'someone', 'PX', 10_000, 'NX')).toBe('OK');
    try {
      expect((await post(update(code))).status).toBe(204);
    } finally {
      await redis.del(lock);
    }
    expect((await status(user.id, workspace.id, nonceOf(code))).body.data).toEqual({status: 'failed', reason: 'busy'});
    expect(await accounts(workspace.id)).toHaveLength(0);
    expect((await post(update(code))).status).toBe(204);
    expect(await accounts(workspace.id)).toHaveLength(1);
    expect(await redis.get(lock)).toBeNull();
  });

  it('answers 204 and reports a failure when saving fails, logging nothing but the error name', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const code = issue(workspace.id, user.id);
    const warn = vi.spyOn(signale, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(appPrisma, '$transaction').mockRejectedValueOnce(new Error(`boom ${code} TESTTOKEN ${SECRET}`));
    expect((await post(update(code))).status).toBe(204);
    expect((await status(user.id, workspace.id, nonceOf(code))).body.data).toEqual({status: 'failed', reason: 'error'});
    const printed = JSON.stringify([...warn.mock.calls, ...log.mock.calls]);
    for (const secret of [code, 'TESTTOKEN', SECRET]) expect(printed).not.toContain(secret);
    expect(await redis.get(`social_connect:${workspace.id}:telegram`)).toBeNull();
  });
});

describe('Telegram connection status', () => {
  it('reports the account id and created flag for the nonce of a connect', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {code, nonce} = await begin(user.id, workspace.id);
    expect((await status(user.id, workspace.id, nonce)).body.data).toEqual({status: 'waiting'});
    await post(update(code));
    const [account] = await accounts(workspace.id);
    const response = await status(user.id, workspace.id, nonce);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.data).toEqual({status: 'connected', accountId: account!.id, created: true});
  });

  it('does not report a connection for a tampered or already used code', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    await post(update('not-a-valid-code'));
    const {code, nonce} = await begin(user.id, workspace.id);
    await post(update(code.slice(0, -3) + 'abc'));
    expect((await status(user.id, workspace.id, nonce)).body.data).toEqual({status: 'waiting'});
    expect((await status(user.id, workspace.id, 'abcdef0123456789')).body.data).toEqual({status: 'waiting'});
  });

  it('keeps a result to the workspace that asked and to its administrators', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();
    const {code, nonce} = await begin(user.id, workspace.id);
    await post(update(code));
    expect((await status(other.user.id, other.workspace.id, nonce)).body.data).toEqual({status: 'waiting'});
    expect((await status(other.user.id, workspace.id, nonce)).status).toBe(404);
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    expect((await status(user.id, workspace.id, nonce)).status).toBe(403);
  });

  it('refuses a nonce that is not one this install issues', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    for (const nonce of ['short', 'ABCDEF0123456789', '../etc/passwd', 'a'.repeat(17)]) {
      expect((await status(user.id, workspace.id, encodeURIComponent(nonce))).status).toBe(404);
    }
  });
});

describe('Telegram channel health', () => {
  const verify = async (answer: () => Response, extra: object = {}) => {
    const {workspace} = await factories.createUserWithWorkspace();
    const row = await channel(workspace.id, CHAT, {lastVerifiedAt: null, ...extra});
    const mocks = mockTelegram({getChat: answer});
    await runSocialAccountMaintenance(null);
    return {row, mocks, fresh: () => prisma.socialAccount.findUniqueOrThrow({where: {id: row.id}})};
  };

  it('verifies a connected telegram account via getChat', async () => {
    const {mocks, fresh} = await verify(() => Response.json({ok: true, result: {id: Number(CHAT)}}));
    expect((await fresh()).lastVerifiedAt).not.toBeNull();
    expect((await fresh()).status).toBe('CONNECTED');
    expect(mocks.calls[0]!.url.searchParams.get('chat_id')).toBe(CHAT);
  });

  it('throws TokenExpiredException when getChat reports the chat is no longer reachable', async () => {
    for (const code of [400, 403]) {
      const {mocks, fresh} = await verify(() => Response.json({ok: false, description: 'chat not found'}, {status: code}));
      expect(await fresh()).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'TOKEN_REJECTED'});
      // One bot token is shared by every channel: a confirmed rejection is never asked twice.
      expect(mocks.fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('throws PlatformUnavailableException when getChat fails transiently', async () => {
    for (const code of [500, 502, 429]) {
      const {fresh} = await verify(() => Response.json({ok: false, description: 'Internal Server Error'}, {status: code}));
      expect(await fresh()).toMatchObject({status: 'CONNECTED', lastVerifiedAt: null});
    }
    const {workspace} = await factories.createUserWithWorkspace();
    const row = await channel(workspace.id, '-1007777777777', {lastVerifiedAt: null});
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await runSocialAccountMaintenance(null);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: row.id}})).status).toBe('CONNECTED');
  });

  it('throws PlatformUnavailableException, not TokenExpiredException, when the shared bot token is rejected', async () => {
    const {fresh} = await verify(() => Response.json({ok: false, description: 'Unauthorized'}, {status: 401}));
    expect(await fresh()).toMatchObject({status: 'CONNECTED', errorMessage: null});
  });

  it('does not ask again for a channel verified within a day, and never for one that is lost or disconnected', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    await channel(workspace.id, '-1001', {lastVerifiedAt: new Date()});
    await channel(workspace.id, '-1002', {status: 'TOKEN_EXPIRED'});
    await channel(workspace.id, '-1003', {status: 'DISCONNECTED'});
    const {fetch} = mockTelegram();
    await runSocialAccountMaintenance(null);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('asks again once a day has passed, using the chat id kept with the channel', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const row = await channel(workspace.id, '-1004', {lastVerifiedAt: new Date(Date.now() - 25 * 3_600_000), meta: {chatId: '-1004'}});
    const {calls} = mockTelegram({getChat: () => Response.json({ok: true, result: {}})});
    await runSocialAccountMaintenance(null);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get('chat_id')).toBe('-1004');
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: row.id}})).lastVerifiedAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('does nothing for Telegram when the network is disabled or unconfigured', async () => {
    for (const env of [{TELEGRAM_ENABLED: 'false'}, {TELEGRAM_BOT_TOKEN: ''}, {TELEGRAM_WEBHOOK_SECRET: ''}]) {
      stubEnv(env);
      const {workspace} = await factories.createUserWithWorkspace();
      const row = await channel(workspace.id, CHAT, {lastVerifiedAt: null});
      const {fetch} = mockTelegram();
      await runSocialAccountMaintenance(null);
      expect(fetch).not.toHaveBeenCalled();
      expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: row.id}})).lastVerifiedAt).toBeNull();
    }
  });
});

describe('Telegram webhook registration', () => {
  it('registers the webhook through the setWebhook method', async () => {
    const seen: unknown[] = [];
    const {calls} = mockTelegram({setWebhook: body => { seen.push(body); return Response.json({ok: true, result: true}); }});
    const url = await TelegramConnection.registerWebhook(telegramConfig());
    expect(url).toBe('https://api.example.com/webhooks/incoming/telegram');
    expect(calls[0]!.init?.method).toBe('POST');
    expect(seen[0]).toEqual({url, secret_token: SECRET, allowed_updates: ['message', 'channel_post']});
  });

  it('reports a registration Telegram refused, without echoing the token or the secret', async () => {
    mockTelegram({setWebhook: () => Response.json({ok: false, description: `bad ${SECRET} TESTTOKEN`}, {status: 401})});
    const error = await TelegramConnection.registerWebhook(telegramConfig()).catch((caught: Error) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('401');
    for (const secret of [SECRET, 'TESTTOKEN']) expect((error as Error).message).not.toContain(secret);
  });

  it('refuses to register without the token, the secret, the key or the API address', async () => {
    for (const env of [{TELEGRAM_BOT_TOKEN: ''}, {TELEGRAM_WEBHOOK_SECRET: ''}, {SOCIAL_TOKEN_ENCRYPTION_KEY: ''}, {API_URI: ''}, {TELEGRAM_ENABLED: 'false'}]) {
      stubEnv(env);
      const {fetch} = mockTelegram();
      await expect(TelegramConnection.registerWebhook(telegramConfig())).rejects.toThrow();
      expect(fetch).not.toHaveBeenCalled();
    }
  });
});

describe('Telegram connection guards', () => {
  it('every connect route points at an action: start, status and webhook respond', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {nonce} = await begin(user.id, workspace.id);
    expect((await status(user.id, workspace.id, nonce)).status).toBe(200);
    expect((await post({})).status).toBe(204);
  });

  it('requires a session for the start and the status', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    expect((await request(app).post(`${base(workspace.id)}/connect`).send({})).status).toBe(401);
    expect((await request(app).get(`${base(workspace.id)}/connections/abcdef0123456789`)).status).toBe(401);
  });

  it('refuses to start for a member without management rights', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    expect((await request(app).post(`${base(workspace.id)}/connect`).set('Cookie', cookie(user.id)).send({})).status).toBe(403);
  });

  it('refuses a user outside the workspace', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const outsider = await factories.createUserWithWorkspace();
    expect((await request(app).post(`${base(workspace.id)}/connect`).set('Cookie', cookie(outsider.user.id)).send({})).status).toBe(404);
  });

  it('allows a workspace administrator who is not the owner to start and connect', async () => {
    mockTelegram();
    const {workspace} = await factories.createUserWithWorkspace();
    const admin = await factories.createUser();
    await prisma.membership.create({data: {userId: admin.id, workspaceId: workspace.id, role: 'ADMIN'}});
    const {code, nonce} = await begin(admin.id, workspace.id);
    await post(update(code));
    expect((await status(admin.id, workspace.id, nonce)).body.data).toMatchObject({status: 'connected', created: true});
  });

  it.each(['TELEGRAM_ENABLED', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'SOCIAL_TOKEN_ENCRYPTION_KEY'])('refuses to start a disabled or unconfigured network even for the owner: %s', async name => {
    stubEnv({[name]: name === 'TELEGRAM_ENABLED' ? 'false' : ''});
    const {user, workspace} = await factories.createUserWithWorkspace();
    expect((await request(app).post(`${base(workspace.id)}/connect`).set('Cookie', cookie(user.id)).send({})).status).toBe(404);
    expect((await status(user.id, workspace.id, 'abcdef0123456789')).status).toBe(404);
  });

  it('the confirmation of a connection does not exist for a network connected through a bot', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const endpoint = `${base(workspace.id)}/connections/abcdef0123456789`;
    expect((await request(app).post(endpoint).set('Cookie', cookie(user.id)).send({identities: ['1']})).status).toBe(404);
    expect((await request(app).get(`${base(workspace.id)}/callback`).set('Cookie', cookie(user.id))).status).toBe(404);
  });
});

describe('Telegram channels in the list', () => {
  it('lists a Telegram channel and disconnects it, then reconnects the same card', async () => {
    mockTelegram();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const card = await channel(workspace.id, CHAT, {avatarUrl: 'https://files.example.com/a.jpg', lastVerifiedAt: new Date()});
    const list = await request(app).get(`/workspaces/${workspace.id}/social-channels`).set('Cookie', cookie(user.id));
    expect(list.body.data).toEqual([expect.objectContaining({
      id: card.id, platform: 'TELEGRAM', platformUserId: CHAT, status: 'CONNECTED', tokenExpiresAt: null, webhookSubscribed: false,
      capabilities: {refresh: false, webhooks: false, publish: true, insights: false},
    })]);
    expect(JSON.stringify(list.body)).not.toContain('TESTTOKEN');
    expect((await request(app).delete(`/workspaces/${workspace.id}/social-channels/${card.id}`).set('Cookie', cookie(user.id))).status).toBe(204);
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: card.id}})).toMatchObject({status: 'DISCONNECTED', accessToken: null, errorMessage: null});
    const {code} = await begin(user.id, workspace.id, {accountId: card.id});
    await post(update(code));
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: card.id}})).toMatchObject({status: 'CONNECTED', disconnectedAt: null});
    expect(await accounts(workspace.id)).toHaveLength(1);
  });
});
