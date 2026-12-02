import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {redis} from '../../database/redis.js';
import {jwt} from '../../middleware/auth.js';
import {account, buildApp, prisma, setup} from '../../services/posts/__tests__/support';
import {encryptSocialToken} from '../../services/social/socialTokenCrypto.js';

const KEY = 'a'.repeat(64);
const GRAPH = 'https://graph.facebook.com/v25.0';

vi.mock('../../app/instagramConfig.js', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadInstagramConfig: () => ({appId: '1', appSecret: 's', facebookAppSecret: 's', graphApiVersion: 'v25.0', tokenEncryptionKey: 'a'.repeat(64), facebook: {appId: '2', appSecret: 's', graphApiVersion: 'v25.0', redirectUri: 'https://x.test/cb'}}),
}));
const {LOOKUPS_PER_MINUTE} = await import('../../services/social/InstagramAudio.js');

const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;

type Handler = (url: URL) => {status?: number; body: unknown} | undefined;
const calls: URL[] = [];
const headers: Array<Record<string, string>> = [];
let handlers: Handler[] = [];
const respond = (match: (url: URL) => boolean, body: unknown, status = 200): Handler => url => (match(url) ? {status, body} : undefined);
const onAudio = (type: string | null, body: unknown, status = 200): Handler => respond(url => url.pathname.endsWith('/ig_audio') && (type === null || url.searchParams.get('audio_type') === type), body, status);

beforeEach(async () => {
  calls.length = 0;
  headers.length = 0;
  handlers = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push(url);
    headers.push((init?.headers ?? {}) as Record<string, string>);
    const hit = handlers.map(handler => handler(url)).find(Boolean);
    return new Response(JSON.stringify(hit?.body ?? {}), {status: hit?.status ?? 200, headers: {'Content-Type': 'application/json'}});
  });
  const keys = await redis.keys('instagram*');
  if (keys.length > 0) await redis.del(...keys);
});
afterEach(() => vi.unstubAllGlobals());

const connect = (workspaceId: string, overrides: Record<string, unknown> = {}) =>
  account(workspaceId, {metaLogin: 'UNIFIED', platformUserId: 'ig_1', accessToken: encryptSocialToken('page-token', KEY), tokenExpiresAt: null, ...overrides});
const audio = (workspaceId: string, userId: string, accountId: string, query: Record<string, unknown> = {}) =>
  request(app).get(`/workspaces/${workspaceId}/social-channels/${accountId}/instagram/audio`).query(query).set('Cookie', cookie(userId));
const one = (workspaceId: string, userId: string, accountId: string, audioId: string) =>
  request(app).get(`/workspaces/${workspaceId}/social-channels/${accountId}/instagram/audio/${audioId}`).set('Cookie', cookie(userId));
const track = (id: string, extra: Record<string, unknown> = {}) => ({audio_id: id, title: id, ...extra});

// Ported from TryPost: tests/Feature/Instagram/InstagramAudioControllerTest.php.
describe('GET social-channels/:accountId/instagram/audio', () => {
  it('searches instagram music for an account connected through facebook', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(onAudio(null, {audio: [{audio_id: '1234567890', title: 'Song', display_artist: 'Band', cover_artwork_thumbnail_uri: 'https://example.com/cover.jpg', duration_in_ms: 30000, download_url: 'https://example.com/preview.mp3', audio_type: 'music'}]}));
    const res = await audio(workspace.id, user.id, ig.id, {q: 'song'});
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{id: '1234567890', type: 'music', title: 'Song', artist: 'Band', cover_url: 'https://example.com/cover.jpg', duration_ms: 30000, preview_url: 'https://example.com/preview.mp3'}]);
    expect(calls.map(url => url.searchParams.get('audio_type')).sort()).toEqual(['music', 'original_sound']);
    expect(calls.every(url => url.origin + url.pathname === `${GRAPH}/ig_audio` && url.searchParams.get('user_id') === 'ig_1' && url.searchParams.get('search_query') === 'song')).toBe(true);
    expect(headers.every(header => header.Authorization === 'Bearer page-token')).toBe(true);
  });

  it('lists original sounds by their creator when music is unavailable', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(onAudio('music', {error: {code: 10}}, 400), onAudio('original_sound', {audio: [{audio_id: 'sound-1', title: 'Original audio', ig_username: 'creator', profile_picture_url: 'https://example.com/creator.jpg', duration_in_ms: 10000}]}));
    const res = await audio(workspace.id, user.id, ig.id);
    expect(res.body.data).toEqual([{id: 'sound-1', type: null, title: 'Original audio', artist: 'creator', cover_url: 'https://example.com/creator.jpg', duration_ms: 10000, preview_url: null}]);
  });

  it('lists trending music without a search', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(onAudio(null, {audio: []}));
    expect((await audio(workspace.id, user.id, ig.id)).body.data).toEqual([]);
    expect(calls.every(url => !url.searchParams.has('search_query'))).toBe(true);
  });

  it('reports a failed instagram music search', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(onAudio(null, {error: {code: 10}}, 400));
    const res = await audio(workspace.id, user.id, ig.id);
    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual([expect.objectContaining({field: 'q', code: 'posts.form.instagram.music.search_failed'})]);
  });

  it('asks an instagram account connected without facebook to link it, and offers no audio to another network', async () => {
    const {workspace, user} = await setup();
    const direct = await connect(workspace.id, {metaLogin: 'INSTAGRAM'});
    const other = await connect(workspace.id, {platform: 'FACEBOOK'});
    const res = await audio(workspace.id, user.id, direct.id);
    expect(res.status).toBe(422);
    expect(res.body.errors[0]).toMatchObject({field: 'q', code: 'posts.form.instagram.music.requires_facebook'});
    expect((await audio(workspace.id, user.id, other.id)).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it('serves a repeated search from the cache', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(onAudio(null, {audio: [track('music-1', {audio_type: 'music'})]}));
    await audio(workspace.id, user.id, ig.id, {q: ' Track '});
    const sent = calls.length;
    const again = await audio(workspace.id, user.id, ig.id, {q: 'track'});
    expect(again.body.data).toMatchObject([{id: 'music-1', type: 'music'}]);
    expect(calls).toHaveLength(sent);
  });

  it('searches one catalogue when a type is given and rejects an unknown one', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(onAudio(null, {audio: []}));
    expect((await audio(workspace.id, user.id, ig.id, {type: 'music'})).status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.searchParams.get('audio_type')).toBe('music');
    expect((await audio(workspace.id, user.id, ig.id, {type: 'bogus'})).status).toBe(422);
    expect((await audio(workspace.id, user.id, ig.id, {q: 'x'.repeat(101)})).status).toBe(422);
  });

  it('refuses lookups past the workspace allowance without calling instagram', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(onAudio(null, {audio: []}));
    for (let lookup = 1; lookup <= LOOKUPS_PER_MINUTE; lookup++) expect((await audio(workspace.id, user.id, ig.id, {q: `song ${lookup}`})).status).toBe(200);
    const before = calls.length;
    const res = await audio(workspace.id, user.id, ig.id, {q: 'one more'});
    expect(res.status).toBe(429);
    expect(res.body.code ?? res.body.name ?? res.body.message).toBeDefined();
    expect(calls).toHaveLength(before);
    expect(before).toBe(LOOKUPS_PER_MINUTE * 2);
  });

  it('hides an account from another workspace and refuses a stranger', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const theirs = await connect(foreign.id);
    expect((await audio(workspace.id, user.id, theirs.id)).status).toBe(404);
    const {user: stranger} = await setup();
    const mine = await connect(workspace.id);
    expect((await audio(workspace.id, stranger.id, mine.id)).status).toBe(404);
    expect(calls).toEqual([]);
    expect((await request(app).get(`/workspaces/${workspace.id}/social-channels/${mine.id}/instagram/audio`)).status).toBe(401);
  });

  it('keeps only the music naming the searched words, before original sounds', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(
      onAudio('music', {audio: [track('unrelated', {title: 'Grudge', display_artist: 'Tash'}), track('match', {title: 'In Da Club', display_artist: '50 Cent'})]}),
      onAudio('original_sound', {audio: [track('sound-1', {title: 'Candy Shop 50 Cent', ig_username: 'creator', profile_picture_url: 'https://example.com/c.jpg'})]}),
    );
    const res = await audio(workspace.id, user.id, ig.id, {q: '50 cent'});
    expect(res.body.data.map((row: {id: string}) => row.id)).toEqual(['match', 'sound-1']);
  });

  it('shows the creator picture of an original sound as its cover and looks it up once', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(
      onAudio('music', {audio: []}),
      onAudio('original_sound', {audio: [track('sound-1', {title: 'In Da Club - 50 Cent', ig_username: 'leveviolao'})]}),
      respond(url => url.pathname.endsWith('/sound-1'), {audio_id: 'sound-1', profile_picture_url: 'https://example.com/leveviolao.jpg'}),
    );
    const first = await audio(workspace.id, user.id, ig.id, {q: '50 cent'});
    expect(first.body.data[0].cover_url).toBe('https://example.com/leveviolao.jpg');
    expect((await audio(workspace.id, user.id, ig.id, {q: '50 cent'})).body.data[0].cover_url).toBe('https://example.com/leveviolao.jpg');
    expect(calls).toHaveLength(3);
  });

  it('looks up creator pictures for the first ten original sounds and remembers a failed lookup', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    const sounds = Array.from({length: 12}, (_, i) => track(`sound-${i + 1}`, {title: `Sound ${i + 1}`, ig_username: `creator${i + 1}`}));
    handlers.push(onAudio('music', {audio: []}), onAudio('original_sound', {audio: sounds}), respond(url => /\/sound-\d+$/.test(url.pathname), {error: {code: 1}}, 500));
    expect((await audio(workspace.id, user.id, ig.id, {q: 'sound'})).status).toBe(200);
    expect((await audio(workspace.id, user.id, ig.id, {q: 'sound again'})).status).toBe(200);
    expect(calls).toHaveLength(2 + 10 + 2);
  });

  it('keeps a search missing a catalogue for a minute only', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(onAudio('music', {error: {code: 2}}, 500), onAudio('original_sound', {audio: []}));
    await audio(workspace.id, user.id, ig.id, {q: 'song'});
    const cached = await redis.keys(`instagram:audio-search:${ig.id}:*`);
    expect(cached).toHaveLength(1);
    expect(await redis.ttl(cached[0]!)).toBeLessThanOrEqual(60);
    await audio(workspace.id, user.id, ig.id, {q: 'song'});
    expect(calls).toHaveLength(2);
    await redis.del(cached[0]!);
    await audio(workspace.id, user.id, ig.id, {q: 'song'});
    expect(calls).toHaveLength(4);
    handlers = [onAudio(null, {audio: []})];
    await audio(workspace.id, user.id, ig.id, {q: 'whole'});
    expect(await redis.ttl((await redis.keys(`instagram:audio-search:${ig.id}:all:*`)).find(key => key.length > 0 && !cached.includes(key) && true)!)).toBeGreaterThan(60);
  });

  it('a failed creator picture lookup is skipped only by the account whose lookup failed', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    const other = await connect(workspace.id, {platformUserId: 'ig_2', accessToken: encryptSocialToken('other-token', KEY)});
    let lookups = 0;
    handlers.push(
      onAudio('music', {audio: []}),
      onAudio('original_sound', {audio: [track('sound-1', {title: 'Sound', ig_username: 'creator'})]}),
      url => (url.pathname.endsWith('/sound-1') ? (++lookups === 1 ? {status: 400, body: {error: {code: 190}}} : {body: {profile_picture_url: 'https://example.com/creator.jpg'}}) : undefined),
    );
    expect((await audio(workspace.id, user.id, ig.id, {q: 'sound'})).body.data[0].cover_url).toBeNull();
    expect((await audio(workspace.id, user.id, other.id, {q: 'sound'})).body.data[0].cover_url).toBe('https://example.com/creator.jpg');
  });

  it.each([
    ['japanese', '夜に駆ける', '夜に駆ける'],
    ['korean', '봄날', '봄날 (Spring Day)'],
    ['mixed with latin', 'yoasobi 夜に駆ける', 'YOASOBI - 夜に駆ける'],
    ['accents', 'cafe', 'Café Tacvba'],
  ])('a search in a script without latin letters keeps only the music naming it (%s)', async (_name, query, match) => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(onAudio('music', {audio: [track('unrelated', {title: 'Grudge', display_artist: 'Tash'}), track('match', {title: match, display_artist: 'Artist'})]}), onAudio('original_sound', {audio: []}));
    const res = await audio(workspace.id, user.id, ig.id, {q: query});
    expect(res.body.data.map((row: {id: string}) => row.id)).toEqual(['match']);
  });
});

describe('GET social-channels/:accountId/instagram/audio/:audioId', () => {
  it('returns one audio asset with fresh links and keeps it for an hour', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    handlers.push(respond(url => url.pathname.endsWith('/846373660299207'), {audio_id: '846373660299207', title: 'Grudge', display_artist: 'Tash', audio_type: 'music', duration_in_ms: 15000, cover_artwork_thumbnail_url: 'https://example.com/fresh-cover.jpg', download_url: 'https://example.com/fresh-preview.mp4'}));
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await one(workspace.id, user.id, ig.id, '846373660299207');
      expect(res.body.data).toEqual({id: '846373660299207', type: 'music', title: 'Grudge', artist: 'Tash', cover_url: 'https://example.com/fresh-cover.jpg', duration_ms: 15000, preview_url: 'https://example.com/fresh-preview.mp4'});
    }
    expect(calls).toHaveLength(1);
    expect(await redis.ttl(`instagram:audio:${ig.id}:846373660299207`)).toBeGreaterThan(3500);
    expect(calls[0]!.searchParams.get('user_id')).toBe('ig_1');
  });

  it('reports a failed lookup and refuses an Instagram Login account', async () => {
    const {workspace, user} = await setup();
    const ig = await connect(workspace.id);
    const direct = await connect(workspace.id, {metaLogin: 'INSTAGRAM', platformUserId: 'ig_direct'});
    handlers.push(respond(() => true, {error: {code: 100}}, 400));
    expect((await one(workspace.id, user.id, ig.id, '1')).status).toBe(422);
    expect((await one(workspace.id, user.id, direct.id, '1')).status).toBe(422);
    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(2);
  });
});
