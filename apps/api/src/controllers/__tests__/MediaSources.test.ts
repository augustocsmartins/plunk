import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {applyEnv, buildApp, calls, flushRedis, jsonResponse, resetHarness, restoreEnv, sessionFor, stubFetch} from './mediaSourcesHarness';

vi.mock('../../database/prisma.js', async () => ({prisma: (await import('../../../../../test/helpers')).getPrismaClient()}));

const {MediaSources} = await import('../MediaSources.js');
const {MediaGiphy} = await import('../MediaGiphy.js');
const {MediaUnsplash} = await import('../MediaUnsplash.js');
const app = await buildApp(new MediaSources(), new MediaGiphy(), new MediaUnsplash());

// Ported from TryPost: tests/Feature/Media/MediaSourcesSharePropTest.php (the shared `mediaSources` prop is the menu endpoint here).
describe('media sources menu', () => {
  let workspaceId: string;
  let cookie: string;
  beforeEach(async () => {
    applyEnv();
    resetHarness();
    await flushRedis();
    const {user, workspace} = await factories.createUserWithWorkspace();
    workspaceId = workspace.id;
    cookie = await sessionFor(user.id);
  });
  afterEach(() => {
    restoreEnv();
    vi.unstubAllGlobals();
  });
  const menu = (headers: Record<string, string> = {Cookie: cookie}, id = workspaceId) => request(app).get(`/workspaces/${id}/media/sources`).set(headers);

  it('the prop lists only enabled sources in menu order', async () => {
    const all = await menu();
    expect(all.status).toBe(200);
    expect(all.body.data.sources.map((source: {source: string}) => source.source)).toEqual(['canva', 'giphy', 'google_drive', 'google_photos', 'unsplash']);
    expect(all.body.data.sources[0].presets.map((preset: {value: string}) => preset.value)).toEqual(['square', 'portrait_4_5', 'portrait_3_4', 'landscape', 'story']);

    applyEnv({GIPHY_API_KEY: undefined, UNSPLASH_ACCESS_KEY: undefined, GOOGLE_PHOTOS_ENABLED: 'false', CANVA_CLIENT_SECRET: undefined});
    expect((await menu()).body.data.sources.map((source: {source: string}) => source.source)).toEqual(['google_drive']);

    applyEnv({GOOGLE_MEDIA_CLIENT_SECRET: undefined, GIPHY_ENABLED: 'false'});
    expect((await menu()).body.data.sources.map((source: {source: string}) => source.source)).toEqual(['canva', 'unsplash']);
  });

  it('the prop is absent for a guest', async () => {
    expect((await menu({})).status).toBe(401);
    const stranger = await factories.createUserWithWorkspace();
    expect((await menu({Cookie: await sessionFor(stranger.user.id)})).status).toBe(404);
  });

  it('secrets never reach the shared prop', async () => {
    const body = JSON.stringify((await menu()).body);
    for (const secret of ['giphy-test-key', 'unsplash-test-key', 'google-secret', 'canva-secret', 'canva-client']) expect(body).not.toContain(secret);
    const drive = (await menu()).body.data.sources.find((source: {source: string}) => source.source === 'google_drive');
    expect(drive.config).toEqual({api_key: 'google-api-key', app_id: 'google-app-id', picker_sdk: 'https://apis.google.com/js/api.js'});
  });

  it('unsplash calls the configured api host', async () => {
    stubFetch(() => jsonResponse({results: [], total: 0, total_pages: 0}));
    await request(app).get(`/workspaces/${workspaceId}/media/unsplash/search?query=sea`).set('Cookie', cookie);
    const url = new URL(calls[0]!.url);
    expect(url.origin).toBe('https://api.unsplash.test');
    expect(url.pathname).toBe('/search/photos');
    expect(calls[0]!.headers.authorization).toBe('Client-ID unsplash-test-key');
  });

  it('giphy calls the configured api host with its key and safe rating', async () => {
    stubFetch(() => jsonResponse({data: [], pagination: {count: 0, total_count: 0}}));
    await request(app).get(`/workspaces/${workspaceId}/media/giphy/trending`).set('Cookie', cookie);
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe('https://api.giphy.com/v1/gifs/trending');
    expect(url.searchParams.get('api_key')).toBe('giphy-test-key');
    expect(url.searchParams.get('rating')).toBe('g');
  });
});
