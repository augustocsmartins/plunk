import {createHash, randomBytes, randomUUID} from 'node:crypto';

import {Controller, Get, Middleware} from '@overnightjs/core';
import type {MediaSourceConnection} from '@plunk/db';
import type {NextFunction, Request, Response} from 'express';

import {prisma} from '../database/prisma.js';
import {redis} from '../database/redis.js';
import {NotFound} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {mediaImportRateLimit, mediaReturnRateLimit} from '../middleware/rateLimit.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {CANVA_EXPORT_JOB, enqueueMediaImport} from '../services/media/MediaImportQueue.js';
import {pendingImport, sealJob} from '../services/media/MediaImports.js';
import {CanvaClient, CanvaReconnectRequired, type CanvaTokens} from '../services/media/sources/Canva.js';
import {canvaEditorHosts, canvaPreset, hostAllowed, isSourceEnabled, mediaSecretKey, mediaSourceSettings, type CANVA_PRESETS} from '../services/media/sources/MediaSources.js';
import {NONCE_PATTERN, POPUP_ERRORS, popupUrl, type PopupResult} from '../services/media/sources/MediaPopup.js';
import {encryptSocialToken} from '../services/social/socialTokenCrypto.js';
import {CatchAsync} from '../utils/asyncHandler.js';
import {optionalUser} from './MediaGoogle.js';

const CORRELATION_TTL_SECONDS = 86_400;
const JTI_TTL_SECONDS = 86_400;
const RETURN_TTL_SECONDS = 3600;
const PENDING_TTL_SECONDS = 600;
const RETURN_JWT_TYPE = 'rti';

const pendingKey = (state: string) => `canva-oauth:${createHash('sha256').update(state).digest('hex')}`;
const correlationKey = (key: string) => `canva-design:${key}`;
const returnKey = (userId: string, nonce: string) => `canva-return:${userId}:${nonce}`;

interface PendingOAuth {
  userId: string;
  workspaceId: string;
  verifier: string;
  preset: string | null;
  mediaId: string | null;
  designId: string | null;
  nonce: string;
}
interface Correlation {
  userId: string;
  workspaceId: string;
  connectionId: string;
  nonce: string;
  replacesMediaId: string | null;
}

/** Every Canva route is a 404 while Canva is not configured (TryPost's controller middleware). */
export function canvaEnabled(_req: Request, _res: Response, next: NextFunction) {
  next(isSourceEnabled('canva') ? undefined : new NotFound('Canva'));
}

const popup = (res: Response, result: Omit<PopupResult, 'source'>) => res.redirect(popupUrl({source: 'canva', ...result}));
const validNonce = (value: unknown): string | null => (typeof value === 'string' && NONCE_PATTERN.test(value) ? value : null);

/**
 * Design in Canva from the composer (TryPost `CanvaController`): a popup signs the user in to Canva (OAuth with PKCE), opens a new
 * design at the preset's size (or an existing one to edit), and Canva sends the user back with a signed JWT; the design is then
 * exported as a PNG through the `media-imports` queue and lands in the tray as a temporary upload.
 */
@Controller('')
export class MediaCanva {
  @Get('workspaces/:workspaceId/media/canva/designs/create')
  @Middleware([isAuthenticated, requireWorkspaceMember, canvaEnabled, mediaImportRateLimit])
  @CatchAsync
  public async createDesign(req: Request, res: Response, _next: NextFunction) {
    const nonce = validNonce(req.query.nonce);
    const preset = canvaPreset(req.query.preset);
    if (!nonce || !preset) return popup(res, {nonce, success: false, message: POPUP_ERRORS.canvaConnectFailed});
    const userId = res.locals.auth.userId as string;
    const workspaceId = req.params.workspaceId as string;
    const connection = await prisma.mediaSourceConnection.findUnique({where: {userId_source: {userId, source: 'canva'}}});
    if (!connection) return this.startOAuth(res, userId, workspaceId, nonce, {preset: preset.value});
    try {
      return await this.openDesign(res, userId, workspaceId, connection, preset, nonce);
    } catch (error) {
      if (error instanceof CanvaReconnectRequired) return this.startOAuth(res, userId, workspaceId, nonce, {preset: preset.value});
      return popup(res, {nonce, success: false, message: POPUP_ERRORS.canvaConnectFailed});
    }
  }

  @Get('workspaces/:workspaceId/media/canva/designs/edit')
  @Middleware([isAuthenticated, requireWorkspaceMember, canvaEnabled, mediaImportRateLimit])
  @CatchAsync
  public async editDesign(req: Request, res: Response, _next: NextFunction) {
    const nonce = validNonce(req.query.nonce);
    const workspaceId = req.params.workspaceId as string;
    const userId = res.locals.auth.userId as string;
    const failed = () => popup(res, {nonce, success: false, message: POPUP_ERRORS.canvaEditFailed});
    const mediaId = typeof req.query.media === 'string' && /^[0-9a-f-]{36}$/i.test(req.query.media) ? req.query.media : null;
    const media = mediaId ? await prisma.media.findFirst({where: {id: mediaId, workspaceId}}) : null;
    const designId = (media?.meta as {source_meta?: {design_id?: unknown}} | null)?.source_meta?.design_id;
    if (!nonce || !media || typeof designId !== 'string' || designId === '') return failed();

    const connection = await prisma.mediaSourceConnection.findUnique({where: {userId_source: {userId, source: 'canva'}}});
    if (!connection) return this.startOAuth(res, userId, workspaceId, nonce, {mediaId: media.id, designId});
    try {
      return await this.openExistingDesign(res, userId, workspaceId, connection, designId, media.id, nonce);
    } catch (error) {
      if (error instanceof CanvaReconnectRequired) return this.startOAuth(res, userId, workspaceId, nonce, {mediaId: media.id, designId});
      return failed();
    }
  }

  @Get('media-sources/canva/callback')
  @Middleware([optionalUser, canvaEnabled])
  @CatchAsync
  public async callback(req: Request, res: Response, _next: NextFunction) {
    const userId = res.locals.auth?.userId as string | undefined;
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const raw = state === '' ? null : (await redis.multi().get(pendingKey(state)).del(pendingKey(state)).exec())?.[0]?.[1];
    const pending = typeof raw === 'string' ? (JSON.parse(raw) as PendingOAuth) : null;
    const editing = Boolean(pending?.mediaId && pending?.designId);
    const preset = canvaPreset(pending?.preset);
    const nonce = pending?.nonce ?? null;
    const membership = pending && userId === pending.userId ? await prisma.membership.findUnique({where: {userId_workspaceId: {userId, workspaceId: pending.workspaceId}}}) : null;
    if (!pending || !userId || code === '' || (!preset && !editing) || pending.userId !== userId || !membership) {
      return popup(res, {nonce, success: false, message: POPUP_ERRORS.canvaConnectFailed});
    }

    let connection: MediaSourceConnection;
    try {
      const tokens = await CanvaClient.exchangeCode(code, pending.verifier);
      connection = await this.connect(userId, tokens, await CanvaClient.currentUser(tokens.accessToken));
      if (!editing) return await this.openDesign(res, userId, pending.workspaceId, connection, preset!, pending.nonce);
    } catch {
      return popup(res, {nonce, success: false, message: POPUP_ERRORS.canvaConnectFailed});
    }
    try {
      return await this.openExistingDesign(res, userId, pending.workspaceId, connection, pending.designId!, pending.mediaId!, pending.nonce);
    } catch {
      return popup(res, {nonce, success: false, message: POPUP_ERRORS.canvaEditFailed});
    }
  }

  /** Canva sends the user back here with a JWT it signed; the design is exported and imported through the queue. */
  @Get('media-sources/canva/return')
  @Middleware([optionalUser, canvaEnabled])
  @CatchAsync
  public async return(req: Request, res: Response, _next: NextFunction) {
    const userId = res.locals.auth?.userId as string | undefined;
    const failed = (nonce: string | null = null) => popup(res, {nonce, success: false, message: POPUP_ERRORS.canvaExportFailed});
    if (!userId) return failed();
    let claims: Record<string, any>;
    try {
      claims = await CanvaClient.verifyReturnJwt(typeof req.query.correlation_jwt === 'string' ? req.query.correlation_jwt : '');
    } catch {
      return failed();
    }

    const correlation = await this.ownCorrelation(claims, userId);
    const designId = String(claims.design_id ?? '');
    const replaces = correlation?.replacesMediaId ?? null;
    const membership = correlation ? await prisma.membership.findUnique({where: {userId_workspaceId: {userId, workspaceId: correlation.workspaceId}}}) : null;
    const replacedGone = replaces !== null && correlation ? !(await prisma.media.findFirst({where: {id: replaces, workspaceId: correlation.workspaceId}, select: {id: true}})) : false;
    const refusal =
      correlation === null ? 'unknown_correlation'
        : !membership ? 'left_workspace'
          : designId === '' ? 'missing_design'
            : !(await this.returnedBy(claims, userId, correlation.connectionId)) ? 'other_canva_user'
              : replacedGone ? 'replaced_media_gone'
                : (await redis.set(`canva-return-jti:${claims.jti}`, '1', 'EX', JTI_TTL_SECONDS, 'NX')) === null ? 'replayed'
                  : null;
    if (refusal !== null || correlation === null) return failed(correlation?.nonce ?? null);

    const importId = randomUUID();
    await pendingImport(importId, userId, correlation.workspaceId, replaces);
    await enqueueMediaImport(CANVA_EXPORT_JOB, sealJob({importId, connectionId: correlation.connectionId, designId, workspaceId: correlation.workspaceId, userId}), importId);
    await redis.set(returnKey(userId, correlation.nonce), JSON.stringify({userId, workspaceId: correlation.workspaceId, importId, replaces}), 'EX', RETURN_TTL_SECONDS);
    return popup(res, {nonce: correlation.nonce, success: true, importId, replaces});
  }

  /** The fallback when every message channel between the popup and the composer was lost: the composer asks the server for the import. */
  @Get('workspaces/:workspaceId/media/canva/returns/:nonce')
  @Middleware([isAuthenticated, requireWorkspaceMember, canvaEnabled, mediaReturnRateLimit])
  @CatchAsync
  public async showReturn(req: Request, res: Response, _next: NextFunction) {
    const userId = res.locals.auth.userId as string;
    const nonce = req.params.nonce as string;
    const raw = NONCE_PATTERN.test(nonce) ? await redis.get(returnKey(userId, nonce)) : null;
    const entry = raw ? (JSON.parse(raw) as {userId: string; workspaceId: string; importId: string; replaces: string | null}) : null;
    if (!entry || entry.userId !== userId || entry.workspaceId !== req.params.workspaceId) throw new NotFound('Return');
    return res.status(200).json({success: true, data: {import_id: entry.importId, replaces: entry.replaces}});
  }

  private async ownCorrelation(claims: Record<string, any>, userId: string): Promise<Correlation | null> {
    const key = String(claims.correlation_state ?? '');
    if (
      !(Array.isArray(claims.aud) ? claims.aud : [claims.aud]).includes(mediaSourceSettings().canva.clientId) ||
      claims.type !== RETURN_JWT_TYPE ||
      Number(claims.exp ?? 0) <= Math.floor(Date.now() / 1000) ||
      String(claims.jti ?? '') === '' ||
      key === ''
    ) return null;
    const raw = await redis.get(correlationKey(key));
    const correlation = raw ? (JSON.parse(raw) as Correlation) : null;
    return correlation && correlation.userId === userId ? correlation : null;
  }

  private async returnedBy(claims: Record<string, any>, userId: string, connectionId: string): Promise<boolean> {
    const connection = await prisma.mediaSourceConnection.findFirst({where: {id: connectionId, userId}});
    return Boolean(connection && connection.externalUserId && connection.externalUserId === claims.sub && connection.externalTeamId === claims.team_id);
  }

  private connect(userId: string, tokens: CanvaTokens, canvaUser: {user_id: string; team_id: string}): Promise<MediaSourceConnection> {
    const data = {
      externalUserId: canvaUser.user_id,
      externalTeamId: canvaUser.team_id,
      accessToken: encryptSocialToken(tokens.accessToken, mediaSecretKey()),
      refreshToken: encryptSocialToken(tokens.refreshToken, mediaSecretKey()),
      expiresAt: new Date(Date.now() + tokens.expiresIn * 1000),
    };
    return prisma.mediaSourceConnection.upsert({where: {userId_source: {userId, source: 'canva'}}, create: {userId, source: 'canva', ...data}, update: data});
  }

  private async startOAuth(res: Response, userId: string, workspaceId: string, nonce: string, target: {preset?: string; mediaId?: string; designId?: string}) {
    const state = randomBytes(30).toString('base64url');
    const verifier = randomBytes(72).toString('base64url');
    const method = mediaSourceSettings().canva.codeChallengeMethod.toLowerCase();
    const challenge = method === 'plain' ? verifier : createHash('sha256').update(verifier).digest('base64url');
    const pending: PendingOAuth = {userId, workspaceId, verifier, preset: target.preset ?? null, mediaId: target.mediaId ?? null, designId: target.designId ?? null, nonce};
    await redis.set(pendingKey(state), JSON.stringify(pending), 'EX', PENDING_TTL_SECONDS);
    return res.redirect(CanvaClient.authorizeUrl(state, challenge));
  }

  private async openDesign(res: Response, userId: string, workspaceId: string, connection: MediaSourceConnection, preset: (typeof CANVA_PRESETS)[number], nonce: string) {
    const design = await CanvaClient.createDesign(await CanvaClient.freshAccessToken(connection.id), preset);
    return this.redirectToEditor(res, userId, workspaceId, connection, design.edit_url, nonce, null);
  }

  private async openExistingDesign(res: Response, userId: string, workspaceId: string, connection: MediaSourceConnection, designId: string, mediaId: string, nonce: string) {
    const design = await CanvaClient.design(await CanvaClient.freshAccessToken(connection.id), designId);
    return this.redirectToEditor(res, userId, workspaceId, connection, design.edit_url, nonce, mediaId);
  }

  /** The popup is sent to the Canva editor only when its URL is https, plain and on a configured editor host. */
  private async redirectToEditor(res: Response, userId: string, workspaceId: string, connection: MediaSourceConnection, editUrl: string, nonce: string, replacesMediaId: string | null) {
    let parsed: URL;
    try {
      parsed = new URL(editUrl);
    } catch {
      throw new Error('Canva returned an edit_url that is not a URL.');
    }
    if (parsed.protocol !== 'https:' || editUrl.includes('\\') || parsed.username !== '' || parsed.password !== '' || !hostAllowed(editUrl, canvaEditorHosts())) {
      throw new Error('Canva returned an edit_url outside the configured editor hosts.');
    }
    const key = randomBytes(30).toString('base64url');
    const correlation: Correlation = {userId, workspaceId, connectionId: connection.id, nonce, replacesMediaId};
    await redis.set(correlationKey(key), JSON.stringify(correlation), 'EX', CORRELATION_TTL_SECONDS);
    return res.redirect(`${editUrl}${editUrl.includes('?') ? '&' : '?'}correlation_state=${key}`);
  }
}
