import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {redis} from '../../database/redis.js';
import {HttpException} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {decryptSocialToken, encryptSocialToken} from '../../services/social/socialTokenCrypto.js';
import {SocialChannels} from '../SocialChannels.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new SocialChannels()]);
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const status = error instanceof HttpException ? error.code : 500;
      res.status(status).json({success: false, error: {message: error instanceof Error ? error.message : '', details: error instanceof HttpException ? error.details : undefined}});
    });
  }
  get handler() { return this.app; }
}

const app = new TestServer().handler;
const prisma = getPrismaClient();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const KEY = 'a'.repeat(64);
const API = 'https://api.pinterest.com';
const MESSAGES = {
  reconnect: 'Pinterest did not allow this. Reconnect your Pinterest account and try again.',
  rateLimited: 'Pinterest is receiving too many requests. Try again in a minute.',
  failed: 'Pinterest could not complete this request. Try again.',
};

type Call = {url: URL; init?: RequestInit};
function mockPinterest(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push({url, init});
    if (url.origin !== API) throw new Error(`Unexpected host: ${url.hostname}`);
    return handler(url, init);
  });
  vi.stubGlobal('fetch', fetch);
  return {fetch, calls};
}

async function channel(overrides: Record<string, unknown> = {}) {
  const {user, workspace} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({data: {
    workspaceId: workspace.id, platform: 'PINTEREST', platformUserId: 'pin-1', username: 'trypostit',
    accessToken: encryptSocialToken('pinterest-token', KEY), refreshToken: encryptSocialToken('pinterest-refresh', KEY),
    tokenExpiresAt: new Date(Date.now() + 20 * 86_400_000), scopes: ['boards:read', 'boards:write', 'pins:write'], ...overrides,
  }});
  return {user, workspace, account};
}

const boardsPath = (workspaceId: string, accountId: string) => `/workspaces/${workspaceId}/social-channels/${accountId}/pinterest/boards`;
const list = (workspaceId: string, accountId: string, userId: string, query = '') => request(app).get(boardsPath(workspaceId, accountId) + query).set('Cookie', cookie(userId));
const create = (workspaceId: string, accountId: string, userId: string, body: unknown) => request(app).post(boardsPath(workspaceId, accountId)).set('Cookie', cookie(userId)).send(body as object);

beforeEach(() => {
  vi.stubEnv('PINTEREST_ENABLED', 'true');
  vi.stubEnv('PINTEREST_CLIENT_ID', 'pinclient123');
  vi.stubEnv('PINTEREST_CLIENT_SECRET', 'pinterest-secret');
  vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', KEY);
  vi.stubEnv('API_URI', 'https://api.example.com');
  vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('Pinterest board creation', () => {
  it('creates a board through the pinterest api and returns it', async () => {
    const {user, workspace, account} = await channel();
    const mocked = mockPinterest(() => Response.json({id: '549755885175', name: 'Summer recipes', privacy: 'PUBLIC', media: {image_cover_url: null}}, {status: 201}));
    const response = await create(workspace.id, account.id, user.id, {name: '  Summer recipes  '});
    expect(response.status).toBe(201);
    expect(response.body).toEqual({success: true, data: {id: '549755885175', name: 'Summer recipes', coverUrl: null}});
    const [call] = mocked.calls;
    expect(call!.url.href).toBe(`${API}/v5/boards`);
    expect(call!.init?.method).toBe('POST');
    expect((call!.init!.headers as Record<string, string>).Authorization).toBe('Bearer pinterest-token');
    expect(JSON.parse(String(call!.init!.body))).toEqual({name: 'Summer recipes'});
  });

  it.each([
    ['missing', undefined], ['blank', '   '], ['too long', 'a'.repeat(51)], ['not a string', ['a']],
  ])('validates the board name: %s', async (_name, name) => {
    const {user, workspace, account} = await channel();
    const mocked = mockPinterest(() => Response.json({}));
    const response = await create(workspace.id, account.id, user.id, name === undefined ? {} : {name});
    expect(response.status).toBe(422);
    expect(response.body.error.message).toBe('Enter a board name of up to 50 characters.');
    expect(mocked.fetch).not.toHaveBeenCalled();
  });

  it('accepts a name of exactly fifty characters', async () => {
    const {user, workspace, account} = await channel();
    mockPinterest(() => Response.json({id: '1', name: 'a'.repeat(50)}, {status: 201}));
    expect((await create(workspace.id, account.id, user.id, {name: 'a'.repeat(50)})).status).toBe(201);
  });

  it('asks to reconnect when pinterest refuses the board write', async () => {
    const {user, workspace, account} = await channel();
    mockPinterest(() => Response.json({code: 3, message: 'Not authorized to access the board.'}, {status: 403}));
    const response = await create(workspace.id, account.id, user.id, {name: 'Ideas'});
    expect(response.status).toBe(422);
    expect(response.body.error.message).toBe(MESSAGES.reconnect);
    expect(response.body.error.details.errors).toEqual([expect.objectContaining({field: 'name', message: MESSAGES.reconnect})]);
  });

  it('asks to reconnect when the pinterest token is dead', async () => {
    const {user, workspace, account} = await channel();
    mockPinterest(() => Response.json({code: 2, message: 'Authentication failed.'}, {status: 401}));
    const response = await create(workspace.id, account.id, user.id, {name: 'Ideas'});
    expect(response.status).toBe(422);
    expect(response.body.error.message).toBe(MESSAGES.reconnect);
  });

  it.each([
    ['rate limited', 429, MESSAGES.rateLimited], ['server error', 500, MESSAGES.failed], ['bad request', 400, MESSAGES.failed],
  ])('reports a pinterest rate limit and other failures: %s', async (_name, status, message) => {
    const {user, workspace, account} = await channel();
    mockPinterest(() => Response.json({code: 8, message: 'Failed'}, {status}));
    const response = await create(workspace.id, account.id, user.id, {name: 'Ideas'});
    expect(response.status).toBe(422);
    expect(response.body.error.message).toBe(message);
  });

  it('reports a network failure as a failed request', async () => {
    const {user, workspace, account} = await channel();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    expect((await create(workspace.id, account.id, user.id, {name: 'Ideas'})).body.error.message).toBe(MESSAGES.failed);
  });

  it('hides an account from another workspace', async () => {
    const {user, workspace} = await channel();
    const foreign = await channel();
    const mocked = mockPinterest(() => Response.json({}));
    expect((await create(workspace.id, foreign.account.id, user.id, {name: 'Ideas'})).status).toBe(404);
    expect((await list(workspace.id, foreign.account.id, user.id)).status).toBe(404);
    expect(mocked.fetch).not.toHaveBeenCalled();
  });

  it('rejects a social account that is not pinterest', async () => {
    const {user, workspace} = await channel();
    const other = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: 't1', accessToken: encryptSocialToken('x', KEY)}});
    const mocked = mockPinterest(() => Response.json({}));
    expect((await create(workspace.id, other.id, user.id, {name: 'Ideas'})).status).toBe(404);
    expect((await list(workspace.id, other.id, user.id)).status).toBe(404);
    expect(mocked.fetch).not.toHaveBeenCalled();
  });

  it('refuses a user outside the workspace and a guest, without calling pinterest', async () => {
    const {workspace, account} = await channel();
    const outsider = await factories.createUserWithWorkspace();
    const mocked = mockPinterest(() => Response.json({}));
    expect((await create(workspace.id, account.id, outsider.user.id, {name: 'Ideas'})).status).toBe(404);
    expect((await list(workspace.id, account.id, outsider.user.id)).status).toBe(404);
    expect((await request(app).get(boardsPath(workspace.id, account.id))).status).toBe(401);
    expect((await request(app).post(boardsPath(workspace.id, account.id)).send({name: 'Ideas'})).status).toBe(401);
    expect(mocked.fetch).not.toHaveBeenCalled();
  });

  it('a member can create and list boards', async () => {
    const {user, workspace, account} = await channel();
    await prisma.membership.updateMany({where: {userId: user.id, workspaceId: workspace.id}, data: {role: 'MEMBER'}});
    mockPinterest(url => url.pathname === '/v5/boards' ? Response.json({items: []}) : Response.json({}));
    expect((await list(workspace.id, account.id, user.id)).status).toBe(200);
    mockPinterest(() => Response.json({id: '1', name: 'Ideas'}, {status: 201}));
    const response = await create(workspace.id, account.id, user.id, {name: 'Ideas'});
    expect(response.status).toBe(201);
    expect(response.body.data.id).toBe('1');
  });

  it('creating a board refreshes the cached boards', async () => {
    const {user, workspace, account} = await channel();
    let boards = [{id: 'b1', name: 'First'}];
    const mocked = mockPinterest((_url, init) => init?.method === 'POST'
      ? Response.json({id: 'b2', name: 'Second'}, {status: 201})
      : Response.json({items: boards}));
    expect((await list(workspace.id, account.id, user.id)).body.data.boards).toHaveLength(1);
    boards = [...boards, {id: 'b2', name: 'Second'}];
    expect((await list(workspace.id, account.id, user.id)).body.data.boards).toHaveLength(1);
    await create(workspace.id, account.id, user.id, {name: 'Second'});
    expect((await list(workspace.id, account.id, user.id)).body.data.boards.map((board: {id: string}) => board.id)).toEqual(['b1', 'b2']);
    expect(mocked.calls.filter(call => call.init?.method !== 'POST')).toHaveLength(2);
  });
});

describe('Pinterest board listing', () => {
  it('refreshes the board list with covers', async () => {
    const {user, workspace, account} = await channel();
    mockPinterest(() => Response.json({items: [
      {id: 'board_1', name: 'Disney', media: {image_cover_url: 'https://i.pinimg.com/400x300/cover.jpg'}},
      {id: 'board_2', name: 'Social'},
    ]}));
    const response = await list(workspace.id, account.id, user.id, '?refresh=true');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({success: true, data: {boards: [
      {id: 'board_1', name: 'Disney', coverUrl: 'https://i.pinimg.com/400x300/cover.jpg'},
      {id: 'board_2', name: 'Social', coverUrl: null},
    ], truncated: false}});
  });

  it('returns an empty boards list when pinterest has none', async () => {
    const {user, workspace, account} = await channel();
    mockPinterest(() => Response.json({items: []}));
    expect((await list(workspace.id, account.id, user.id)).body.data).toEqual({boards: [], truncated: false});
  });

  it('follows the bookmark pages with a hundred boards per page and stringifies ids', async () => {
    const {user, workspace, account} = await channel();
    const mocked = mockPinterest(url => url.searchParams.get('bookmark') === 'next'
      ? Response.json({items: [{id: 3, name: 'Third'}, {name: 'No id'}]})
      : Response.json({items: [{id: '1', name: 'First'}, {id: 2, name: 'Second'}], bookmark: 'next'}));
    const response = await list(workspace.id, account.id, user.id);
    expect(response.body.data.boards.map((board: {id: string}) => board.id)).toEqual(['1', '2', '3']);
    expect(mocked.calls.map(call => [call.url.searchParams.get('page_size'), call.url.searchParams.get('bookmark')])).toEqual([['100', null], ['100', 'next']]);
  });

  it('stops and reports truncation when pinterest repeats a bookmark', async () => {
    const {user, workspace, account} = await channel();
    const mocked = mockPinterest(() => Response.json({items: [{id: '1', name: 'First'}], bookmark: 'same'}));
    const response = await list(workspace.id, account.id, user.id);
    expect(response.body.data.truncated).toBe(true);
    expect(mocked.calls).toHaveLength(2);
  });

  it('keeps the list five minutes and reads it again on refresh', async () => {
    const {user, workspace, account} = await channel();
    const mocked = mockPinterest(() => Response.json({items: [{id: '1', name: 'First'}]}));
    await list(workspace.id, account.id, user.id);
    await list(workspace.id, account.id, user.id);
    expect(mocked.fetch).toHaveBeenCalledTimes(1);
    expect(await redis.ttl(`pinterest:boards:${account.id}`)).toBeGreaterThan(290);
    await list(workspace.id, account.id, user.id, '?refresh=true');
    expect(mocked.fetch).toHaveBeenCalledTimes(2);
  });

  it('reports a failed refresh on the boards field', async () => {
    const {user, workspace, account} = await channel();
    mockPinterest(() => Response.json({code: 8, message: 'Failed'}, {status: 503}));
    const response = await list(workspace.id, account.id, user.id, '?refresh=true');
    expect(response.status).toBe(422);
    expect(response.body.error.message).toBe(MESSAGES.failed);
    expect(response.body.error.details.errors).toEqual([expect.objectContaining({field: 'boards'})]);
  });

  it.each([
    ['expired token', 401, MESSAGES.reconnect], ['unavailable', 502, MESSAGES.failed], ['rate limit', 429, MESSAGES.rateLimited], ['forbidden', 403, MESSAGES.reconnect],
  ])('maps a pinterest %s on listing to the same message as on creation', async (_name, status, message) => {
    const {user, workspace, account} = await channel();
    mockPinterest(() => Response.json({message: 'no'}, {status}));
    expect((await list(workspace.id, account.id, user.id)).body.error.message).toBe(message);
  });

  it('renews an ended token before reading, and asks to reconnect when it cannot', async () => {
    const {user, workspace, account} = await channel({tokenExpiresAt: new Date(Date.now() - 1000)});
    const mocked = mockPinterest(url => url.pathname === '/v5/oauth/token'
      ? Response.json({access_token: 'pinterest-new', refresh_token: 'pinterest-new-refresh', expires_in: 2592000})
      : Response.json({items: []}));
    expect((await list(workspace.id, account.id, user.id)).status).toBe(200);
    expect(mocked.calls.map(call => call.url.pathname)).toEqual(['/v5/oauth/token', '/v5/boards']);
    expect((mocked.calls[1]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer pinterest-new');
    const stored = await prisma.socialAccount.findUniqueOrThrow({where: {id: account.id}});
    expect(decryptSocialToken(stored.accessToken!, KEY)).toBe('pinterest-new');

    const dead = await channel({tokenExpiresAt: new Date(Date.now() - 1000)});
    mockPinterest(() => Response.json({error: 'invalid_grant'}, {status: 400}));
    expect((await list(dead.workspace.id, dead.account.id, dead.user.id)).body.error.message).toBe(MESSAGES.reconnect);
  });

  it('asks to reconnect without calling pinterest for a channel that is not connected', async () => {
    const {user, workspace, account} = await channel({status: 'DISCONNECTED', accessToken: null, refreshToken: null});
    const mocked = mockPinterest(() => Response.json({}));
    expect((await list(workspace.id, account.id, user.id)).body.error.message).toBe(MESSAGES.reconnect);
    expect((await create(workspace.id, account.id, user.id, {name: 'Ideas'})).body.error.message).toBe(MESSAGES.reconnect);
    expect(mocked.fetch).not.toHaveBeenCalled();
  });

  it('is unavailable when the network is switched off, and disconnecting forgets the cached boards', async () => {
    const {user, workspace, account} = await channel();
    mockPinterest(() => Response.json({items: [{id: '1', name: 'First'}]}));
    await list(workspace.id, account.id, user.id);
    expect(await redis.get(`pinterest:boards:${account.id}`)).not.toBeNull();
    vi.stubEnv('PINTEREST_ENABLED', 'false');
    expect((await list(workspace.id, account.id, user.id)).status).toBe(404);
    vi.stubEnv('PINTEREST_ENABLED', 'true');
    expect((await request(app).delete(`/workspaces/${workspace.id}/social-channels/${account.id}`).set('Cookie', cookie(user.id))).status).toBe(204);
    expect(await redis.get(`pinterest:boards:${account.id}`)).toBeNull();
  });
});
