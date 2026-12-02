import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {applyEnv, buildApp, bytesResponse, calls, flushRedis, GIF, jsonResponse, MP4, queued, resetHarness, restoreEnv, sessionFor, storage, stubFetch, TEXT} from './mediaSourcesHarness';

vi.mock('../../database/prisma.js', async () => ({prisma: (await import('../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../services/S3Service.js', async () => (await import('./mediaSourcesHarness')).s3Module());
vi.mock('../../services/media/MediaImportQueue.js', async importOriginal => (await import('./mediaSourcesHarness')).queueModule(importOriginal as never));
vi.mock('node:dns/promises', async () => (await import('./mediaSourcesHarness')).dnsModule());

const {MediaGiphy} = await import('../MediaGiphy.js');
const {MediaImport} = await import('../MediaImport.js');
const {processMediaImportJob} = await import('../../jobs/media-import-processor.js');
const app = await buildApp(new MediaGiphy(), new MediaImport());

const gif = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Gif ${id}`,
  url: `https://giphy.com/gifs/${id}`,
  images: {fixed_width: {url: `https://media.giphy.com/${id}/200w.gif`, width: '200', height: '150'}, downsized_medium: {url: `https://media1.giphy.com/media/${id}/giphy.gif`}},
  ...extra,
});
const page = (items: unknown[], count = items.length, total = 100) => jsonResponse({data: items, pagination: {count, total_count: total, offset: 0}});

// Ported from TryPost: tests/Feature/Media/GiphyControllerTest.php.
describe('GIPHY picker', () => {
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
  const get = (path: string, who = cookie) => request(app).get(`/workspaces/${workspaceId}/media/giphy/${path}`).set('Cookie', who);

  it('trending gifs come back in the picker shape, with a next page while giphy has more', async () => {
    stubFetch(() => page([gif('abc1')], 1, 50));
    const response = await get('trending');
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({
      results: [{id: 'abc1', title: 'Gif abc1', url_preview: 'https://media.giphy.com/abc1/200w.gif', url: 'https://media1.giphy.com/media/abc1/giphy.gif', width: 200, height: 150, giphy_url: 'https://giphy.com/gifs/abc1'}],
      has_more: true,
    });
  });

  it('a search asks giphy for the page offset and stops when there is no more', async () => {
    stubFetch(() => page([gif('a'), gif('b')], 2, 22));
    const second = await get('search?query=Cats&page=2');
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe('/v1/gifs/search');
    expect(url.searchParams.get('q')).toBe('cats');
    expect(url.searchParams.get('offset')).toBe('20');
    expect(url.searchParams.get('limit')).toBe('20');
    expect(second.body.data.has_more).toBe(false);
    expect((await get('search')).status).toBe(422);
    expect((await get('search?query=x&page=101')).status).toBe(422);
  });

  it('a gif without a rendition to import is left out', async () => {
    stubFetch(() => page([gif('ok'), {id: 'bare', images: {fixed_width: {url: 'x'}}}], 2, 2));
    expect((await get('trending')).body.data.results.map((result: {id: string}) => result.id)).toEqual(['ok']);
  });

  it('giphy being down answers 503 with a message, and is not cached', async () => {
    stubFetch(() => new Response('down', {status: 500}));
    const down = await get('trending');
    expect(down.status).toBe(503);
    expect(down.body.message).toMatch(/GIPHY/);
    stubFetch(() => page([gif('back')], 1, 1));
    expect((await get('trending')).body.data.results).toHaveLength(1);
    stubFetch(() => {
      throw new TypeError('network');
    });
    await flushRedis();
    expect((await get('trending')).status).toBe(503);
  });

  it('a page giphy answered is cached for the next user', async () => {
    stubFetch(() => page([gif('c1')], 1, 1));
    await get('search?query=dogs');
    const other = await factories.createUserWithWorkspace();
    const second = await request(app).get(`/workspaces/${other.workspace.id}/media/giphy/search?query=%20Dogs%20`).set('Cookie', await sessionFor(other.user.id));
    expect(second.body.data.results).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it('while giphy is off or has no key the picker gets nothing and giphy is never called', async () => {
    stubFetch(() => page([gif('x')]));
    for (const overrides of [{GIPHY_ENABLED: 'false'}, {GIPHY_API_KEY: undefined}]) {
      applyEnv(overrides);
      const response = await get('trending');
      expect(response.body.data).toEqual({results: [], has_more: false});
    }
    expect(calls).toHaveLength(0);
  });

  async function pick(overrides: Record<string, unknown> = {}) {
    const body = {source: 'giphy', url: 'https://media1.giphy.com/media/abc1/giphy.gif', gif_id: 'abc1', giphy_url: 'https://giphy.com/gifs/abc1', ...overrides};
    return request(app).post(`/workspaces/${workspaceId}/media/imports`).set('Cookie', cookie).send(body);
  }
  const runQueued = async () => {
    const job = queued.shift()!;
    await processMediaImportJob({name: job.name, data: {sealed: job.sealed}});
    return request(app).get(`/workspaces/${workspaceId}/media/imports/${job.importId}`).set('Cookie', cookie);
  };

  it('a picked gif imports through the queue as a temporary upload with its giphy attribution', async () => {
    stubFetch(() => bytesResponse(GIF));
    const started = await pick();
    expect(started.status).toBe(202);
    expect(started.body.data.import_ids).toEqual([started.body.data.import_id]);
    const status = await runQueued();
    expect(status.body.data).toMatchObject({status: 'done', reason: null, media: {type: 'image', mimeType: 'image/gif', originalFilename: 'giphy-abc1.gif'}});
    expect(status.body.data.media.meta).toMatchObject({source: 'giphy', source_meta: {gif_id: 'abc1', giphy_url: 'https://giphy.com/gifs/abc1'}});
    expect(status.body.data.media.uploadToken).toBeTruthy();
  });

  it('a gif off the giphy hosts is refused before any request', async () => {
    stubFetch(() => bytesResponse(GIF));
    for (const url of ['https://evil.example/g.gif', 'http://media.giphy.com/g.gif', 'https://giphy.com/g.gif']) expect((await pick({url})).status).toBe(422);
    expect((await pick({giphy_url: 'https://evil.example/x'})).status).toBe(422);
    expect(calls).toHaveLength(0);
    expect(queued).toHaveLength(0);
  });

  it('gif picks are refused while giphy is off or has no key', async () => {
    for (const overrides of [{GIPHY_ENABLED: 'false'}, {GIPHY_API_KEY: undefined}]) {
      applyEnv(overrides);
      expect((await pick()).status).toBe(422);
    }
    expect(queued).toHaveLength(0);
  });

  it('a file giphy serves that is not an image is refused and leaves nothing', async () => {
    stubFetch(() => bytesResponse(TEXT, 200, {'Content-Type': 'image/gif'}));
    await pick();
    const status = await runQueued();
    expect(status.body.data).toMatchObject({status: 'failed', reason: 'type_not_allowed', media: null});
    expect(storage.puts.size).toBe(0);
  });

  it('a video giphy serves is refused, since a pick is a gif', async () => {
    stubFetch(() => bytesResponse(MP4, 200, {'Content-Type': 'video/mp4'}));
    await pick();
    expect((await runQueued()).body.data).toMatchObject({status: 'failed', reason: 'type_not_allowed'});
  });

  it('searching giphy is throttled per user, while another user keeps searching', async () => {
    stubFetch(() => page([gif('t')], 1, 1));
    for (let i = 0; i < 30; i += 1) expect((await get(`search?query=q${i}`)).status).toBe(200);
    const blocked = await get('search?query=more');
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    const other = await factories.createUserWithWorkspace();
    await request(app).get(`/workspaces/${other.workspace.id}/media/giphy/search?query=free`).set('Cookie', await sessionFor(other.user.id)).expect(200);
  });

  it('the last page giphy can serve has no next one, whatever its total says', async () => {
    const {Giphy} = await import('../../services/media/sources/Giphy.js');
    stubFetch(() => jsonResponse({data: [gif('l')], pagination: {count: 20, total_count: 99_999, offset: 4980}}));
    // Offset 4980 plus 20 results reaches the 4999 ceiling GIPHY refuses past.
    expect((await Giphy.trending(250))!.has_more).toBe(false);
    expect((await Giphy.trending(3))!.has_more).toBe(true);
  });

  it('an empty page ends the list, even when giphy counts more results', async () => {
    stubFetch(() => jsonResponse({data: [], pagination: {count: 0, total_count: 500, offset: 0}}));
    expect((await get('search?query=nothing')).body.data).toEqual({results: [], has_more: false});
  });
});
