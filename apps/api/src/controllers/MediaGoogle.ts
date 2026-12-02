import {createHash, randomBytes} from 'node:crypto';

import {Controller, Delete, Get, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {prisma} from '../database/prisma.js';
import {redis} from '../database/redis.js';
import {HttpException, NotFound, ValidationError} from '../exceptions/index.js';
import {isAuthenticated, parseJwt} from '../middleware/auth.js';
import {googlePhotosPollRateLimit, mediaImportRateLimit, mediaReturnRateLimit} from '../middleware/rateLimit.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {GoogleMediaOAuth, googleScope} from '../services/media/sources/GoogleMedia.js';
import {GOOGLE_PHOTOS_SESSION_PATTERN, GooglePhotosPicker} from '../services/media/sources/GooglePhotos.js';
import {isSourceEnabled, mediaSecretKey, type PickerSource} from '../services/media/sources/MediaSources.js';
import {NONCE_PATTERN, POPUP_ERRORS, popupUrl} from '../services/media/sources/MediaPopup.js';
import {decryptSocialToken, encryptSocialToken} from '../services/social/socialTokenCrypto.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const GOOGLE_SOURCES: PickerSource[] = ['google_drive', 'google_photos'];
const RETURN_TTL_SECONDS = 600;
const PKCE_TTL_SECONDS = 600;

const pendingKey = (state: string) => `google-media-oauth:${createHash('sha256').update(state).digest('hex')}`;
const returnKey = (userId: string, nonce: string) => `google-media-return:${userId}:${nonce}`;
const isGoogleSource = (value: unknown): value is PickerSource => typeof value === 'string' && (GOOGLE_SOURCES as string[]).includes(value);

interface Pending {
  source: PickerSource;
  nonce: string;
  userId: string;
  workspaceId: string;
  verifier: string;
}

/**
 * The Google sign-in of Drive and Photos, run server-side with PKCE (TryPost `GoogleMediaController`). A popup starts it, Google
 * sends the browser back to the callback, which hands the composer what it needs through a one-time claim: the Drive access
 * token (for the Picker, which runs in the browser) or the Photos picker session (the token stays on the server).
 */
@Controller('')
export class MediaGoogle {
  @Get('workspaces/:workspaceId/media/google/start')
  @Middleware([isAuthenticated, requireWorkspaceMember, mediaImportRateLimit])
  @CatchAsync
  public async start(req: Request, res: Response, _next: NextFunction) {
    const source = req.query.source;
    const nonce = req.query.nonce;
    if (!isGoogleSource(source) || !isSourceEnabled(source)) throw new ValidationError([{field: 'source', message: 'The source is invalid', code: 'invalid_source'}]);
    if (typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce)) throw new ValidationError([{field: 'nonce', message: 'The nonce is invalid', code: 'invalid_nonce'}]);

    const state = randomBytes(30).toString('base64url');
    const verifier = randomBytes(72).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const pending: Pending = {source, nonce, userId: res.locals.auth.userId as string, workspaceId: req.params.workspaceId as string, verifier: encryptSocialToken(verifier, mediaSecretKey())};
    await redis.set(pendingKey(state), JSON.stringify(pending), 'EX', PKCE_TTL_SECONDS);
    return res.redirect(GoogleMediaOAuth.authorizeUrl(source, state, challenge));
  }

  @Get('media-sources/google/callback')
  @Middleware([optionalUser, mediaImportRateLimit])
  @CatchAsync
  public async callback(req: Request, res: Response, _next: NextFunction) {
    const userId = res.locals.auth?.userId as string | undefined;
    if (!userId) return res.redirect(popupUrl({source: 'google_drive', nonce: null, success: false, message: POPUP_ERRORS.googleConnectFailed}));
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const raw = state === '' ? null : (await redis.multi().get(pendingKey(state)).del(pendingKey(state)).exec())?.[0]?.[1];
    let pending: Pending | null = null;
    try {
      pending = typeof raw === 'string' ? (JSON.parse(raw) as Pending) : null;
    } catch {
      pending = null;
    }
    const failed = (message: string, source: PickerSource = pending?.source ?? 'google_drive', nonce: string | null = pending?.nonce ?? null) => res.redirect(popupUrl({source, nonce, success: false, message}));

    const membership = pending && pending.userId === userId ? await prisma.membership.findUnique({where: {userId_workspaceId: {userId, workspaceId: pending.workspaceId}}}) : null;
    if (!pending || !isGoogleSource(pending.source) || pending.userId !== userId || !membership) return failed(POPUP_ERRORS.googleConnectFailed);
    const source = pending.source;
    if (!isSourceEnabled(source)) return failed(POPUP_ERRORS.googleConnectFailed);
    if (req.query.error === 'access_denied') return failed(POPUP_ERRORS.scopeNotGranted);
    if (code === '') return failed(POPUP_ERRORS.googleConnectFailed);

    let token: Awaited<ReturnType<typeof GoogleMediaOAuth.exchangeCode>>;
    try {
      token = await GoogleMediaOAuth.exchangeCode(code, decryptSocialToken(pending.verifier, mediaSecretKey()));
    } catch {
      return failed(POPUP_ERRORS.googleConnectFailed);
    }
    if (!token.scopes.includes(googleScope(source))) return failed(POPUP_ERRORS.scopeNotGranted);

    const expiresIn = Math.max(1, token.expiresIn);
    const entry = {userId, workspaceId: pending.workspaceId, source};
    const ttl = Math.min(expiresIn, RETURN_TTL_SECONDS);
    if (source === 'google_drive') {
      await redis.set(returnKey(userId, pending.nonce), JSON.stringify({...entry, accessToken: encryptSocialToken(token.accessToken, mediaSecretKey()), expiresAt: Math.floor(Date.now() / 1000) + expiresIn}), 'EX', ttl);
      return res.redirect(popupUrl({source, nonce: pending.nonce, success: true}));
    }

    let session: Awaited<ReturnType<GooglePhotosPicker['createSession']>>;
    try {
      session = await new GooglePhotosPicker().createSession(token.accessToken);
    } catch {
      return failed(POPUP_ERRORS.googleConnectFailed);
    }
    if (new URL(session.picker_uri).protocol !== 'https:') return failed(POPUP_ERRORS.googleConnectFailed);
    await GooglePhotosPicker.rememberToken(userId, session.id, token.accessToken, expiresIn);
    await redis.set(returnKey(userId, pending.nonce), JSON.stringify({...entry, sessionId: session.id, polling: session.polling}), 'EX', ttl);
    return res.redirect(popupUrl({source, nonce: pending.nonce, success: true, pickerUri: session.picker_uri}));
  }

  /** The composer claims what the sign-in left for its nonce, once. */
  @Post('workspaces/:workspaceId/media/google/returns/:nonce')
  @Middleware([isAuthenticated, requireWorkspaceMember, mediaReturnRateLimit])
  @CatchAsync
  public async claim(req: Request, res: Response, _next: NextFunction) {
    const userId = res.locals.auth.userId as string;
    const nonce = req.params.nonce as string;
    if (!NONCE_PATTERN.test(nonce)) throw new NotFound('Return');
    const raw = (await redis.multi().get(returnKey(userId, nonce)).del(returnKey(userId, nonce)).exec())?.[0]?.[1];
    const entry = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, any>) : null;
    if (!entry || entry.userId !== userId || entry.workspaceId !== req.params.workspaceId) throw new NotFound('Return');
    res.set('Cache-Control', 'no-store');
    if (entry.source === 'google_drive') {
      try {
        return res.status(200).json({success: true, data: {source: 'google_drive', access_token: decryptSocialToken(entry.accessToken, mediaSecretKey()), expires_in: Math.max(0, entry.expiresAt - Math.floor(Date.now() / 1000))}});
      } catch {
        throw new NotFound('Return');
      }
    }
    return res.status(200).json({success: true, data: {source: entry.source, session_id: entry.sessionId, polling: entry.polling}});
  }

  @Get('workspaces/:workspaceId/media/google-photos/sessions/:session')
  @Middleware([isAuthenticated, requireWorkspaceMember, photosEnabled, googlePhotosPollRateLimit])
  @CatchAsync
  public async session(req: Request, res: Response, _next: NextFunction) {
    const sessionId = req.params.session as string;
    const accessToken = GOOGLE_PHOTOS_SESSION_PATTERN.test(sessionId) ? await GooglePhotosPicker.token(res.locals.auth.userId as string, sessionId) : null;
    if (accessToken === null) throw new NotFound('Session');
    try {
      return res.status(200).json({success: true, data: {session_id: sessionId, ...(await new GooglePhotosPicker().session(sessionId, accessToken))}});
    } catch {
      throw new HttpException(502, 'Google Photos could not be reached.');
    }
  }

  @Delete('workspaces/:workspaceId/media/google-photos/sessions/:session')
  @Middleware([isAuthenticated, requireWorkspaceMember, photosEnabled])
  @CatchAsync
  public async discard(req: Request, res: Response, _next: NextFunction) {
    const sessionId = req.params.session as string;
    const userId = res.locals.auth.userId as string;
    const accessToken = GOOGLE_PHOTOS_SESSION_PATTERN.test(sessionId) ? await GooglePhotosPicker.token(userId, sessionId) : null;
    if (accessToken === null) throw new NotFound('Session');
    await GooglePhotosPicker.forget(userId, sessionId);
    await new GooglePhotosPicker().deleteSession(sessionId, accessToken).catch(() => undefined);
    return res.status(204).end();
  }
}

/** The OAuth callbacks are browser redirects: a missing or bad session ends in a failed popup, never a JSON error. */
export function optionalUser(req: Request, res: Response, next: NextFunction) {
  try {
    res.locals.auth = {type: 'jwt', userId: parseJwt(req)};
  } catch {
    res.locals.auth = undefined;
  }
  next();
}

/** The Photos routes do not exist while Google Photos is off (TryPost's controller middleware). */
function photosEnabled(_req: Request, _res: Response, next: NextFunction) {
  next(isSourceEnabled('google_photos') ? undefined : new NotFound('Google Photos'));
}
