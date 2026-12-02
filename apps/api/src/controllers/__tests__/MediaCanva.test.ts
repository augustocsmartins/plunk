import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {CANVA, canvaDesign, canvaProvider, keys, signJwt} from './mediaCanvaHarness';
import {applyEnv, buildApp, calls, flushRedis, jsonResponse, queued, resetHarness, restoreEnv, sessionFor, stubFetch} from './mediaSourcesHarness';

vi.mock('../../database/prisma.js', async () => ({prisma: (await import('../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../services/S3Service.js', async () => (await import('./mediaSourcesHarness')).s3Module());
vi.mock('../../services/media/MediaImportQueue.js', async importOriginal => (await import('./mediaSourcesHarness')).queueModule(importOriginal as never));

const {MediaCanva} = await import('../MediaCanva.js');
const {CanvaClient} = await import('../../services/media/sources/Canva.js');
const {mediaSecretKey} = await import('../../services/media/sources/MediaSources.js');
const {encryptSocialToken, decryptSocialToken} = await import('../../services/social/socialTokenCrypto.js');
const {openJob, findImport} = await import('../../services/media/MediaImports.js');
const {redis} = await import('../../database/redis.js');
const app = await buildApp(new MediaCanva());
const prisma = getPrismaClient();

const NONCE = 'canvanonce1234567890';
let workspaceId: string;
let userId: string;
let cookie: string;

beforeEach(async () => {
  applyEnv();
  resetHarness();
  await flushRedis();
  const {user, workspace} = await factories.createUserWithWorkspace();
  workspaceId = workspace.id;
  userId = user.id;
  cookie = await sessionFor(user.id);
});
afterEach(() => {
  restoreEnv();
  vi.unstubAllGlobals();
});

const popupOf = (location: string) => {
  const url = new URL(location);
  return {path: url.pathname, ...Object.fromEntries(url.searchParams)};
};
const create = (query: Record<string, string | undefined> = {preset: 'square', nonce: NONCE}, who = cookie, id = workspaceId) =>
  request(app).get(`/workspaces/${id}/media/canva/designs/create`).query(query).set('Cookie', who);
const edit = (query: Record<string, string | undefined>, who = cookie, id = workspaceId) => request(app).get(`/workspaces/${id}/media/canva/designs/edit`).query(query).set('Cookie', who);
const callback = (query: Record<string, string>, who = cookie) => request(app).get('/media-sources/canva/callback').query(query).set('Cookie', who);
const back = (jwt: string, who = cookie) => request(app).get('/media-sources/canva/return').query({correlation_jwt: jwt}).set('Cookie', who);
const stateOf = (response: request.Response) => new URL(response.headers.location!).searchParams.get('state')!;
const keyOf = (response: request.Response) => new URL(response.headers.location!).searchParams.get('correlation_state')!;
const seal = (value: string) => encryptSocialToken(value, mediaSecretKey());
const tokenCalls = () => calls.filter(call => call.url.endsWith('/oauth/token'));

async function connect(overrides: Record<string, unknown> = {}, forUser = userId) {
  return prisma.mediaSourceConnection.create({
    data: {userId: forUser, source: 'canva', externalUserId: CANVA.userId, externalTeamId: CANVA.teamId, accessToken: seal(CANVA.access), refreshToken: seal(CANVA.refresh), expiresAt: new Date(Date.now() + 3_600_000), ...overrides},
  });
}
const claimsFor = (key: string, extra: Record<string, unknown> = {}) => ({aud: ['canva-client'], type: 'rti', exp: Math.floor(Date.now() / 1000) + 600, jti: `jti-${Math.random()}`, correlation_state: key, design_id: CANVA.designId, sub: CANVA.userId, team_id: CANVA.teamId, ...extra});

/** Opens a design with a connection in place and returns the correlation key Canva would send back. */
async function openDesign(nonce = NONCE) {
  if ((await prisma.mediaSourceConnection.count()) === 0) await connect();
  const response = await create({preset: 'square', nonce});
  expect(response.status).toBe(302);
  return keyOf(response);
}

// Ported from TryPost: tests/Feature/Media/CanvaControllerTest.php.
describe('Canva design sign-in', () => {
  it('without a connection, a preset starts Canva OAuth with PKCE, state and the scopes', async () => {
    stubFetch(canvaProvider());
    const response = await create();
    expect(response.status).toBe(302);
    const url = new URL(response.headers.location!);
    expect(url.origin + url.pathname).toBe('https://canva.test/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({response_type: 'code', client_id: 'canva-client', redirect_uri: 'http://localhost:8080/media-sources/canva/callback', code_challenge_method: 's256'});
    expect(url.searchParams.get('scope')).toBe('design:content:read design:content:write design:meta:read');
    expect(url.searchParams.get('state')!.length).toBeGreaterThanOrEqual(40);
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('the code challenge method comes from config', async () => {
    applyEnv({CANVA_CODE_CHALLENGE_METHOD: 'plain'});
    const url = new URL((await create()).headers.location!);
    expect(url.searchParams.get('code_challenge_method')).toBe('plain');
    expect(url.searchParams.get('code_challenge')!.length).toBe(96);
  });

  it('a missing or malformed nonce is rejected', async () => {
    for (const nonce of [undefined, 'short', 'has spaces and !! symbols']) {
      const response = await create({preset: 'square', nonce});
      expect(popupOf(response.headers.location!)).toMatchObject({source: 'canva', success: '0', message: 'canva_connect_failed'});
    }
    expect(await redis.keys('canva-oauth:*')).toEqual([]);
  });

  it('the shared prop carries the Canva presets from the enum, in order', async () => {
    const {sourceMenu, CANVA_PRESETS} = await import('../../services/media/sources/MediaSources.js');
    expect(sourceMenu().find(entry => entry.source === 'canva')!.presets).toEqual(CANVA_PRESETS);
    expect(CANVA_PRESETS.map(preset => [preset.value, preset.width, preset.height, preset.is_default])).toEqual([
      ['square', 1200, 1200, true],
      ['portrait_4_5', 1080, 1350, false],
      ['portrait_3_4', 1080, 1440, false],
      ['landscape', 1200, 627, false],
      ['story', 1080, 1920, false],
    ]);
  });

  it('an invalid preset is rejected', async () => {
    for (const preset of ['huge', undefined, '']) expect(popupOf((await create({preset, nonce: NONCE})).headers.location!).success).toBe('0');
    expect(await redis.keys('canva-oauth:*')).toEqual([]);
  });

  it('every Canva route is a 404 while Canva is not configured', async () => {
    applyEnv({CANVA_CLIENT_SECRET: undefined});
    expect((await create()).status).toBe(404);
    expect((await edit({media: crypto.randomUUID(), nonce: NONCE})).status).toBe(404);
    expect((await callback({state: 's', code: 'c'})).status).toBe(404);
    expect((await back('a.b.c')).status).toBe(404);
    expect((await request(app).get(`/workspaces/${workspaceId}/media/canva/returns/${NONCE}`).set('Cookie', cookie)).status).toBe(404);
    applyEnv({CANVA_ENABLED: 'false'});
    expect((await create()).status).toBe(404);
  });

  it('a user outside the workspace cannot open Canva', async () => {
    const stranger = await factories.createUserWithWorkspace();
    expect((await create(undefined, await sessionFor(stranger.user.id))).status).toBe(404);
    expect((await request(app).get(`/workspaces/${workspaceId}/media/canva/designs/create`).query({preset: 'square', nonce: NONCE})).status).toBe(401);
    expect(await redis.keys('canva-oauth:*')).toEqual([]);
  });

  it('a callback with a bad state renders a failed popup and connects nothing', async () => {
    stubFetch(canvaProvider());
    await create();
    expect(popupOf((await callback({state: 'forged', code: 'c1'})).headers.location!)).toMatchObject({source: 'canva', success: '0', message: 'canva_connect_failed'});
    expect(await prisma.mediaSourceConnection.count()).toBe(0);
    expect(tokenCalls()).toHaveLength(0);
  });

  it('a callback without a pending sign-in renders a failed popup', async () => {
    stubFetch(canvaProvider());
    expect(popupOf((await callback({code: 'c1'})).headers.location!).success).toBe('0');
    expect(popupOf((await request(app).get('/media-sources/canva/callback').query({state: 'x', code: 'c1'})).headers.location!).success).toBe('0');
    const state = stateOf(await create());
    await callback({state, code: 'c1'});
    expect(popupOf((await callback({state, code: 'c1'})).headers.location!).success).toBe('0');
  });

  it('a good callback stores one connection and opens a design at the preset size', async () => {
    stubFetch(canvaProvider());
    const state = stateOf(await create({preset: 'story', nonce: NONCE}));
    const response = await callback({state, code: 'c1'});
    expect(response.status).toBe(302);
    expect(response.headers.location).toMatch(/^https:\/\/www\.canva\.test\/design\/D1\/edit\?correlation_state=[A-Za-z0-9_-]{40,}$/);
    const rows = await prisma.mediaSourceConnection.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({userId, source: 'canva', externalUserId: 'U1', externalTeamId: 'T1'});
    const designCall = calls.find(call => call.url.endsWith('/designs') && call.method === 'POST')!;
    expect(JSON.parse(designCall.body!)).toEqual({type: 'type_and_asset', design_type: {type: 'custom', width: 1080, height: 1920}});
    const exchange = new URLSearchParams(tokenCalls()[0]!.body!);
    expect(Object.fromEntries(exchange)).toMatchObject({grant_type: 'authorization_code', code: 'c1', redirect_uri: 'http://localhost:8080/media-sources/canva/callback'});
    expect(tokenCalls()[0]!.headers.authorization).toBe(`Basic ${Buffer.from('canva-client:canva-secret').toString('base64')}`);
  });

  it('a failed code exchange renders a failed popup', async () => {
    stubFetch(canvaProvider(url => (url.pathname.endsWith('/oauth/token') ? jsonResponse({error: 'invalid_grant'}, 400) : undefined)));
    const state = stateOf(await create());
    expect(popupOf((await callback({state, code: 'bad'})).headers.location!)).toMatchObject({success: '0', message: 'canva_connect_failed'});
    expect(await prisma.mediaSourceConnection.count()).toBe(0);
  });

  it('a callback whose Canva user lookup fails renders a failed popup and stores no connection', async () => {
    stubFetch(canvaProvider(url => (url.pathname.endsWith('/users/me') ? new Response('no', {status: 500}) : undefined)));
    const state = stateOf(await create());
    expect(popupOf((await callback({state, code: 'c1'})).headers.location!).success).toBe('0');
    expect(await prisma.mediaSourceConnection.count()).toBe(0);
  });

  it('stored tokens are encrypted at rest and readable through the model', async () => {
    stubFetch(canvaProvider());
    await callback({state: stateOf(await create()), code: 'c1'});
    const row = (await prisma.mediaSourceConnection.findFirst())!;
    expect(row.accessToken).not.toContain(CANVA.access);
    expect(row.refreshToken).not.toContain(CANVA.refresh);
    expect(decryptSocialToken(row.accessToken, mediaSecretKey())).toBe(CANVA.access);
    expect(decryptSocialToken(row.refreshToken, mediaSecretKey())).toBe(CANVA.refresh);
  });

  it('a connected user goes straight to a new design; the connection is per user', async () => {
    stubFetch(canvaProvider());
    await connect();
    const response = await create();
    expect(response.headers.location).toContain('https://www.canva.test/design/D1/edit?correlation_state=');
    expect(calls.some(call => call.url.includes('/authorize'))).toBe(false);
    const mate = await factories.createUser();
    await prisma.membership.create({data: {userId: mate.id, workspaceId, role: 'MEMBER'}});
    expect((await create(undefined, await sessionFor(mate.id))).headers.location).toContain('https://canva.test/oauth/authorize');
  });

  it('an edit_url outside the configured editor hosts is never followed', async () => {
    await connect();
    for (const editUrl of ['https://evil.example/design/D1/edit', 'http://www.canva.test/design/D1/edit', 'https://user:pw@www.canva.test/x', 'https://www.canva.test\\@evil.example/x']) {
      stubFetch(canvaProvider((url, call) => (url.pathname.endsWith('/designs') && call.method === 'POST' ? canvaDesign('D1', editUrl) : undefined)));
      const response = await create();
      expect(popupOf(response.headers.location!)).toMatchObject({path: '/integrations/media-source', success: '0'});
    }
    expect(await redis.keys('canva-design:*')).toEqual([]);
  });

  it('an expired access token is refreshed and the rotated refresh token is saved', async () => {
    const row = await connect({expiresAt: new Date(Date.now() - 1000)});
    stubFetch(canvaProvider(url => (url.pathname.endsWith('/oauth/token') ? jsonResponse({access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 14_400}) : undefined)));
    expect(await CanvaClient.freshAccessToken(row.id)).toBe('new-access');
    const saved = (await prisma.mediaSourceConnection.findUnique({where: {id: row.id}}))!;
    expect(decryptSocialToken(saved.refreshToken, mediaSecretKey())).toBe('new-refresh');
    expect(saved.expiresAt.getTime()).toBeGreaterThan(Date.now() + 14_000_000);
    expect(Object.fromEntries(new URLSearchParams(tokenCalls()[0]!.body!))).toEqual({grant_type: 'refresh_token', refresh_token: CANVA.refresh});
  });

  it('a revoked refresh token deletes the connection and restarts OAuth in the popup', async () => {
    await connect({expiresAt: new Date(Date.now() - 1000)});
    stubFetch(canvaProvider(url => (url.pathname.endsWith('/oauth/token') ? jsonResponse({error: 'invalid_grant'}, 400) : undefined)));
    const response = await create();
    expect(response.headers.location).toContain('https://canva.test/oauth/authorize');
    expect(await prisma.mediaSourceConnection.count()).toBe(0);
  });

  it('a refused refresh does not delete a connection another worker already rotated', async () => {
    const row = await connect({expiresAt: new Date(Date.now() - 1000)});
    stubFetch(canvaProvider(async url => {
      if (!url.pathname.endsWith('/oauth/token')) return undefined;
      // Another worker spent the token first and saved the rotated one.
      await prisma.mediaSourceConnection.update({where: {id: row.id}, data: {accessToken: seal('rotated-access'), refreshToken: seal('rotated-refresh'), expiresAt: new Date(Date.now() + 3_600_000)}});
      return jsonResponse({error: 'invalid_grant'}, 400);
    }));
    expect(await CanvaClient.freshAccessToken(row.id)).toBe('rotated-access');
    expect(await prisma.mediaSourceConnection.count()).toBe(1);
  });

  it('a return with a valid JWT queues the export of the returned design', async () => {
    stubFetch(canvaProvider());
    const key = await openDesign();
    const response = await back(signJwt(claimsFor(key)));
    const popup = popupOf(response.headers.location!);
    expect(popup).toMatchObject({source: 'canva', nonce: NONCE, success: '1'});
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({name: 'export-canva', importId: popup.import_id});
    expect(openJob(queued[0]!.sealed)).toMatchObject({importId: popup.import_id, designId: 'D1', workspaceId, userId});
    expect(await findImport(popup.import_id!, userId, workspaceId)).toMatchObject({status: 'pending'});
  });

  it('the return fallback answers only its own user and workspace, once the return happened', async () => {
    stubFetch(canvaProvider());
    const fallback = (who = cookie, id = workspaceId) => request(app).get(`/workspaces/${id}/media/canva/returns/${NONCE}`).set('Cookie', who);
    expect((await fallback()).status).toBe(404);
    const popup = popupOf((await back(signJwt(claimsFor(await openDesign())))).headers.location!);
    expect((await fallback()).body.data).toEqual({import_id: popup.import_id, replaces: null});
    const stranger = await factories.createUserWithWorkspace();
    expect((await fallback(await sessionFor(stranger.user.id), stranger.workspace.id)).status).toBe(404);
    expect((await fallback(await sessionFor(stranger.user.id))).status).toBe(404);
    const mate = await factories.createUser();
    await prisma.membership.create({data: {userId: mate.id, workspaceId, role: 'MEMBER'}});
    expect((await fallback(await sessionFor(mate.id))).status).toBe(404);
  });

  it('a return that cannot be trusted renders a failed popup and queues nothing', async () => {
    stubFetch(canvaProvider());
    const key = await openDesign();
    const bad: Array<[string, string]> = [
      ['garbage', 'not-a-jwt'],
      ['forged signature', signJwt(claimsFor(key), {...keys.rotated, kid: 'key-1'})],
      ['expired', signJwt(claimsFor(key, {exp: Math.floor(Date.now() / 1000) - 5}))],
      ['wrong audience', signJwt(claimsFor(key, {aud: ['someone-else']}))],
      ['wrong type', signJwt(claimsFor(key, {type: 'other'}))],
      ['unknown correlation', signJwt(claimsFor('unknown-key'))],
      ['other canva user', signJwt(claimsFor(key, {sub: 'U2'}))],
      ['no design', signJwt(claimsFor(key, {design_id: ''}))],
    ];
    for (const [label, jwt] of bad) expect(popupOf((await back(jwt)).headers.location!), label).toMatchObject({source: 'canva', success: '0', message: 'canva_export_failed'});
    expect((await request(app).get('/media-sources/canva/return').query({correlation_jwt: signJwt(claimsFor(key))})).headers.location).toContain('success=0');
    expect(queued).toHaveLength(0);
  });

  it('a return JWT is single-use', async () => {
    stubFetch(canvaProvider());
    const jwt = signJwt(claimsFor(await openDesign(), {jti: 'once'}));
    expect(popupOf((await back(jwt)).headers.location!).success).toBe('1');
    expect(popupOf((await back(jwt)).headers.location!).success).toBe('0');
    expect(queued).toHaveLength(1);
  });

  it('a return after the user lost the workspace the design was opened in is refused', async () => {
    stubFetch(canvaProvider());
    const key = await openDesign();
    await prisma.membership.delete({where: {userId_workspaceId: {userId, workspaceId}}});
    expect(popupOf((await back(signJwt(claimsFor(key)))).headers.location!).success).toBe('0');
    expect(queued).toHaveLength(0);
  });

  it('a JWT signed with a rotated key refetches the keys once', async () => {
    let keyFetches = 0;
    stubFetch(canvaProvider(url => {
      if (url.pathname.endsWith('/connect/keys')) keyFetches += 1;
      return undefined;
    }, [keys.current]));
    const key = await openDesign();
    expect(popupOf((await back(signJwt(claimsFor(key)))).headers.location!).success).toBe('1');
    expect(keyFetches).toBe(1);
    // Canva rotates its key: the cached set no longer knows it, the keys are fetched again once.
    stubFetch(canvaProvider(url => {
      if (url.pathname.endsWith('/connect/keys')) keyFetches += 1;
      return undefined;
    }, [keys.current, keys.rotated]));
    const second = signJwt(claimsFor(await openDesign('secondnonce123456')), keys.rotated);
    expect(popupOf((await back(second)).headers.location!).success).toBe('1');
    expect(keyFetches).toBe(2);
    // A flood of unknown keys cannot make the server refetch more than once a minute.
    for (let i = 0; i < 3; i += 1) await back(signJwt(claimsFor('k'), {...keys.rotated, kid: `unknown-${i}`}));
    expect(keyFetches).toBe(2);
  });

  it('the connection is deleted with its user and there is no disconnect route', async () => {
    await connect();
    for (const path of ['disconnect', 'connection']) {
      expect((await request(app).delete(`/workspaces/${workspaceId}/media/canva/${path}`).set('Cookie', cookie)).status).toBe(404);
      expect((await request(app).post(`/media-sources/canva/${path}`).set('Cookie', cookie)).status).toBe(404);
    }
    await prisma.membership.deleteMany({where: {userId}});
    await prisma.user.delete({where: {id: userId}});
    expect(await prisma.mediaSourceConnection.count()).toBe(0);
  });
});

// Ported from TryPost: tests/Feature/Media/EditInCanvaTest.php.
describe('Edit in Canva', () => {
  const canvaMedia = async (designId: string | null = 'D1') =>
    prisma.media.create({
      data: {workspaceId, uploadToken: crypto.randomUUID(), type: 'image', path: `plunk/${workspaceId}/uploads/c.png`, originalFilename: 'canva-D1.png', mimeType: 'image/png', size: BigInt(10), meta: designId ? {source: 'canva', source_meta: {design_id: designId}} : {}},
    });

  it('editing a Canva media fetches a fresh edit url and remembers which media the return replaces', async () => {
    stubFetch(canvaProvider());
    await connect();
    const media = await canvaMedia();
    const response = await edit({media: media.id, nonce: NONCE});
    expect(response.headers.location).toContain('https://www.canva.test/design/D1/edit?correlation_state=');
    expect(calls.find(call => call.url.includes('/designs/D1'))!.method).toBe('GET');
    const stored = JSON.parse((await redis.get(`canva-design:${keyOf(response)}`))!);
    expect(stored).toMatchObject({userId, workspaceId, nonce: NONCE, replacesMediaId: media.id});
  });

  it('a teammate can reopen a Canva media another member brought into the workspace', async () => {
    stubFetch(canvaProvider());
    const mate = await factories.createUser();
    await prisma.membership.create({data: {userId: mate.id, workspaceId, role: 'MEMBER'}});
    await connect({}, mate.id);
    const media = await canvaMedia();
    expect((await edit({media: media.id, nonce: NONCE}, await sessionFor(mate.id))).headers.location).toContain('www.canva.test/design/D1/edit');
  });

  it('a refused edit renders the edit error in the popup instead of redirecting', async () => {
    stubFetch(canvaProvider());
    const media = await canvaMedia(null);
    expect(popupOf((await edit({media: media.id, nonce: NONCE})).headers.location!)).toMatchObject({success: '0', message: 'canva_edit_failed'});
    expect(popupOf((await edit({media: crypto.randomUUID(), nonce: NONCE})).headers.location!).message).toBe('canva_edit_failed');
    expect(popupOf((await edit({media: 'not-a-uuid', nonce: NONCE})).headers.location!).message).toBe('canva_edit_failed');
    const foreign = await factories.createUserWithWorkspace();
    const theirs = await prisma.media.create({data: {workspaceId: foreign.workspace.id, uploadToken: crypto.randomUUID(), type: 'image', path: 'x/y.png', originalFilename: 'y.png', mimeType: 'image/png', size: BigInt(1), meta: {source_meta: {design_id: 'D9'}}}});
    expect(popupOf((await edit({media: theirs.id, nonce: NONCE})).headers.location!).message).toBe('canva_edit_failed');
  });

  it('editing needs a nonce, createPost and Canva enabled', async () => {
    stubFetch(canvaProvider());
    await connect();
    const media = await canvaMedia();
    expect(popupOf((await edit({media: media.id})).headers.location!).success).toBe('0');
    const stranger = await factories.createUserWithWorkspace();
    expect((await edit({media: media.id, nonce: NONCE}, await sessionFor(stranger.user.id))).status).toBe(404);
    applyEnv({CANVA_ENABLED: 'false'});
    expect((await edit({media: media.id, nonce: NONCE})).status).toBe(404);
  });

  it('a design this Canva account cannot open renders the edit error in the popup', async () => {
    stubFetch(canvaProvider(url => (url.pathname.endsWith('/designs/D1') ? new Response('forbidden', {status: 403}) : undefined)));
    await connect();
    const media = await canvaMedia();
    expect(popupOf((await edit({media: media.id, nonce: NONCE})).headers.location!)).toMatchObject({success: '0', message: 'canva_edit_failed'});
  });

  it('without a connection, editing signs in first and then reopens the same design', async () => {
    stubFetch(canvaProvider());
    const media = await canvaMedia();
    const first = await edit({media: media.id, nonce: NONCE});
    expect(first.headers.location).toContain('https://canva.test/oauth/authorize');
    const reopened = await callback({state: stateOf(first), code: 'c1'});
    expect(reopened.headers.location).toContain('https://www.canva.test/design/D1/edit?correlation_state=');
    expect(await prisma.mediaSourceConnection.count()).toBe(1);
    expect(JSON.parse((await redis.get(`canva-design:${keyOf(reopened)}`))!).replacesMediaId).toBe(media.id);
  });

  it('a callback whose design cannot be opened renders the edit error', async () => {
    stubFetch(canvaProvider(url => (url.pathname.endsWith('/designs/D1') ? new Response('gone', {status: 404}) : undefined)));
    const media = await canvaMedia();
    const response = await callback({state: stateOf(await edit({media: media.id, nonce: NONCE})), code: 'c1'});
    expect(popupOf(response.headers.location!)).toMatchObject({success: '0', message: 'canva_edit_failed'});
  });

  it('the return of an edit carries the replaced media to the popup, the status and the fallback', async () => {
    stubFetch(canvaProvider());
    await connect();
    const media = await canvaMedia();
    const key = keyOf(await edit({media: media.id, nonce: NONCE}));
    const popup = popupOf((await back(signJwt(claimsFor(key)))).headers.location!);
    expect(popup).toMatchObject({success: '1', replaces: media.id});
    expect(await findImport(popup.import_id!, userId, workspaceId)).toMatchObject({replaces: media.id});
    expect((await request(app).get(`/workspaces/${workspaceId}/media/canva/returns/${NONCE}`).set('Cookie', cookie)).body.data).toEqual({import_id: popup.import_id, replaces: media.id});
  });

  it('a return whose replaced media left the workspace is refused and queues nothing', async () => {
    stubFetch(canvaProvider());
    await connect();
    const media = await canvaMedia();
    const key = keyOf(await edit({media: media.id, nonce: NONCE}));
    await prisma.media.delete({where: {id: media.id}});
    expect(popupOf((await back(signJwt(claimsFor(key)))).headers.location!).success).toBe('0');
    expect(queued).toHaveLength(0);
  });
});
