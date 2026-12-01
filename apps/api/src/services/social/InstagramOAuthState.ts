import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';

import type {InstagramLoginMethod} from '@plunk/types';
import type {Request, Response} from 'express';

import {redis} from '../../database/redis.js';

export const INSTAGRAM_OAUTH_COOKIE = 'ig_oauth_nonce';
export const INSTAGRAM_OAUTH_TTL_SECONDS = 10 * 60;

export interface InstagramOAuthPayload {
  userId: string;
  workspaceId: string;
  accountId: string | null;
  method?: InstagramLoginMethod;
  requestedScopes?: string[];
  provider?: 'FACEBOOK' | 'THREADS' | 'TIKTOK' | 'YOUTUBE' | 'PINTEREST';
  legacyReconnect?: {professionalId: string; previousId: string; accessToken: string};
}

const key = (state: string) => `social:oauth:instagram:${state}`;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function cookieOptions(secure: boolean, maxAge: number) {
  return {httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge} as const;
}

/**
 * OAuth state for the Instagram connection. The `state` sent to Meta is random and only a key into
 * Redis; the stored record is bound to the browser (hash of a nonce kept in an HttpOnly cookie), the
 * user, the Workspace and the reconnect target. It is consumed atomically, so it works once.
 */
export const InstagramOAuthState = {
  async issue(res: Response, payload: InstagramOAuthPayload, secure: boolean): Promise<string> {
    const state = randomBytes(32).toString('hex');
    const nonce = randomBytes(32).toString('hex');
    await redis.set(key(state), JSON.stringify({...payload, nonceHash: hash(nonce)}), 'EX', INSTAGRAM_OAUTH_TTL_SECONDS);
    res.cookie(INSTAGRAM_OAUTH_COOKIE, nonce, cookieOptions(secure, INSTAGRAM_OAUTH_TTL_SECONDS * 1000));
    return state;
  },

  /** Returns the payload, or null when the state is unknown, expired, already used or from another browser. */
  async consume(req: Request, res: Response, secure: boolean): Promise<InstagramOAuthPayload | null> {
    res.clearCookie(INSTAGRAM_OAUTH_COOKIE, cookieOptions(secure, 0));
    const state = req.query.state;
    const nonce: unknown = req.cookies?.[INSTAGRAM_OAUTH_COOKIE];
    if (typeof state !== 'string' || !/^[0-9a-f]{64}$/.test(state)) {
      return null;
    }

    const results = await redis.multi().get(key(state)).del(key(state)).exec();
    const raw = results?.[0]?.[1];
    if (typeof raw !== 'string' || typeof nonce !== 'string') {
      return null;
    }

    try {
      const stored = JSON.parse(raw) as InstagramOAuthPayload & {nonceHash: string};
      const expected = Buffer.from(stored.nonceHash);
      const received = Buffer.from(hash(nonce));
      if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
        return null;
      }
      return {
        userId: stored.userId, workspaceId: stored.workspaceId, accountId: stored.accountId ?? null, method: stored.method, requestedScopes: stored.requestedScopes, provider: stored.provider,
      };
    } catch {
      return null;
    }
  },
};
