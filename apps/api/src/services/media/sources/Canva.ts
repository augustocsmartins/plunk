import {createPublicKey, randomUUID, verify as verifySignature, type JsonWebKey} from 'node:crypto';

import type {MediaSourceConnection} from '@plunk/db';

import {prisma} from '../../../database/prisma.js';
import {redis} from '../../../database/redis.js';
import {decryptSocialToken, encryptSocialToken} from '../../social/socialTokenCrypto.js';
import {mediaSecretKey, mediaSourceSettings, type CANVA_PRESETS} from './MediaSources.js';

export const CANVA_SCOPES = ['design:content:read', 'design:content:write', 'design:meta:read'];
const REFRESH_MARGIN_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const REFRESH_LOCK_SECONDS = 60;
const REFRESH_WAIT_MS = 30_000;
const JWKS_TTL_SECONDS = 3600;
const JWKS_REFETCH_COOLDOWN_SECONDS = 60;
const JWKS_CACHE_KEY = 'canva-connect-keys';

/** The refresh token was refused (revoked) or the connection is gone: the user signs in again. */
export class CanvaReconnectRequired extends Error {}

export interface CanvaTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

const seal = (value: string) => encryptSocialToken(value, mediaSecretKey());
const unseal = (value: string) => decryptSocialToken(value, mediaSecretKey());

/** The connection's tokens in the clear (they are encrypted at rest, like the social channels' tokens). */
export const connectionTokens = (connection: Pick<MediaSourceConnection, 'accessToken' | 'refreshToken'>) => ({accessToken: unseal(connection.accessToken), refreshToken: unseal(connection.refreshToken)});

const apiUrl = (path: string) => `${mediaSourceSettings().canva.api}${path}`;

async function tokenRequest(form: Record<string, string>): Promise<Response> {
  const {clientId, clientSecret} = mediaSourceSettings().canva;
  return fetch(apiUrl('/oauth/token'), {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`},
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

async function api(accessToken: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
  return fetch(apiUrl(path), {
    method,
    headers: {Authorization: `Bearer ${accessToken}`, Accept: 'application/json', ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

const tokensOf = (json: any): CanvaTokens => {
  if (!json?.access_token || !json?.refresh_token) throw new Error('Canva returned no tokens.');
  return {accessToken: String(json.access_token), refreshToken: String(json.refresh_token), expiresIn: Number(json.expires_in ?? 0)};
};

const revoked = (response: Response, json: any): boolean => [400, 401].includes(response.status) && json?.error === 'invalid_grant';

/** A Redis lock held while a refresh token is spent, so two workers never spend the same one. */
async function withLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const token = randomUUID();
  const deadline = Date.now() + REFRESH_WAIT_MS;
  while ((await redis.set(key, token, 'EX', REFRESH_LOCK_SECONDS, 'NX')) === null) {
    if (Date.now() >= deadline) throw new Error('Canva refresh lock timed out.');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  try {
    return await run();
  } finally {
    if ((await redis.get(key)) === token) await redis.del(key);
  }
}

const expiresSoon = (connection: Pick<MediaSourceConnection, 'expiresAt'>): boolean => connection.expiresAt.getTime() <= Date.now() + REFRESH_MARGIN_MS;

export const CanvaClient = {
  authorizeUrl(state: string, codeChallenge: string): string {
    const {clientId, redirect, authorizeUrl, codeChallengeMethod} = mediaSourceSettings().canva;
    const query = new URLSearchParams({response_type: 'code', client_id: clientId, redirect_uri: redirect, scope: CANVA_SCOPES.join(' '), code_challenge: codeChallenge, code_challenge_method: codeChallengeMethod, state});
    return `${authorizeUrl}?${query.toString().replace(/\+/g, '%20')}`;
  },

  async exchangeCode(code: string, verifier: string): Promise<CanvaTokens> {
    const response = await tokenRequest({grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: mediaSourceSettings().canva.redirect});
    if (!response.ok) throw new Error(`Canva code exchange failed (${response.status}).`);
    return tokensOf(await response.json().catch(() => null));
  },

  /**
   * A valid access token for the connection, refreshed (and the rotated refresh token saved) when it expires within a
   * minute. A refresh another worker already did is reused; a refused refresh deletes the connection unless another
   * worker rotated the token meanwhile.
   */
  async freshAccessToken(connectionId: string): Promise<string> {
    const connection = await prisma.mediaSourceConnection.findUnique({where: {id: connectionId}});
    if (!connection) throw new CanvaReconnectRequired('The Canva connection is gone.');
    if (!expiresSoon(connection)) return unseal(connection.accessToken);

    return withLock(`canva-refresh:${connectionId}`, async () => {
      const current = await prisma.mediaSourceConnection.findUnique({where: {id: connectionId}});
      if (!current) throw new CanvaReconnectRequired('The Canva connection is gone.');
      if (!expiresSoon(current)) return unseal(current.accessToken);

      const response = await tokenRequest({grant_type: 'refresh_token', refresh_token: unseal(current.refreshToken)});
      const json = await response.json().catch(() => null);
      if (revoked(response, json)) {
        const latest = await prisma.mediaSourceConnection.findUnique({where: {id: connectionId}});
        if (latest && latest.refreshToken !== current.refreshToken) return unseal(latest.accessToken);
        if (latest) await prisma.mediaSourceConnection.delete({where: {id: connectionId}}).catch(() => undefined);
        throw new CanvaReconnectRequired('Canva refused the refresh token.');
      }
      if (!response.ok) throw new Error(`Canva token refresh failed (${response.status}).`);
      const tokens = tokensOf(json);
      await prisma.mediaSourceConnection.update({where: {id: connectionId}, data: {accessToken: seal(tokens.accessToken), refreshToken: seal(tokens.refreshToken), expiresAt: new Date(Date.now() + tokens.expiresIn * 1000)}});
      return tokens.accessToken;
    });
  },

  async currentUser(accessToken: string): Promise<{user_id: string; team_id: string}> {
    const response = await api(accessToken, 'GET', '/users/me');
    const json = (await response.json().catch(() => ({}))) as any;
    const userId = String(json?.team_user?.user_id ?? '');
    const teamId = String(json?.team_user?.team_id ?? '');
    if (!response.ok || userId === '' || teamId === '') throw new Error(`Canva user lookup failed (${response.status}).`);
    return {user_id: userId, team_id: teamId};
  },

  async createDesign(accessToken: string, preset: (typeof CANVA_PRESETS)[number]): Promise<{id: string; edit_url: string}> {
    const response = await api(accessToken, 'POST', '/designs', {type: 'type_and_asset', design_type: {type: 'custom', width: preset.width, height: preset.height}});
    return designOf(response, 'creation');
  },

  async design(accessToken: string, designId: string): Promise<{id: string; edit_url: string}> {
    return designOf(await api(accessToken, 'GET', `/designs/${encodeURIComponent(designId)}`), 'lookup');
  },

  async startExport(accessToken: string, designId: string): Promise<string> {
    const response = await api(accessToken, 'POST', '/exports', {design_id: designId, format: {type: 'png', pages: [1]}});
    const json = (await response.json().catch(() => ({}))) as any;
    if (!response.ok || !json?.job?.id) throw new Error(`Canva export failed to start (${response.status}).`);
    return String(json.job.id);
  },

  async export(accessToken: string, jobId: string): Promise<{status: string; urls: string[]}> {
    const response = await api(accessToken, 'GET', `/exports/${encodeURIComponent(jobId)}`);
    if (!response.ok) throw new Error(`Canva export lookup failed (${response.status}).`);
    const json = (await response.json().catch(() => ({}))) as any;
    return {status: String(json?.job?.status ?? ''), urls: (Array.isArray(json?.job?.urls) ? json.job.urls : []).filter((url: unknown): url is string => typeof url === 'string')};
  },

  /** Verifies the return JWT Canva signs (RS256 or EdDSA) against its published keys; an unknown `kid` refetches the keys once a minute. */
  async verifyReturnJwt(jwt: string): Promise<Record<string, any>> {
    try {
      return await decodeReturnJwt(jwt);
    } catch (error) {
      if (!(error instanceof UnknownKey) || (await redis.set('canva-connect-keys-refetched', '1', 'EX', JWKS_REFETCH_COOLDOWN_SECONDS, 'NX')) === null) throw error;
      await redis.del(JWKS_CACHE_KEY);
      return decodeReturnJwt(jwt);
    }
  },
};

class UnknownKey extends Error {}

async function designOf(response: Response, what: string): Promise<{id: string; edit_url: string}> {
  const json = (await response.json().catch(() => ({}))) as any;
  const id = String(json?.design?.id ?? '');
  const editUrl = String(json?.design?.urls?.edit_url ?? '');
  if (!response.ok || id === '' || !editUrl.startsWith('https://')) throw new Error(`Canva design ${what} failed (${response.status}).`);
  return {id, edit_url: editUrl};
}

async function publicKeys(): Promise<{keys: Array<JsonWebKey & {kid?: string}>}> {
  const cached = await redis.get(JWKS_CACHE_KEY);
  if (cached) return JSON.parse(cached);
  const response = await fetch(apiUrl('/connect/keys'), {headers: {Accept: 'application/json'}, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)});
  const json = (await response.json().catch(() => null)) as {keys?: unknown} | null;
  if (!response.ok || !json || !Array.isArray(json.keys)) throw new Error(`Canva keys lookup failed (${response.status}).`);
  await redis.set(JWKS_CACHE_KEY, JSON.stringify(json), 'EX', JWKS_TTL_SECONDS);
  return json as {keys: Array<JsonWebKey & {kid?: string}>};
}

async function decodeReturnJwt(jwt: string): Promise<Record<string, any>> {
  const [header, payload, signature, ...rest] = jwt.split('.');
  if (!header || !payload || !signature || rest.length > 0) throw new Error('Malformed JWT.');
  const head = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as {kid?: string; alg?: string};
  const key = (await publicKeys()).keys.find(candidate => candidate.kid === head.kid);
  if (!key) throw new UnknownKey('"kid" invalid, unable to lookup correct key');
  const data = Buffer.from(`${header}.${payload}`);
  const sig = Buffer.from(signature, 'base64url');
  const publicKey = createPublicKey({key: key as JsonWebKey, format: 'jwk'});
  const algorithm = key.kty === 'OKP' ? 'EdDSA' : 'RS256';
  if (head.alg !== algorithm || !verifySignature(algorithm === 'EdDSA' ? null : 'sha256', data, publicKey, sig)) throw new Error('Signature verification failed.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, any>;
  if (typeof claims.exp === 'number' && claims.exp <= Math.floor(Date.now() / 1000)) throw new Error('Expired token.');
  return claims;
}
