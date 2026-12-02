import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {HttpException} from '../../exceptions/index.js';
import {jwt} from '../../middleware/auth.js';
import {encryptSocialToken} from '../../services/social/socialTokenCrypto.js';
import {SocialChannels} from '../SocialChannels.js';

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers([new SocialChannels()]);
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const status = error instanceof HttpException ? error.code : 500;
      res.status(status).json({success: false, error: {message: error instanceof Error ? error.message : ''}});
    });
  }
  get handler() { return this.app; }
}

const app = new TestServer().handler;
const prisma = getPrismaClient();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const KEY = 'a'.repeat(64);
const API = 'https://open.tiktokapis.com';
const MESSAGES = {limit: 'TikTok posting limit reached; scheduled posts will retry automatically.', unavailable: "TikTok didn't answer. Try again in a moment."};
const INFO = {creator_nickname: 'Paulo', creator_username: 'paulo', creator_avatar_url: 'https://cdn.tiktok.com/avatar.jpg', privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'], comment_disabled: false, duet_disabled: true, stitch_disabled: true, max_video_post_duration_sec: 600};

function mockTikTok(handler: () => Response | Promise<Response>) {
  const fetch = vi.fn(async (input: URL | string) => {
    const url = new URL(input);
    if (url.origin !== API) throw new Error(`Unexpected host: ${url.hostname}`);
    return handler();
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

async function channel(overrides: Record<string, unknown> = {}) {
  const {user, workspace} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({data: {
    workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: `tt-${Math.random()}`, username: 'paulo',
    accessToken: encryptSocialToken('tiktok-token', KEY), refreshToken: encryptSocialToken('tiktok-refresh', KEY),
    tokenExpiresAt: new Date(Date.now() + 86_400_000), scopes: ['video.publish'], ...overrides,
  } as never});
  return {user, workspace, account};
}

const read = (workspaceId: string, accountId: string, userId: string) => request(app).get(`/workspaces/${workspaceId}/social-channels/${accountId}/tiktok-creator-info`).set('Cookie', cookie(userId));

beforeEach(() => {
  vi.stubEnv('TIKTOK_CLIENT_ID', 'tiktokclient');
  vi.stubEnv('TIKTOK_CLIENT_SECRET', 'tiktok-secret');
  vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', KEY);
  vi.stubEnv('API_URI', 'https://api.example.com');
  vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

// Ported from TryPost: tests/Feature/Parity/TikTokCreatorInfoParityTest.php (the route the composer reads; the API and MCP surfaces are stage 6).
describe('the creator info route', () => {
  it('answers the info and that the creator can post, with one call to TikTok however often it is read', async () => {
    const {user, workspace, account} = await channel();
    const fetch = mockTikTok(() => Response.json({data: INFO}));
    const first = await read(workspace.id, account.id, user.id);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({success: true, data: {can_post: true, ...INFO}});
    expect((await read(workspace.id, account.id, user.id)).body).toEqual(first.body);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('answers can_post false for a creator TikTok bans from posting', async () => {
    const {user, workspace, account} = await channel();
    mockTikTok(() => Response.json({error: {code: 'spam_risk_user_banned_from_posting', message: 'Banned'}}, {status: 403}));
    const response = await read(workspace.id, account.id, user.id);
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({can_post: false, privacy_level_options: []});
  });

  it.each([
    ['daily post cap', 'spam_risk_too_many_posts', 403],
    ['active user quota', 'reached_active_user_cap', 403],
    ['rate limit', 'rate_limit_exceeded', 429],
  ])('answers 429 on a TikTok limit (%s), never can_post false, and does not keep it', async (_name, code, status) => {
    const {user, workspace, account} = await channel();
    const fetch = mockTikTok(() => Response.json({error: {code, message: 'Limit'}}, {status}));
    const response = await read(workspace.id, account.id, user.id);
    expect(response.status).toBe(429);
    expect(response.headers['retry-after']).toBeUndefined();
    expect(response.body.error.message).toBe(MESSAGES.limit);
    expect(JSON.stringify(response.body)).not.toContain('can_post');
    await read(workspace.id, account.id, user.id);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('sends Retry-After when TikTok says when the limit lifts', async () => {
    const {user, workspace, account} = await channel();
    mockTikTok(() => Response.json({error: {code: 'rate_limit_exceeded'}}, {status: 429, headers: {'Retry-After': '120'}}));
    const response = await read(workspace.id, account.id, user.id);
    expect(response.status).toBe(429);
    expect(Number(response.headers['retry-after'])).toBeGreaterThanOrEqual(119);
  });

  it('answers 502 for a TikTok that fails, and does not keep it', async () => {
    const {user, workspace, account} = await channel();
    const fetch = mockTikTok(() => Response.json({error: {code: 'internal_error'}}, {status: 500}));
    const response = await read(workspace.id, account.id, user.id);
    expect(response.status).toBe(502);
    expect(response.body.error.message).toBe(MESSAGES.unavailable);
    await read(workspace.id, account.id, user.id);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('answers 503 for a TikTok that times out', async () => {
    const {user, workspace, account} = await channel();
    mockTikTok(() => Promise.reject(new TypeError('The operation was aborted due to timeout')));
    const response = await read(workspace.id, account.id, user.id);
    expect(response.status).toBe(503);
    expect(response.body.error.message).toBe(MESSAGES.unavailable);
  });

  it('refuses an account that is not TikTok, without calling TikTok', async () => {
    const {user, workspace} = await channel();
    const pinterest = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'PINTEREST', platformUserId: `pin-${Math.random()}`, accessToken: 'enc'} as never});
    const fetch = mockTikTok(() => Response.json({data: INFO}));
    expect((await read(workspace.id, pinterest.id, user.id)).status).toBe(422);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not find a TikTok account of another workspace, and asks for a login', async () => {
    const {user, workspace} = await channel();
    const foreign = await channel();
    const fetch = mockTikTok(() => Response.json({data: INFO}));
    expect((await read(workspace.id, foreign.account.id, user.id)).status).toBe(404);
    expect((await request(app).get(`/workspaces/${workspace.id}/social-channels/${foreign.account.id}/tiktok-creator-info`)).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });
});
