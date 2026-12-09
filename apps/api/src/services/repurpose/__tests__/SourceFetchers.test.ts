/** TryPost `SourceFetcherTest`: what Instagram and Facebook say a source account published, with their fallbacks and failures. */
import {describe, expect, it} from 'vitest';

import {FacebookSourceFetcher, fetcherFor, InstagramSourceFetcher, SourceFetchError} from '../SourceFetchers.js';
import {channel, fakeContext, scene} from './support';

const NOW = new Date('2026-12-03T10:00:00Z');
const ig = (over: Record<string, unknown> = {}) => ({id: 'm1', media_type: 'VIDEO', media_product_type: 'REELS', media_url: 'https://cdn.example.com/v.mp4', caption: 'hi', permalink: 'https://ig/p/1', timestamp: '2026-12-03T09:00:00+0000', ...over});

async function account(platform = 'INSTAGRAM') {
  const {workspace} = await scene();
  return channel(workspace.id, platform);
}

describe('InstagramSourceFetcher', () => {
  it('tags reels and feed videos apart by product type, and a video with no product type counts as a reel', async () => {
    const a = await account();
    const f = fakeContext(() => ({body: {data: [ig(), ig({id: 'm2', media_product_type: 'FEED'}), ig({id: 'm3', media_product_type: undefined}), ig({id: 'm4', media_type: 'IMAGE'})]}}));
    const media = await new InstagramSourceFetcher(f.resolve).fetch(a, null, ['reel', 'video']);
    expect(media.map(m => [m.id, m.format])).toEqual([['m1', 'reel'], ['m2', 'video'], ['m3', 'reel'], ['m4', null]]);
    expect(media[0]).toMatchObject({downloadUrl: 'https://cdn.example.com/v.mp4', caption: 'hi', permalink: 'https://ig/p/1'});
    expect(media[0]!.createdAt!.toISOString()).toBe('2026-12-03T09:00:00.000Z');
  });

  it('only calls the stories edge when stories are watched; a story is a story because of the edge', async () => {
    const a = await account();
    const f = fakeContext(path => ({body: {data: path.endsWith('/stories') ? [ig({id: 's1', media_product_type: undefined})] : [ig()]}}));
    await new InstagramSourceFetcher(f.resolve).fetch(a, null, ['reel']);
    expect(f.calls.map(c => c.path.split('/')[1])).toEqual(['media']);
    const media = await new InstagramSourceFetcher(f.resolve).fetch(a, null, ['story']);
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({id: 's1', format: 'story'});
  });

  it('sends the since timestamp and the page size; an account connected through Facebook reads from the host the resolver gives', async () => {
    const a = await account();
    const f = fakeContext(() => ({body: {data: []}}), 'https://graph.facebook.com/v25.0');
    await new InstagramSourceFetcher(f.resolve).fetch(a, NOW, ['reel']);
    expect(f.calls[0]!.params).toMatchObject({since: String(Math.floor(NOW.getTime() / 1000)), limit: '25'});
    expect(f.calls[0]!.path).toBe(`${a.platformUserId}/media`);
  });

  it('a field the token cannot read costs the caption, not the whole source; other failures are not retried', async () => {
    const a = await account();
    let calls = 0;
    const f = fakeContext((_p, params) => {
      calls += 1;
      return params.fields!.includes('caption') ? {status: 400, body: {error: {code: 100, message: '(#100) Tried accessing nonexisting field (caption)'}}} : {body: {data: [ig({caption: undefined})]}};
    });
    const media = await new InstagramSourceFetcher(f.resolve).fetch(a, null, ['reel']);
    expect(calls).toBe(2);
    expect(media[0]!.caption).toBe('');
    let other = 0;
    const g = fakeContext(() => (other++, {status: 400, body: {error: {code: 190, message: 'expired'}}}));
    await expect(new InstagramSourceFetcher(g.resolve).fetch(a, null, ['reel'])).rejects.toBeInstanceOf(SourceFetchError);
    expect(other).toBe(1);
  });

  it('a failed response throws so the caller can record it; rate limits are transient', async () => {
    const a = await account();
    const rate = fakeContext(() => ({status: 400, body: {error: {code: 4, message: 'Application request limit reached'}}}));
    await expect(new InstagramSourceFetcher(rate.resolve).fetch(a, null, ['reel'])).rejects.toMatchObject({transient: true});
    const down = fakeContext(() => ({status: 500, body: {}}));
    await expect(new InstagramSourceFetcher(down.resolve).fetch(a, null, ['reel'])).rejects.toMatchObject({transient: true});
    const denied = fakeContext(() => ({status: 403, body: {error: {code: 200, message: 'no'}}}));
    await expect(new InstagramSourceFetcher(denied.resolve).fetch(a, null, ['reel'])).rejects.toMatchObject({transient: false});
  });

  it('an unsupported platform cannot be a source', async () => {
    expect(() => fetcherFor(({platform: 'TIKTOK'}) as never)).toThrow('cannot be a repurpose source');
  });
});

describe('FacebookSourceFetcher', () => {
  const video = (id: string) => ({id, source: `https://cdn.example.com/${id}.mp4`, description: `d${id}`, permalink_url: `https://fb/${id}`, created_time: '2026-12-03T09:00:00+0000'});

  it('reads reels and videos from their own edges and drops the overlap; a page watched for feed videos alone still lists reels to drop them', async () => {
    const a = await account('FACEBOOK');
    const f = fakeContext(path => ({body: {data: path.endsWith('/video_reels') ? [video('r1')] : [video('r1'), video('v1')]}}), 'https://graph.facebook.com/v25.0');
    const media = await new FacebookSourceFetcher(f.resolve).fetch(a, null, ['reel', 'video']);
    expect(media.map(m => [m.id, m.format])).toEqual([['r1', 'reel'], ['v1', 'video']]);
    const only = await new FacebookSourceFetcher(f.resolve).fetch(a, null, ['video']);
    expect(only.map(m => m.id)).toEqual(['v1']);
  });

  it('stories resolve the downloadable file behind each story, only for published videos', async () => {
    const a = await account('FACEBOOK');
    const f = fakeContext(path => {
      if (path.endsWith('/stories')) return {body: {data: [{post_id: 'p1', status: 'published', creation_time: '1764752400', media_type: 'video', media_id: 'v9', url: 'https://fb/s'}, {post_id: 'p2', status: 'archived', media_type: 'video', media_id: 'v8'}, {post_id: 'p3', status: 'published', media_type: 'photo', media_id: 'v7'}]}};
      if (path === 'v9') return {body: {source: 'https://cdn.example.com/s.mp4'}};
      return undefined;
    }, 'https://graph.facebook.com/v25.0');
    const media = await new FacebookSourceFetcher(f.resolve).fetch(a, null, ['story']);
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({id: 'p1', format: 'story', downloadUrl: null});
    // The file is only looked up when asked for (a story already recorded never looks it up again).
    expect(f.calls.some(c => c.path === 'v9')).toBe(false);
    expect(await media[0]!.resolveDownloadUrl!()).toBe('https://cdn.example.com/s.mp4');
  });

  it('a story file confirmed gone resolves to none; a transient failure throws instead', async () => {
    const a = await account('FACEBOOK');
    const gone = fakeContext(path => (path.endsWith('/stories') ? {body: {data: [{post_id: 'p1', status: 'published', media_type: 'video', media_id: 'v9'}]}} : {status: 404, body: {error: {message: 'gone'}}}));
    const [story] = await new FacebookSourceFetcher(gone.resolve).fetch(a, null, ['story']);
    expect(await story!.resolveDownloadUrl!()).toBeNull();
    const flaky = fakeContext(path => (path.endsWith('/stories') ? {body: {data: [{post_id: 'p1', status: 'published', media_type: 'video', media_id: 'v9'}]}} : {status: 503, body: {}}));
    const [other] = await new FacebookSourceFetcher(flaky.resolve).fetch(a, null, ['story']);
    await expect(other!.resolveDownloadUrl!()).rejects.toBeInstanceOf(SourceFetchError);
  });

  it('a token that cannot read a field falls back to the public set', async () => {
    const a = await account('FACEBOOK');
    const f = fakeContext((_p, params) => (params.fields!.includes('permalink_url') ? {status: 400, body: {error: {code: 100, message: 'Tried accessing nonexisting field (permalink_url)'}}} : {body: {data: [video('r1')]}}));
    const media = await new FacebookSourceFetcher(f.resolve).fetch(a, null, ['reel']);
    expect(media[0]!.id).toBe('r1');
  });
});
