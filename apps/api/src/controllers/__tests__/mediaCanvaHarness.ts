import {createSign, generateKeyPairSync} from 'node:crypto';

import {jsonResponse} from './mediaSourcesHarness';

/** A signed return JWT and the keys endpoint Canva would publish, for the Canva tests. No real key material exists. */
const makeKey = (kid: string) => {
  const {publicKey, privateKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
  return {kid, privateKey, jwk: {...publicKey.export({format: 'jwk'}), kid, alg: 'RS256', use: 'sig'}};
};
export const keys = {current: makeKey('key-1'), rotated: makeKey('key-2')};

export function signJwt(claims: Record<string, unknown>, key = keys.current): string {
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = b64({alg: 'RS256', typ: 'JWT', kid: key.kid});
  const body = b64(claims);
  const signature = createSign('RSA-SHA256').update(`${head}.${body}`).sign(key.privateKey).toString('base64url');
  return `${head}.${body}.${signature}`;
}

export const CANVA = {access: 'cv-access-token', refresh: 'cv-refresh-token', userId: 'U1', teamId: 'T1', designId: 'D1', editUrl: 'https://www.canva.test/design/D1/edit'};

export const canvaDesign = (id = CANVA.designId, editUrl = CANVA.editUrl) => jsonResponse({design: {id, urls: {edit_url: editUrl}}});

/** The Canva REST API the tests answer; `overrides` takes a request first. */
export function canvaProvider(overrides: (url: URL, call: {method: string; body: string | null}) => Response | Promise<Response | undefined> | undefined = () => undefined, jwks: Array<typeof keys.current> = [keys.current]) {
  return async (url: URL, call: {method: string; body: string | null}) => {
    const custom = await overrides(url, call);
    if (custom) return custom;
    if (url.host !== 'api.canva.test') return undefined;
    const path = url.pathname.replace('/rest/v1', '');
    if (path === '/oauth/token') return jsonResponse({access_token: CANVA.access, refresh_token: CANVA.refresh, expires_in: 14_400});
    if (path === '/users/me') return jsonResponse({team_user: {user_id: CANVA.userId, team_id: CANVA.teamId}});
    if (path === '/designs' && call.method === 'POST') return canvaDesign();
    if (path.startsWith('/designs/')) return canvaDesign(decodeURIComponent(path.split('/')[2]!));
    if (path === '/connect/keys') return jsonResponse({keys: jwks.map(key => key.jwk)});
    return undefined;
  };
}
