import {Controller, Delete, Get, Middleware, Post, Put} from '@overnightjs/core';
import type {InstagramWorkflowMediaPage, SocialChannelConnectResponse} from '@plunk/types';
import type {NextFunction, Request, Response} from 'express';
import {z} from 'zod';

import {instagramLoginMethods, loadInstagramConfig} from '../app/instagramConfig.js';
import {prisma} from '../database/prisma.js';
import {BadRequest, ErrorCode, HttpException, NotFound, ValidationError} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {FacebookConnection, facebookConfig} from '../services/social/FacebookConnection.js';
import {InstagramAdapter, instagramAdapterForAccount} from '../services/social/InstagramAdapter.js';
import {hasUsableInstagramToken} from '../services/social/InstagramAutomationOwnership.js';
import {InstagramConnectionSelection} from '../services/social/InstagramConnectionSelection.js';
import {InstagramFacebookOAuth} from '../services/social/InstagramFacebookOAuth.js';
import {InstagramOAuthState} from '../services/social/InstagramOAuthState.js';
import {ChannelSettings} from '../services/social/ChannelSettings.js';
import {SocialAccountService} from '../services/social/SocialAccountService.js';
import {PinterestConnection, pinterestConfig} from '../services/social/PinterestConnection.js';
import {PinterestBoards} from '../services/social/PinterestBoards.js';
import {TelegramConnection, telegramConfig} from '../services/social/TelegramConnection.js';
import {ThreadsConnection, threadsConfig} from '../services/social/ThreadsConnection.js';
import {TikTokConnection, tiktokConfig} from '../services/social/TikTokConnection.js';
import {TikTokCreatorInfoError, TikTokCreatorInfoService} from '../services/social/TikTokCreatorInfo.js';
import {YouTubeConnection, youtubeConfig} from '../services/social/YouTubeConnection.js';
import {decryptSocialToken} from '../services/social/socialTokenCrypto.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const connectBody = z.object({
  accountId: z.string().min(1).max(64).optional(),
  method: z.enum(['INSTAGRAM', 'UNIFIED']).optional(),
  switchAccount: z.boolean().optional(),
}).strict();
const finishBody = z.object({identities: z.array(z.string().trim().min(1).max(255)).min(1).max(2700)}).strict();
/** Pinterest caps board names at 50 characters. */
const boardBody = z.object({name: z.string().trim().min(1).max(50)}).strict();
/** The one field a Telegram connect takes: the card being reconnected. */
const telegramConnectBody = z.object({accountId: z.string().trim().min(1).max(255).optional()}).strict();
const settingsBody = z.object({timezone: z.unknown(), postingGoal: z.unknown(), postingSchedule: z.unknown()}).strict();
const generateBody = z.object({mode: z.enum(['goal', 'recommended']), goal: z.unknown().optional()}).strict();
const copyBody = z.object({from: z.unknown()}).strict();
const orderBody = z.object({ids: z.array(z.string().trim().min(1).max(64)).max(500)}).strict();
const automationBody = z.object({mode: z.enum(['OFF', 'SHADOW', 'ACTIVE'])}).strict();

/** Role check straight from the database (the cached membership can lag a revoked role by a minute). */
async function requireFreshAdmin(userId: string, workspaceId: string): Promise<void> {
  const membership = await prisma.membership.findUnique({where: {userId_workspaceId: {userId, workspaceId}}});
  if (!membership) {
    throw new HttpException(404, 'Workspace not found or you do not have access');
  }
  if (membership.role !== 'ADMIN' && membership.role !== 'OWNER') {
    throw new HttpException(403, 'Insufficient permissions. Admin or owner access required.');
  }
}

/**
 * Social channel management for the dashboard. Session (JWT cookie) only: API keys are not accepted.
 * Members list; OWNER and ADMIN change.
 */
@Controller('workspaces')
export class SocialChannels {
  @Get(':workspaceId/social-channels')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async list(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    return res.status(200).json({success: true, data: await SocialAccountService.list(workspaceId)});
  }

  @Get(':workspaceId/social-channels/:accountId/media')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async listMedia(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    const config = loadInstagramConfig();
    if (!config) throw new NotFound('Instagram integration');

    const cursor = z.string().min(1).max(2048).optional().safeParse(req.query.after);
    if (!cursor.success) throw new BadRequest('Invalid media cursor');

    const account = await prisma.socialAccount.findFirst({
      where: {id: req.params.accountId as string, workspaceId, platform: 'INSTAGRAM'},
      select: {platformUserId: true, status: true, accessToken: true, tokenExpiresAt: true, metaLogin: true, meta: true},
    });
    if (!account) throw new NotFound('Social channel');
    const adapter = instagramAdapterForAccount(config, account);
    if (!adapter || !account.accessToken || !hasUsableInstagramToken(account)) {
      throw new HttpException(409, 'Instagram connection is unavailable');
    }

    try {
      const token = decryptSocialToken(account.accessToken, config.tokenEncryptionKey);
      const page = await adapter.listMedia(token, account.platformUserId, {after: cursor.data});
      const data: InstagramWorkflowMediaPage = {
        data: page.data.map(({id, caption, timestamp}) => ({id, caption, timestamp})),
        nextCursor: page.nextCursor,
      };
      return res.status(200).json({success: true, data});
    } catch {
      throw new HttpException(502, 'Could not load Instagram posts.');
    }
  }

  @Post(':workspaceId/social-channels/instagram/connect')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async connect(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);

    const parsed = connectBody.safeParse(req.body ?? {});
    if (!parsed.success) throw new BadRequest('Invalid request body');
    const {method, switchAccount} = parsed.data;
    const accountId = parsed.data.accountId ?? null;
    const provider = method ?? 'INSTAGRAM';
    const config = loadInstagramConfig();
    const facebook = provider === 'UNIFIED' ? config?.facebook : undefined;
    const direct = provider === 'INSTAGRAM' && config?.appId ? config : undefined;
    if (!direct && !facebook) {
      if (method && instagramLoginMethods().includes(method)) throw new HttpException(503, 'Instagram is not configured.');
      throw new NotFound('Instagram integration');
    }
    if (accountId && !(await SocialAccountService.exists(workspaceId, accountId))) throw new NotFound('Social channel');

    await InstagramConnectionSelection.discard({userId, workspaceId});
    const redirectUri = (facebook ?? direct)!.redirectUri;
    const state = await InstagramOAuthState.issue(res, {userId, workspaceId, accountId, method, ...(facebook && !facebook.oauthConfigId ? {requestedScopes: new InstagramFacebookOAuth(facebook).requestedScopes()} : {})}, redirectUri.startsWith('https://'));
    const data: SocialChannelConnectResponse = {url: facebook
      ? new InstagramFacebookOAuth(facebook).getAuthorizationUrl(state, switchAccount)
      : new InstagramAdapter(direct!).getAuthorizationUrl(state)};
    return res.status(200).json({success: true, data});
  }

  @Get(':workspaceId/social-channels/instagram/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async connectionOffer(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const data = await InstagramConnectionSelection.view(req.params.ticket as string, {userId, workspaceId});
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Post(':workspaceId/social-channels/instagram/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async finishConnection(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const config = loadInstagramConfig();
    if (!config) throw new NotFound('Instagram integration');
    const parsed = finishBody.safeParse(req.body);
    if (!parsed.success) throw new BadRequest('Invalid Instagram account selection');

    await InstagramConnectionSelection.finish(config, req.params.ticket as string, {userId, workspaceId}, parsed.data.identities);
    return res.json({success: true});
  }

  @Post(':workspaceId/social-channels/facebook/connect')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async connectFacebook(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const parsed = connectBody.safeParse(req.body ?? {});
    if (!parsed.success) throw new BadRequest('Invalid request body');
    const config = facebookConfig();
    if (!config) throw new NotFound('Facebook integration');
    const account = parsed.data.accountId ? await prisma.socialAccount.findFirst({where: {id: parsed.data.accountId, workspaceId, platform: 'FACEBOOK'}}) : null;
    const url = await FacebookConnection.start(res, config, {userId, workspaceId, accountId: account?.id ?? null}, parsed.data.switchAccount);
    return res.json({success: true, data: {url}});
  }

  @Get(':workspaceId/social-channels/facebook/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async facebookOffer(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    if (!facebookConfig()) throw new NotFound('Facebook integration');
    const data = await FacebookConnection.view(req.params.ticket as string, {userId, workspaceId});
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Post(':workspaceId/social-channels/facebook/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async finishFacebook(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const config = facebookConfig();
    if (!config) throw new NotFound('Facebook integration');
    const parsed = finishBody.safeParse(req.body);
    if (!parsed.success) throw new BadRequest('Invalid Facebook page selection');
    await FacebookConnection.finish(config, req.params.ticket as string, {userId, workspaceId}, parsed.data.identities);
    return res.json({success: true});
  }

  @Post(':workspaceId/social-channels/threads/connect')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async connectThreads(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const parsed = connectBody.safeParse(req.body ?? {});
    if (!parsed.success) throw new BadRequest('Invalid request body');
    const config = threadsConfig();
    if (!config) throw new NotFound('Threads integration');
    // Threads offers no account chooser, so switchAccount adds nothing to the consent URL.
    const account = parsed.data.accountId ? await prisma.socialAccount.findFirst({where: {id: parsed.data.accountId, workspaceId, platform: 'THREADS'}}) : null;
    const url = await ThreadsConnection.start(res, config, {userId, workspaceId, accountId: account?.id ?? null});
    return res.json({success: true, data: {url}});
  }

  @Get(':workspaceId/social-channels/threads/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async threadsOffer(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    if (!threadsConfig()) throw new NotFound('Threads integration');
    const data = await ThreadsConnection.view(req.params.ticket as string, {userId, workspaceId});
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Post(':workspaceId/social-channels/threads/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async finishThreads(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const config = threadsConfig();
    if (!config) throw new NotFound('Threads integration');
    const parsed = finishBody.safeParse(req.body);
    if (!parsed.success) throw new BadRequest('Invalid Threads profile selection');
    await ThreadsConnection.finish(config, req.params.ticket as string, {userId, workspaceId}, parsed.data.identities);
    return res.json({success: true});
  }

  @Post(':workspaceId/social-channels/tiktok/connect')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async connectTikTok(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const parsed = connectBody.safeParse(req.body ?? {});
    if (!parsed.success) throw new BadRequest('Invalid request body');
    const config = tiktokConfig();
    if (!config) throw new NotFound('TikTok integration');
    // The consent URL always asks TikTok to show its account chooser, so switchAccount adds nothing to it.
    const account = parsed.data.accountId ? await prisma.socialAccount.findFirst({where: {id: parsed.data.accountId, workspaceId, platform: 'TIKTOK'}}) : null;
    const url = await TikTokConnection.start(res, config, {userId, workspaceId, accountId: account?.id ?? null});
    return res.json({success: true, data: {url}});
  }

  @Get(':workspaceId/social-channels/tiktok/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async tiktokOffer(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    if (!tiktokConfig()) throw new NotFound('TikTok integration');
    const data = await TikTokConnection.view(req.params.ticket as string, {userId, workspaceId});
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Post(':workspaceId/social-channels/tiktok/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async finishTikTok(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const config = tiktokConfig();
    if (!config) throw new NotFound('TikTok integration');
    const parsed = finishBody.safeParse(req.body);
    if (!parsed.success) throw new BadRequest('Invalid TikTok profile selection');
    await TikTokConnection.finish(config, req.params.ticket as string, {userId, workspaceId}, parsed.data.identities);
    return res.json({success: true});
  }

  @Post(':workspaceId/social-channels/youtube/connect')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async connectYouTube(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const parsed = connectBody.safeParse(req.body ?? {});
    if (!parsed.success) throw new BadRequest('Invalid request body');
    const config = youtubeConfig();
    if (!config) throw new NotFound('YouTube integration');
    // The consent URL always asks Google for its account chooser, so switchAccount adds nothing to it.
    const account = parsed.data.accountId ? await prisma.socialAccount.findFirst({where: {id: parsed.data.accountId, workspaceId, platform: 'YOUTUBE'}}) : null;
    const url = await YouTubeConnection.start(res, config, {userId, workspaceId, accountId: account?.id ?? null});
    return res.json({success: true, data: {url}});
  }

  @Get(':workspaceId/social-channels/youtube/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async youtubeOffer(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    if (!youtubeConfig()) throw new NotFound('YouTube integration');
    const data = await YouTubeConnection.view(req.params.ticket as string, {userId, workspaceId});
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Post(':workspaceId/social-channels/youtube/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async finishYouTube(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const config = youtubeConfig();
    if (!config) throw new NotFound('YouTube integration');
    const parsed = finishBody.safeParse(req.body);
    if (!parsed.success) throw new BadRequest('Invalid YouTube channel selection');
    await YouTubeConnection.finish(config, req.params.ticket as string, {userId, workspaceId}, parsed.data.identities);
    return res.json({success: true});
  }

  @Post(':workspaceId/social-channels/telegram/connect')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async connectTelegram(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const parsed = telegramConnectBody.safeParse(req.body ?? {});
    if (!parsed.success) throw new BadRequest('Invalid request body');
    const config = telegramConfig();
    if (!config) throw new NotFound('Telegram integration');
    const data = await TelegramConnection.start(config, {userId, workspaceId, accountId: parsed.data.accountId});
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  /** Where the dialog waiting on a nonce stands: waiting, connected (with the card) or failed (with the reason). */
  @Get(':workspaceId/social-channels/telegram/connections/:nonce')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async telegramStatus(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    await requireFreshAdmin(res.locals.auth.userId, workspaceId);
    if (!telegramConfig()) throw new NotFound('Telegram integration');
    const data = await TelegramConnection.status(workspaceId, req.params.nonce as string);
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Post(':workspaceId/social-channels/pinterest/connect')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async connectPinterest(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const parsed = connectBody.safeParse(req.body ?? {});
    if (!parsed.success) throw new BadRequest('Invalid request body');
    const config = pinterestConfig();
    if (!config) throw new NotFound('Pinterest integration');
    // Pinterest offers no account chooser, so switchAccount adds nothing to the consent URL.
    const account = parsed.data.accountId ? await prisma.socialAccount.findFirst({where: {id: parsed.data.accountId, workspaceId, platform: 'PINTEREST'}}) : null;
    const url = await PinterestConnection.start(res, config, {userId, workspaceId, accountId: account?.id ?? null});
    return res.json({success: true, data: {url}});
  }

  @Get(':workspaceId/social-channels/pinterest/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async pinterestOffer(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    if (!pinterestConfig()) throw new NotFound('Pinterest integration');
    const data = await PinterestConnection.view(req.params.ticket as string, {userId, workspaceId});
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Post(':workspaceId/social-channels/pinterest/connections/:ticket')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async finishPinterest(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    const userId: string = res.locals.auth.userId;
    await requireFreshAdmin(userId, workspaceId);
    const config = pinterestConfig();
    if (!config) throw new NotFound('Pinterest integration');
    const parsed = finishBody.safeParse(req.body);
    if (!parsed.success) throw new BadRequest('Invalid Pinterest profile selection');
    const data = await PinterestConnection.finish(config, req.params.ticket as string, {userId, workspaceId}, parsed.data.identities);
    return res.json({success: true, data});
  }

  @Get(':workspaceId/social-channels/:accountId/pinterest/boards')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async pinterestBoards(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    const data = await PinterestBoards.list(workspaceId, req.params.accountId as string, req.query.refresh === 'true');
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Post(':workspaceId/social-channels/:accountId/pinterest/boards')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async createPinterestBoard(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    const parsed = boardBody.safeParse(req.body ?? {});
    if (!parsed.success) throw new ValidationError([{field: 'name', message: 'Enter a board name of up to 50 characters.', code: 'invalid_name'}], 'Enter a board name of up to 50 characters.');
    const data = await PinterestBoards.create(workspaceId, req.params.accountId as string, parsed.data.name);
    return res.status(201).json({success: true, data});
  }

  /**
   * What TikTok says about the creator before a post goes out (visibility choices, interactions the creator turned off, the longest video),
   * and whether the creator can post at all. A TikTok that did not answer is an error here (429 a limit, with `Retry-After` when TikTok says
   * when it lifts, 502 a failure, 503 a timeout), never `can_post: false`; the composer degrades to an empty payload itself.
   */
  @Get(':workspaceId/social-channels/:accountId/tiktok-creator-info')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async tiktokCreatorInfo(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
    try {
      const info = await TikTokCreatorInfoService.fetchOrFail(workspaceId, req.params.accountId as string);
      return res.set('Cache-Control', 'no-store').json({success: true, data: {can_post: info.privacy_level_options.length > 0, ...info}});
    } catch (error) {
      if (!(error instanceof TikTokCreatorInfoError)) throw error;
      if (error.retryAfterSeconds !== null) res.set('Retry-After', String(error.retryAfterSeconds));
      const code = error.status === 429 ? ErrorCode.RATE_LIMIT_EXCEEDED : error.status === 422 ? ErrorCode.VALIDATION_ERROR : ErrorCode.EXTERNAL_SERVICE_ERROR;
      return res.set('Cache-Control', 'no-store').status(error.status).json({success: false, error: {message: error.message, code}});
    }
  }

  /** Persists the order of the workspace's channels; a list that is not exactly the current channels is stale (422). */
  @Put(':workspaceId/social-channels/order')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async reorder(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    await requireFreshAdmin(res.locals.auth.userId, workspaceId);
    const parsed = orderBody.safeParse(req.body);
    if (!parsed.success) throw new BadRequest('Invalid request body');
    await ChannelSettings.reorder(workspaceId, parsed.data.ids);
    return res.json({success: true, data: await SocialAccountService.list(workspaceId)});
  }

  @Get(':workspaceId/social-channels/:accountId/settings')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async settings(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    await requireFreshAdmin(res.locals.auth.userId, workspaceId);
    return res.set('Cache-Control', 'no-store').json({success: true, data: await ChannelSettings.get(workspaceId, req.params.accountId as string)});
  }

  @Put(':workspaceId/social-channels/:accountId/settings')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async updateSettings(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    await requireFreshAdmin(res.locals.auth.userId, workspaceId);
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) throw new BadRequest('Invalid request body');
    return res.json({success: true, data: await ChannelSettings.update(workspaceId, req.params.accountId as string, parsed.data)});
  }

  @Post(':workspaceId/social-channels/:accountId/settings/generate')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async generateSettings(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    await requireFreshAdmin(res.locals.auth.userId, workspaceId);
    const parsed = generateBody.safeParse(req.body);
    if (!parsed.success) throw new BadRequest('Invalid request body');
    return res.json({success: true, data: await ChannelSettings.generate(workspaceId, req.params.accountId as string, parsed.data.mode, parsed.data.goal)});
  }

  @Post(':workspaceId/social-channels/:accountId/settings/copy')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async copySettings(req: Request, res: Response) {
    const workspaceId = req.params.workspaceId as string;
    await requireFreshAdmin(res.locals.auth.userId, workspaceId);
    const parsed = copyBody.safeParse(req.body);
    if (!parsed.success) throw new BadRequest('Invalid request body');
    return res.json({success: true, data: await ChannelSettings.copy(workspaceId, req.params.accountId as string, parsed.data.from)});
  }

  @Put(':workspaceId/social-channels/:accountId/automation')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async setAutomation(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await requireFreshAdmin(res.locals.auth.userId, workspaceId);
    const parsed = automationBody.safeParse(req.body);
    if (!parsed.success) throw new BadRequest('Invalid request body');

    const data = await SocialAccountService.setAutomation(workspaceId, req.params.accountId as string, parsed.data.mode);
    return res.status(200).json({success: true, data});
  }

  @Delete(':workspaceId/social-channels/:accountId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async disconnect(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await requireFreshAdmin(res.locals.auth.userId, workspaceId);
    await SocialAccountService.disconnect(workspaceId, req.params.accountId as string);
    return res.status(204).end();
  }
}
