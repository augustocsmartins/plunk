import {createHash} from 'node:crypto';

import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {applyEnv, buildApp, bytesResponse, calls, flushRedis, JPEG, jsonResponse, MP4, queued, resetHarness, restoreEnv, sessionFor, storage, stubFetch} from './mediaSourcesHarness';

vi.mock('../../database/prisma.js', async () => ({prisma: (await import('../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../services/S3Service.js', async () => (await import('./mediaSourcesHarness')).s3Module());
vi.mock('../../services/media/MediaImportQueue.js', async importOriginal => (await import('./mediaSourcesHarness')).queueModule(importOriginal as never));
vi.mock('node:dns/promises', async () => (await import('./mediaSourcesHarness')).dnsModule());

const {MediaGoogle} = await import('../MediaGoogle.js');
const {MediaImport} = await import('../MediaImport.js');
const {processMediaImportJob, importRemoteMediaFailed} = await import('../../jobs/media-import-processor.js');
const {findImport, openJob} = await import('../../services/media/MediaImports.js');
const {GooglePhotosPicker} = await import('../../services/media/sources/GooglePhotos.js');
const {mediaSourceSettings, isSourceEnabled, downloadHosts} = await import('../../services/media/sources/MediaSources.js');
const {redis} = await import('../../database/redis.js');
const app = await buildApp(new MediaGoogle(), new MediaImport());
const prisma = getPrismaClient();

const TOKEN = 'ya29.secret-access-token';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const PHOTOS_SCOPE = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';
const NONCE = 'abcdefghijklmnop1234';
const bigint = (_key: string, value: unknown) => (typeof value === 'bigint' ? String(value) : value);
const sha = (value: string) => createHash('sha256').update(value).digest('base64url');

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
const start = (source: string, nonce: string | undefined = NONCE, who = cookie, id = workspaceId) => request(app).get(`/workspaces/${id}/media/google/start`).query({source, nonce}).set('Cookie', who);
const callback = (query: Record<string, string>, who = cookie) => request(app).get('/media-sources/google/callback').query(query).set('Cookie', who);
const claim = (nonce = NONCE, who = cookie, id = workspaceId) => request(app).post(`/workspaces/${id}/media/google/returns/${nonce}`).set('Cookie', who);
const stateOf = (response: request.Response) => new URL(response.headers.location!).searchParams.get('state')!;

const googleStub = (scope: string, extra: (url: URL, call: {method: string}) => Response | undefined = () => undefined) => (url: URL, call: {method: string}) => {
  const custom = extra(url, call);
  if (custom) return custom;
  if (url.host === 'oauth.google.test' && url.pathname === '/token') return jsonResponse({access_token: TOKEN, expires_in: 3600, scope});
  if (url.host === 'photos.google.test' && url.pathname === '/v1/sessions' && call.method === 'POST') {
    return jsonResponse({id: 'sess-1', pickerUri: 'https://photos.google.com/picker/xyz', pollingConfig: {pollInterval: '2.5s', timeoutIn: '300s'}});
  }
  return undefined;
};
const tokenCalls = () => calls.filter(call => call.url.includes('/token'));

// Ported from TryPost: tests/Feature/Media/GoogleMediaOAuthTest.php.
describe('Google media sign-in', () => {
  it('start redirects to the configured google authorize endpoint with the source scope, pkce, state and the configured redirect uri', async () => {
    for (const [source, scope] of [['google_drive', DRIVE_SCOPE], ['google_photos', PHOTOS_SCOPE]]) {
      const response = await start(source!);
      expect(response.status).toBe(302);
      const url = new URL(response.headers.location!);
      expect(url.origin + url.pathname).toBe('https://accounts.google.test/authorize');
      expect(Object.fromEntries(url.searchParams)).toMatchObject({client_id: 'google-client', redirect_uri: 'http://localhost:8080/media-sources/google/callback', response_type: 'code', scope, access_type: 'online', code_challenge_method: 'S256'});
      expect(url.searchParams.get('state')!.length).toBeGreaterThanOrEqual(40);
      expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
  });

  it('start rejects an unknown or disabled source and a malformed nonce', async () => {
    expect((await start('canva')).status).toBe(422);
    expect((await start('nope')).status).toBe(422);
    expect((await start('google_drive', 'short')).status).toBe(422);
    expect((await start('google_drive', 'bad nonce with spaces!!')).status).toBe(422);
    applyEnv({GOOGLE_PHOTOS_ENABLED: 'false'});
    expect((await start('google_photos')).status).toBe(422);
  });

  it('a user outside the workspace cannot start, finish or claim a google sign-in', async () => {
    const stranger = await factories.createUserWithWorkspace();
    const strangerCookie = await sessionFor(stranger.user.id);
    expect((await start('google_drive', NONCE, strangerCookie)).status).toBe(404);
    expect((await claim(NONCE, strangerCookie)).status).toBe(404);
    stubFetch(googleStub(DRIVE_SCOPE));
    const state = stateOf(await start('google_drive'));
    const finished = await callback({state, code: 'c1'}, strangerCookie);
    expect(popupOf(finished.headers.location!)).toMatchObject({success: '0', message: 'google_connect_failed'});
    expect(tokenCalls()).toHaveLength(0);
  });

  it('a callback whose state does not match renders a failed popup and exchanges nothing', async () => {
    stubFetch(googleStub(DRIVE_SCOPE));
    await start('google_drive');
    const response = await callback({state: 'forged-state', code: 'c1'});
    expect(popupOf(response.headers.location!)).toMatchObject({path: '/integrations/media-source', source: 'google_drive', success: '0', message: 'google_connect_failed'});
    expect((await callback({code: 'c1'})).headers.location).toContain('success=0');
    expect((await request(app).get('/media-sources/google/callback').query({state: 'x', code: 'c'})).headers.location).toContain('success=0');
    expect(tokenCalls()).toHaveLength(0);
  });

  it('a replayed callback is refused: the pending sign-in is single use', async () => {
    stubFetch(googleStub(DRIVE_SCOPE));
    const state = stateOf(await start('google_drive'));
    expect(popupOf((await callback({state, code: 'c1'})).headers.location!).success).toBe('1');
    expect(popupOf((await callback({state, code: 'c1'})).headers.location!)).toMatchObject({success: '0'});
    expect(tokenCalls()).toHaveLength(1);
  });

  it('a callback is refused for another user or after switching workspace', async () => {
    stubFetch(googleStub(DRIVE_SCOPE));
    const other = await factories.createUser();
    const state = stateOf(await start('google_drive'));
    expect(popupOf((await callback({state, code: 'c1'}, await sessionFor(other.id))).headers.location!).success).toBe('0');
    const second = stateOf(await start('google_drive'));
    await prisma.membership.delete({where: {userId_workspaceId: {userId, workspaceId}}});
    expect(popupOf((await callback({state: second, code: 'c1'})).headers.location!).success).toBe('0');
    expect(tokenCalls()).toHaveLength(0);
  });

  it('a denied consent renders a failed popup that says why', async () => {
    stubFetch(googleStub(DRIVE_SCOPE));
    const state = stateOf(await start('google_drive'));
    expect(popupOf((await callback({state, error: 'access_denied'})).headers.location!)).toMatchObject({success: '0', message: 'scope_not_granted'});
    expect(tokenCalls()).toHaveLength(0);
  });

  it('a token without the source scope is refused and nothing is kept', async () => {
    stubFetch(googleStub('openid email'));
    const state = stateOf(await start('google_drive'));
    expect(popupOf((await callback({state, code: 'c1'})).headers.location!)).toMatchObject({success: '0', message: 'scope_not_granted'});
    expect((await claim()).status).toBe(404);
    expect(await redis.keys('google-media-return:*')).toEqual([]);
  });

  it('a failed code exchange renders a failed popup', async () => {
    stubFetch(url => (url.pathname === '/token' ? jsonResponse({error: 'invalid_grant'}, 400) : undefined));
    const state = stateOf(await start('google_drive'));
    expect(popupOf((await callback({state, code: 'bad'})).headers.location!)).toMatchObject({success: '0', message: 'google_connect_failed'});
  });

  it('a source switched off between start and callback is refused', async () => {
    stubFetch(googleStub(DRIVE_SCOPE));
    const state = stateOf(await start('google_drive'));
    applyEnv({GOOGLE_DRIVE_ENABLED: 'false'});
    expect(popupOf((await callback({state, code: 'c1'})).headers.location!).success).toBe('0');
    expect(tokenCalls()).toHaveLength(0);
  });

  it('drive: the code is exchanged server-side and the composer claims the token once', async () => {
    stubFetch(googleStub(DRIVE_SCOPE));
    const started = await start('google_drive');
    const challenge = new URL(started.headers.location!).searchParams.get('code_challenge');
    const state = stateOf(started);
    const done = popupOf((await callback({state, code: 'c1'})).headers.location!);
    expect(done).toMatchObject({source: 'google_drive', nonce: NONCE, success: '1'});
    expect(JSON.stringify(done)).not.toContain(TOKEN);
    const exchange = new URLSearchParams(tokenCalls()[0]!.body!);
    expect(Object.fromEntries(exchange)).toMatchObject({grant_type: 'authorization_code', code: 'c1', client_id: 'google-client', client_secret: 'google-secret', redirect_uri: 'http://localhost:8080/media-sources/google/callback'});
    expect(sha(exchange.get('code_verifier')!)).toBe(challenge);

    const claimed = await claim();
    expect(claimed.status).toBe(200);
    expect(claimed.headers['cache-control']).toBe('no-store');
    expect(claimed.body.data).toMatchObject({source: 'google_drive', access_token: TOKEN});
    expect(claimed.body.data.expires_in).toBeGreaterThan(3500);
    expect((await claim()).status).toBe(404);
    const other = await factories.createUser();
    expect((await claim(NONCE, await sessionFor(other.id))).status).toBe(404);
  });

  it('drive: an unclaimed token is gone after ten minutes', async () => {
    stubFetch(googleStub(DRIVE_SCOPE));
    await callback({state: stateOf(await start('google_drive')), code: 'c1'});
    const ttl = await redis.ttl(`google-media-return:${userId}:${NONCE}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(600);
  });

  it('photos: the callback opens the picker session with the token it keeps and hands the composer only the session', async () => {
    stubFetch(googleStub(PHOTOS_SCOPE));
    const done = popupOf((await callback({state: stateOf(await start('google_photos')), code: 'c1'})).headers.location!);
    expect(done).toMatchObject({source: 'google_photos', success: '1', picker_uri: 'https://photos.google.com/picker/xyz'});
    const create = calls.find(call => call.url === 'https://photos.google.test/v1/sessions')!;
    expect(create.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const claimed = await claim();
    expect(claimed.body.data).toEqual({source: 'google_photos', session_id: 'sess-1', polling: {interval_ms: 2500, timeout_ms: 300_000}});
    expect(JSON.stringify(claimed.body)).not.toContain(TOKEN);
    expect(await GooglePhotosPicker.token(userId, 'sess-1')).toBe(TOKEN);
  });

  it('photos: the picker session lets the user pick as many items as configured, never more than a tray holds', async () => {
    const maxFor = async (configured: string) => {
      applyEnv({GOOGLE_PHOTOS_MAX_ITEMS: configured});
      calls.length = 0;
      await callback({state: stateOf(await start('google_photos')), code: 'c1'});
      return JSON.parse(calls.find(call => call.url === 'https://photos.google.test/v1/sessions')!.body!).pickingConfig.maxItemCount;
    };
    stubFetch(googleStub(PHOTOS_SCOPE));
    expect(await maxFor('4')).toBe('4');
    expect(await maxFor('50')).toBe('10');
    expect(await maxFor('0')).toBe('10');
  });

  it('photos: a picker api failure or a non-https picker uri renders a failed popup and keeps no token', async () => {
    stubFetch(googleStub(PHOTOS_SCOPE, url => (url.pathname === '/v1/sessions' ? new Response('no', {status: 500}) : undefined)));
    expect(popupOf((await callback({state: stateOf(await start('google_photos')), code: 'c1'})).headers.location!)).toMatchObject({success: '0', message: 'google_connect_failed'});
    stubFetch(googleStub(PHOTOS_SCOPE, url => (url.pathname === '/v1/sessions' ? jsonResponse({id: 'sess-2', pickerUri: 'http://photos.google.test/picker'}) : undefined)));
    expect(popupOf((await callback({state: stateOf(await start('google_photos')), code: 'c1'})).headers.location!).success).toBe('0');
    expect(await redis.keys('google-photos:*')).toEqual([]);
    expect((await claim()).status).toBe(404);
  });

  it('the token is in no queued payload, database table or plaintext cache write', async () => {
    stubFetch(googleStub(DRIVE_SCOPE, url => (url.hostname === 'drive.google.test' ? bytesResponse(JPEG) : undefined)));
    await callback({state: stateOf(await start('google_drive')), code: 'c1'});
    const imported = await request(app).post(`/workspaces/${workspaceId}/media/imports`).set('Cookie', cookie).send({source: 'google_drive', access_token: TOKEN, file: {id: 'file_1-A', name: 'a.jpg'}});
    expect(imported.status).toBe(202);
    for (const key of await redis.keys('*')) {
      const type = await redis.type(key);
      if (type === 'string') expect(await redis.get(key), key).not.toContain(TOKEN);
    }
    expect(JSON.stringify(queued)).not.toContain(TOKEN);
    expect(JSON.stringify(openJob(queued[0]!.sealed))).not.toContain(TOKEN);
    expect(JSON.stringify(await prisma.media.findMany(), bigint)).not.toContain(TOKEN);
    expect(JSON.stringify(imported.body)).not.toContain(TOKEN);
  });

  it('the claim route is throttled', async () => {
    for (let i = 0; i < 60; i += 1) expect((await claim()).status).toBe(404);
    expect((await claim()).status).toBe(429);
  });

  it('the pkce verifier is single use and a callback without it exchanges nothing', async () => {
    stubFetch(googleStub(DRIVE_SCOPE));
    const state = stateOf(await start('google_drive'));
    await redis.del(...(await redis.keys('google-media-oauth:*')));
    expect(popupOf((await callback({state, code: 'c1'})).headers.location!).success).toBe('0');
    expect(tokenCalls()).toHaveLength(0);
  });

  it('the verifier of a refused callback is dropped', async () => {
    stubFetch(googleStub(DRIVE_SCOPE));
    const other = await factories.createUser();
    const state = stateOf(await start('google_drive'));
    await callback({state, code: 'c1'}, await sessionFor(other.id));
    expect(await redis.keys('google-media-oauth:*')).toEqual([]);
    expect(popupOf((await callback({state, code: 'c1'})).headers.location!).success).toBe('0');
    expect(tokenCalls()).toHaveLength(0);
  });

  it('the callback is throttled per user', async () => {
    for (let i = 0; i < 30; i += 1) expect((await callback({state: `forged-${i}`, code: 'c'})).status).toBe(302);
    expect((await callback({state: 'forged-last', code: 'c'})).status).toBe(429);
  });
});

// Ported from TryPost: tests/Feature/Media/GoogleDriveImportTest.php.
describe('Google Drive import', () => {
  const driveFile = {id: 'file_1-A', name: 'holiday.jpg'};
  const pick = (overrides: Record<string, unknown> = {}, who = cookie) =>
    request(app).post(`/workspaces/${workspaceId}/media/imports`).set('Cookie', who).send({source: 'google_drive', access_token: TOKEN, file: driveFile, ...overrides});
  const runQueued = async () => {
    const job = queued.shift()!;
    await processMediaImportJob({name: job.name, data: {sealed: job.sealed}});
    return job.importId;
  };

  it('a file id that is not a plain drive id is rejected', async () => {
    for (const id of ['../x', 'a/b', 'a b', 'a?alt=media', '', 'a%2Fb']) expect((await pick({file: {id, name: 'x.jpg'}})).status).toBe(422);
    expect(queued).toHaveLength(0);
  });

  it('a files array is rejected', async () => {
    expect((await pick({files: [driveFile]})).status).toBe(422);
    expect((await pick({file: [driveFile]})).status).toBe(422);
  });

  it('the token and file are required and bounded', async () => {
    expect((await pick({access_token: undefined})).status).toBe(422);
    expect((await pick({access_token: 'x'.repeat(4097)})).status).toBe(422);
    expect((await pick({file: undefined})).status).toBe(422);
    expect((await pick({file: {id: 'a'}})).status).toBe(422);
    expect((await pick({file: {id: 'a', name: 'n'.repeat(256)}})).status).toBe(422);
    expect((await pick({file: {id: 'a', name: 'n', url: 'https://evil.example'}})).status).toBe(422);
    expect((await pick({access_token: 'x'.repeat(4096)})).status).toBe(202);
  });

  it('a picked file is downloaded with the bearer token from the configured drive host into a temporary upload', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const importId = await (async () => {
      expect((await pick()).status).toBe(202);
      return runQueued();
    })();
    expect(calls[0]!.url).toBe('https://drive.google.test/drive/v3/files/file_1-A?alt=media&supportsAllDrives=true');
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const entry = await findImport(importId, userId, workspaceId);
    expect(entry?.status).toBe('done');
    const row = await prisma.media.findFirst({where: {id: entry!.mediaId!}});
    expect(row).toMatchObject({originalFilename: 'holiday.jpg', mimeType: 'image/jpeg', postId: null});
    expect(row!.meta).toMatchObject({source: 'google_drive', source_meta: {file_id: 'file_1-A'}});
  });

  it('the access token stays out of the response, the queued job, every table and the cache once used', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const response = await pick();
    expect(JSON.stringify(response.body)).not.toContain(TOKEN);
    expect(JSON.stringify(queued)).not.toContain(TOKEN);
    expect(JSON.stringify(openJob(queued[0]!.sealed))).not.toContain(TOKEN);
    await runQueued();
    for (const key of await redis.keys('*')) {
      if ((await redis.type(key)) === 'string') expect(await redis.get(key), key).not.toContain(TOKEN);
    }
    expect(await redis.keys('media-import-headers:*')).toEqual([]);
    expect(JSON.stringify(await prisma.media.findMany(), bigint)).not.toContain(TOKEN);
  });

  it('the stashed token is dropped when the import fails', async () => {
    stubFetch(() => new Response('gone', {status: 404}));
    await pick();
    const importId = await runQueued();
    expect((await findImport(importId, userId, workspaceId))?.reason).toBe('unreachable');
    expect(await redis.exists(`media-import-headers:${importId}`)).toBe(0);
  });

  it('the stashed token is dropped when the job fails or the user lost access', async () => {
    stubFetch(() => bytesResponse(JPEG));
    storage.failPut = true;
    const first = (await pick()).body.data.import_id;
    await expect(runQueued()).rejects.toThrow();
    expect(await redis.exists(`media-import-headers:${first}`)).toBe(0);
    storage.failPut = false;
    const second = (await pick()).body.data.import_id;
    await prisma.membership.delete({where: {userId_workspaceId: {userId, workspaceId}}});
    await runQueued();
    expect(await redis.exists(`media-import-headers:${second}`)).toBe(0);
    expect((await findImport(second, userId, workspaceId))?.status).toBe('failed');
    const third = (await (async () => {
      await redis.set('media-import-headers:zzz', 'sealed');
      await importRemoteMediaFailed({importId: 'zzz', workspaceId, userId, file: {url: 'https://x', filename: 'x'}, types: ['image']});
      return 'zzz';
    })());
    expect(await redis.exists(`media-import-headers:${third}`)).toBe(0);
  });

  it('the bearer token is not forwarded on a redirect to googleusercontent', async () => {
    stubFetch(url => (url.hostname === 'drive.google.test' ? new Response(null, {status: 302, headers: {Location: 'https://doc-1.googleusercontent.test/blob'}}) : bytesResponse(JPEG)));
    await pick();
    await runQueued();
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(calls[1]!.url).toBe('https://doc-1.googleusercontent.test/blob');
    expect(calls[1]!.headers.authorization).toBeUndefined();
  });

  it('google drive is not importable or offered when its flag is off, even with the keys set', async () => {
    applyEnv({GOOGLE_DRIVE_ENABLED: 'false'});
    expect(isSourceEnabled('google_drive')).toBe(false);
    expect((await pick()).status).toBe(422);
    expect((await request(app).get(`/workspaces/${workspaceId}/media/google/start`).query({source: 'google_drive', nonce: NONCE}).set('Cookie', cookie)).status).toBe(422);
  });

  it('google drive is not importable or offered with only the login google client', async () => {
    applyEnv({GOOGLE_MEDIA_CLIENT_ID: undefined, GOOGLE_MEDIA_CLIENT_SECRET: undefined, GOOGLE_MEDIA_API_KEY: undefined});
    process.env.GOOGLE_OAUTH_CLIENT = 'login-client';
    process.env.GOOGLE_OAUTH_SECRET = 'login-secret';
    try {
      expect(isSourceEnabled('google_drive')).toBe(false);
      expect(isSourceEnabled('google_photos')).toBe(false);
      expect((await pick()).status).toBe(422);
    } finally {
      delete process.env.GOOGLE_OAUTH_CLIENT;
      delete process.env.GOOGLE_OAUTH_SECRET;
    }
    applyEnv({GOOGLE_MEDIA_API_KEY: undefined});
    expect(isSourceEnabled('google_drive')).toBe(false);
    applyEnv({GOOGLE_MEDIA_APP_ID: undefined});
    expect(isSourceEnabled('google_drive')).toBe(false);
  });

  it('the drive url is built only from the configured host and a plain id', async () => {
    const {driveRemoteFile} = await import('../../services/media/sources/GoogleMedia.js');
    const built = driveRemoteFile(TOKEN, {id: 'abc_DEF-1', name: 'a.png'});
    expect(new URL(built.url).host).toBe(new URL(mediaSourceSettings().googleDrive.api).host);
    expect(built.allowedHosts).toEqual(['drive.google.test', '*.googleusercontent.test']);
    expect(() => driveRemoteFile(TOKEN, {id: '../../etc'})).toThrow();
    expect(() => driveRemoteFile(TOKEN, {id: 'a?x=1'})).toThrow();
  });
});

// Ported from TryPost: tests/Feature/Media/GooglePhotosTest.php.
describe('Google Photos picker', () => {
  const SESSION = 'sess-1';
  const item = (id: string, extra: Record<string, unknown> = {}) => ({id, type: 'PHOTO', mediaFile: {baseUrl: `https://lh3.googleusercontent.test/${id}`, filename: `${id}.jpg`}, ...extra});
  const video = (id: string, status = 'READY') => ({id, type: 'VIDEO', mediaFile: {baseUrl: `https://video-downloads.googleusercontent.test/${id}`, filename: `${id}.mp4`, mediaFileMetadata: {videoMetadata: {processingStatus: status}}}});
  const sessions = (who = cookie, id = workspaceId) => ({
    get: (session = SESSION) => request(app).get(`/workspaces/${id}/media/google-photos/sessions/${session}`).set('Cookie', who),
    del: (session = SESSION) => request(app).delete(`/workspaces/${id}/media/google-photos/sessions/${session}`).set('Cookie', who),
  });
  const importSession = (session = SESSION, who = cookie) => request(app).post(`/workspaces/${workspaceId}/media/imports`).set('Cookie', who).send({source: 'google_photos', session_id: session});
  const provider = (pages: unknown[][] = [[item('p1')]], extra: (url: URL, call: {method: string}) => Response | undefined = () => undefined) => {
    let page = 0;
    stubFetch((url, call) => {
      const custom = extra(url, call);
      if (custom) return custom;
      if (url.host === 'photos.google.test' && url.pathname === '/v1/mediaItems') {
        const items = pages[page] ?? [];
        page += 1;
        return jsonResponse({mediaItems: items, ...(page < pages.length ? {nextPageToken: `page-${page}`} : {})});
      }
      if (url.host === 'photos.google.test' && url.pathname.startsWith('/v1/sessions/') && call.method === 'GET') return jsonResponse({mediaItemsSet: true, pollingConfig: {pollInterval: '3s', timeoutIn: '60s'}});
      if (url.host === 'photos.google.test' && call.method === 'DELETE') return new Response(null, {status: 200});
      if (url.hostname.endsWith('googleusercontent.test')) return bytesResponse(url.pathname.endsWith('v1') ? MP4 : url.host.startsWith('video') ? MP4 : JPEG);
      return undefined;
    });
  };
  const open = async () => {
    await GooglePhotosPicker.rememberToken(userId, SESSION, TOKEN, 3600);
  };
  const runAll = async () => {
    const ids: string[] = [];
    while (queued.length > 0) {
      const job = queued.shift()!;
      ids.push(job.importId);
      await processMediaImportJob({name: job.name, data: {sealed: job.sealed}}).catch(() => undefined);
    }
    return ids;
  };

  it('polling a session reads it on the configured picker api with the stored token', async () => {
    provider();
    await open();
    const response = await sessions().get();
    expect(response.body.data).toEqual({session_id: SESSION, media_items_set: true, polling: {interval_ms: 3000, timeout_ms: 60_000}});
    expect(calls[0]!.url).toBe('https://photos.google.test/v1/sessions/sess-1');
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('the sessions store route is gone: sessions are only opened by the google sign-in callback', async () => {
    expect((await request(app).post(`/workspaces/${workspaceId}/media/google-photos/sessions`).set('Cookie', cookie).send({})).status).toBe(404);
  });

  it('another user cannot poll or import a session', async () => {
    provider();
    await open();
    const other = await factories.createUser();
    await prisma.membership.create({data: {userId: other.id, workspaceId, role: 'MEMBER'}});
    const theirs = await sessionFor(other.id);
    expect((await sessions(theirs).get()).status).toBe(404);
    expect((await importSession(SESSION, theirs)).status).toBe(422);
    expect(queued).toHaveLength(0);
  });

  it('an unknown or malformed session id is rejected', async () => {
    provider();
    expect((await sessions().get('unknown')).status).toBe(404);
    expect((await sessions().get('.bad')).status).toBe(404);
    expect((await importSession('unknown')).status).toBe(422);
    expect((await importSession('has space')).status).toBe(422);
  });

  it('the token is cached encrypted for at most an hour', async () => {
    await GooglePhotosPicker.rememberToken(userId, SESSION, TOKEN, 99_999);
    const key = `google-photos:${userId}:${SESSION}`;
    expect(await redis.get(key)).not.toContain(TOKEN);
    expect(await redis.ttl(key)).toBeLessThanOrEqual(3600);
    await GooglePhotosPicker.rememberToken(userId, 'short', TOKEN, 90);
    expect(await redis.ttl(`google-photos:${userId}:short`)).toBeLessThanOrEqual(90);
  });

  it('the token is in no response, queued job or database table', async () => {
    provider();
    await open();
    const polled = await sessions().get();
    const started = await importSession();
    expect(JSON.stringify([polled.body, started.body, queued])).not.toContain(TOKEN);
    expect(JSON.stringify(openJob(queued[0]!.sealed))).not.toContain(TOKEN);
    await runAll();
    expect(JSON.stringify(await prisma.media.findMany(), bigint)).not.toContain(TOKEN);
  });

  it('a picked photo is downloaded with =d and the session is deleted and forgotten', async () => {
    provider([[item('p1')]]);
    await open();
    const [id] = (await importSession()).body.data.import_ids;
    await runAll();
    const download = calls.find(call => call.url.includes('googleusercontent'))!;
    expect(download.url).toBe('https://lh3.googleusercontent.test/p1=d');
    expect(download.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect((await findImport(id, userId, workspaceId))?.status).toBe('done');
    expect(calls.some(call => call.method === 'DELETE' && call.url === 'https://photos.google.test/v1/sessions/sess-1')).toBe(true);
    expect(await GooglePhotosPicker.token(userId, SESSION)).toBeNull();
  });

  it('a ready video is downloaded with =dv', async () => {
    provider([[video('v1')]]);
    await open();
    const [id] = (await importSession()).body.data.import_ids;
    await runAll();
    expect(calls.find(call => call.url.includes('video-downloads'))!.url).toBe('https://video-downloads.googleusercontent.test/v1=dv');
    const entry = await findImport(id, userId, workspaceId);
    expect(entry?.status).toBe('done');
    expect((await prisma.media.findFirst({where: {id: entry!.mediaId!}}))!.type).toBe('video');
  });

  it('an item that cannot be imported fails the import with a reason and still cleans up', async () => {
    provider([[item('p1')]], url => (url.hostname.endsWith('googleusercontent.test') ? new Response('gone', {status: 410}) : undefined));
    await open();
    const [id] = (await importSession()).body.data.import_ids;
    await runAll();
    expect(await findImport(id, userId, workspaceId)).toMatchObject({status: 'failed', reason: 'unreachable'});
    expect(await GooglePhotosPicker.token(userId, SESSION)).toBeNull();
  });

  it('every picked item becomes its own import, in the order the user picked them', async () => {
    provider([[item('a'), item('b'), item('c')]]);
    await open();
    const response = await importSession();
    expect(response.status).toBe(202);
    const ids = response.body.data.import_ids as string[];
    expect(ids).toHaveLength(3);
    expect(response.body.data.import_id).toBe(ids[0]);
    expect(queued.map(job => job.importId)).toEqual(ids);
    expect(queued.map(job => openJob<{file: {sourceMeta: {media_item_id: string}}}>(job.sealed).file.sourceMeta.media_item_id)).toEqual(['a', 'b', 'c']);
  });

  it('an item that cannot be imported fails only its own tile', async () => {
    provider([[item('a'), video('v1', 'PROCESSING'), item('c')]]);
    await open();
    const ids = (await importSession()).body.data.import_ids as string[];
    expect(await findImport(ids[1]!, userId, workspaceId)).toMatchObject({status: 'failed', reason: 'video_not_ready'});
    expect(queued).toHaveLength(2);
    await runAll();
    expect((await findImport(ids[0]!, userId, workspaceId))?.status).toBe('done');
    expect((await findImport(ids[2]!, userId, workspaceId))?.status).toBe('done');
  });

  it('the token and the session outlive the first finished item until the last one is done', async () => {
    provider([[item('a'), item('b')]]);
    await open();
    await importSession();
    const [first, second] = [queued[0]!, queued[1]!];
    await processMediaImportJob({name: first.name, data: {sealed: first.sealed}});
    expect(await GooglePhotosPicker.token(userId, SESSION)).toBe(TOKEN);
    expect(calls.some(call => call.method === 'DELETE')).toBe(false);
    await processMediaImportJob({name: second.name, data: {sealed: second.sealed}});
    expect(await GooglePhotosPicker.token(userId, SESSION)).toBeNull();
    expect(calls.filter(call => call.method === 'DELETE')).toHaveLength(1);
  });

  it('every page of picked items is read, up to the configured maximum', async () => {
    applyEnv({GOOGLE_PHOTOS_MAX_ITEMS: '5'});
    provider([[item('a'), item('b'), item('c')], [item('d'), item('e'), item('f')], [item('never')]]);
    await open();
    const ids = (await importSession()).body.data.import_ids as string[];
    expect(ids).toHaveLength(5);
    expect(calls.filter(call => call.url.includes('/mediaItems'))).toHaveLength(2);
    expect(new URL(calls[1]!.url).searchParams.get('pageToken')).toBe('page-1');
  });

  it('a session that cannot be read starts one failed import and is discarded', async () => {
    provider([], url => (url.pathname === '/v1/mediaItems' ? new Response('no', {status: 500}) : undefined));
    await open();
    const response = await importSession();
    expect(response.body.data.import_ids).toHaveLength(1);
    expect(await findImport(response.body.data.import_id, userId, workspaceId)).toMatchObject({status: 'failed', reason: 'session_expired'});
    expect(await GooglePhotosPicker.token(userId, SESSION)).toBeNull();
    expect(queued).toHaveLength(0);
  });

  it('a session whose token expired before the job ran fails as expired', async () => {
    provider([[item('a')]]);
    await open();
    const [id] = (await importSession()).body.data.import_ids;
    await GooglePhotosPicker.forget(userId, SESSION);
    await runAll();
    expect(await findImport(id, userId, workspaceId)).toMatchObject({status: 'failed', reason: 'session_expired'});
  });

  it('google photos is hidden and its routes are missing when the flag is off, even with every google media key', async () => {
    provider();
    await open();
    applyEnv({GOOGLE_PHOTOS_ENABLED: 'false'});
    expect(isSourceEnabled('google_photos')).toBe(false);
    expect((await sessions().get()).status).toBe(404);
    expect((await sessions().del()).status).toBe(404);
    expect((await importSession()).status).toBe(422);
    const menu = await request(app).get(`/workspaces/${workspaceId}/media/google/start`).query({source: 'google_photos', nonce: NONCE}).set('Cookie', cookie);
    expect(menu.status).toBe(422);
  });

  it('the shipped config leaves google photos off and allows only the photos download hosts', async () => {
    const shipped = {API_URI: 'http://localhost:8080', GOOGLE_MEDIA_CLIENT_ID: 'id', GOOGLE_MEDIA_CLIENT_SECRET: 'secret'} as NodeJS.ProcessEnv;
    expect(mediaSourceSettings(shipped).googlePhotos.enabled).toBe(false);
    expect(isSourceEnabled('google_photos', shipped)).toBe(false);
    expect(downloadHosts('google_photos', shipped)).toEqual(['lh3.googleusercontent.com', 'lh4.googleusercontent.com', 'lh5.googleusercontent.com', 'lh6.googleusercontent.com', 'video-downloads.googleusercontent.com']);
    expect(downloadHosts('google_drive', shipped)).toEqual(['www.googleapis.com', '*.googleusercontent.com']);
  });

  it('a user outside the workspace cannot open, poll or discard a session', async () => {
    provider();
    await open();
    const stranger = await sessionFor((await factories.createUserWithWorkspace()).user.id);
    expect((await sessions(stranger).get()).status).toBe(404);
    expect((await sessions(stranger).del()).status).toBe(404);
    expect((await importSession(SESSION, stranger)).status).toBe(404);
    expect((await request(app).get(`/workspaces/${workspaceId}/media/google-photos/sessions/${SESSION}`)).status).toBe(401);
    expect(await GooglePhotosPicker.token(userId, SESSION)).toBe(TOKEN);
  });

  it('a cancelled session is deleted at google and forgotten, and only by its owner', async () => {
    provider();
    await open();
    const other = await factories.createUser();
    await prisma.membership.create({data: {userId: other.id, workspaceId, role: 'MEMBER'}});
    expect((await sessions(await sessionFor(other.id)).del()).status).toBe(404);
    expect(await GooglePhotosPicker.token(userId, SESSION)).toBe(TOKEN);
    expect((await sessions().del()).status).toBe(204);
    expect(await GooglePhotosPicker.token(userId, SESSION)).toBeNull();
    expect(calls.some(call => call.method === 'DELETE' && call.url.endsWith('/v1/sessions/sess-1'))).toBe(true);
  });

  it('polling a session is throttled per user', async () => {
    provider();
    await open();
    for (let i = 0; i < 60; i += 1) expect((await sessions().get()).status).toBe(200);
    expect((await sessions().get()).status).toBe(429);
  });

  it('a job killed by its timeout still releases its item, and a double release counts once', async () => {
    provider([[item('a'), item('b')]]);
    await open();
    await importSession();
    const [first, second] = [queued[0]!, queued[1]!];
    await importRemoteMediaFailed(openJob(first.sealed));
    await importRemoteMediaFailed(openJob(first.sealed));
    expect(await GooglePhotosPicker.token(userId, SESSION)).toBe(TOKEN);
    expect((await findImport(first.importId, userId, workspaceId))?.reason).toBe('unreachable');
    await importRemoteMediaFailed(openJob(second.sealed));
    expect(await GooglePhotosPicker.token(userId, SESSION)).toBeNull();
  });

  it('reading picked items stops at an empty page and never pages past the item cap', async () => {
    provider([[item('a')], [], [item('never')]]);
    await open();
    expect((await importSession()).body.data.import_ids).toHaveLength(1);
    expect(calls.filter(call => call.url.includes('/mediaItems'))).toHaveLength(2);
    applyEnv({GOOGLE_PHOTOS_MAX_ITEMS: '3'});
    calls.length = 0;
    provider([Array.from({length: 4}, (_, i) => item(`i${i}`)), [item('past')]]);
    await open();
    expect((await importSession()).body.data.import_ids).toHaveLength(3);
    expect(calls.filter(call => call.url.includes('/mediaItems'))).toHaveLength(1);
  });
});
