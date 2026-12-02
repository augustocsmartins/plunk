import {createHmac} from 'node:crypto';

import {describe, expect, it, vi} from 'vitest';

import {COVER_MAX_BYTES, isHeicFile, loadMediaTransformConfig, MediaTransforms, WorkerStoryComposer} from '../MediaTransforms.js';

vi.mock('../../S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`}));

const BASE = 'https://media.example.com';
const configured = new MediaTransforms({transformBaseUrl: BASE, storyComposerUrl: 'https://story.example.workers.dev/compose'});
const bare = new MediaTransforms({transformBaseUrl: null, storyComposerUrl: null});
const canvas = {width: 1080, height: 1920};

describe('media transformation config', () => {
  it('reads two optional origins and drops anything that is not a plain http(s) URL', () => {
    expect(loadMediaTransformConfig({MEDIA_TRANSFORM_BASE_URL: 'https://media.example.com/', MEDIA_STORY_COMPOSER_URL: 'https://w.example.workers.dev/c'})).toEqual({
      transformBaseUrl: 'https://media.example.com',
      storyComposerUrl: 'https://w.example.workers.dev/c',
      storyComposerSecret: null,
    });
    expect(loadMediaTransformConfig({})).toEqual({transformBaseUrl: null, storyComposerUrl: null, storyComposerSecret: null});
    expect(loadMediaTransformConfig({MEDIA_TRANSFORM_BASE_URL: 'ftp://x', MEDIA_STORY_COMPOSER_URL: 'https://user:pw@x.com'})).toEqual({transformBaseUrl: null, storyComposerUrl: null, storyComposerSecret: null});
  });
});

describe('Reel cover', () => {
  it('keeps a JPEG known to fit in 8 MB as it is', () => {
    expect(configured.reelCover({path: 'a/c.jpg', mime_type: 'image/jpeg', size: COVER_MAX_BYTES})).toEqual({url: `${BASE}/a/c.jpg`});
    expect(bare.reelCover({path: 'a/c.jpg', mime_type: 'image/jpeg', size: 100})).toEqual({url: `${BASE}/a/c.jpg`});
  });

  it('converts any other image through Cloudflare Images, or gives up without it', () => {
    expect(configured.reelCover({path: 'a/c.webp', mime_type: 'image/webp', size: 100})?.url).toBe(`${BASE}/cdn-cgi/image/format=jpeg,quality=85,fit=scale-down,width=1440/a/c.webp`);
    expect(configured.reelCover({path: 'a/c.jpg', mime_type: 'image/jpeg', size: COVER_MAX_BYTES + 1})?.url).toContain('/cdn-cgi/image/');
    expect(bare.reelCover({path: 'a/c.webp', mime_type: 'image/webp', size: 100})).toBeNull();
  });

  it('puts a file on another origin behind the transform origin as a full source URL', () => {
    expect(configured.reelCover({url: 'https://cdn.other.com/c.png', mime_type: 'image/png'})?.url).toBe(`${BASE}/cdn-cgi/image/format=jpeg,quality=85,fit=scale-down,width=1440/https://cdn.other.com/c.png`);
  });
});

describe('Story image', () => {
  it('scales an image of the right ratio', () => {
    expect(configured.storyImage({path: 'a/s.png', meta: {width: 1080, height: 1920}}, canvas)).toEqual({url: `${BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1080,height=1920/a/s.png`});
    expect(bare.storyImage({path: 'a/s.png', meta: {width: 540, height: 960}}, canvas)).toEqual({url: `${BASE}/a/s.png`, warning: 'story_not_scaled'});
  });

  it('sends an image of another or unknown ratio to the Worker', () => {
    const wide = configured.storyImage({path: 'a/s.png', meta: {width: 1600, height: 900}}, canvas);
    expect(new URL(wide.url).searchParams.get('src')).toBe(`${BASE}/a/s.png`);
    expect(configured.storyImage({path: 'a/s.png'}, canvas).url).toContain('story.example.workers.dev');
    expect(bare.storyImage({path: 'a/s.png', meta: {width: 1600, height: 900}}, canvas)).toEqual({url: `${BASE}/a/s.png`, warning: 'story_not_composed'});
  });

  it('builds the Worker URL without a Worker project: that URL is the interface', () => {
    expect(new WorkerStoryComposer(null).compose('https://x/y.png', canvas)).toBeNull();
    expect(new WorkerStoryComposer('https://w.dev/c').compose('https://x/y.png', canvas)).toBe('https://w.dev/c?src=https%3A%2F%2Fx%2Fy.png&width=1080&height=1920');
  });

  it('signs the Worker URL with the HMAC-SHA256 of src, width and height when a secret is set', () => {
    const src = 'https://x/y.png';
    const url = new URL(new WorkerStoryComposer('https://w.dev/c', 's3cret').compose(src, canvas)!);
    const expected = createHmac('sha256', 's3cret').update(`${src}\n1080\n1920`).digest('hex');
    expect(url.searchParams.get('sig')).toBe(expected);
    expect(url.searchParams.get('src')).toBe(src);
    expect(new WorkerStoryComposer('https://w.dev/c', 's3cret').compose(src, canvas)).toBe(url.href);
    expect(new URL(new WorkerStoryComposer('https://w.dev/c', 'other').compose(src, canvas)!).searchParams.get('sig')).not.toBe(expected);
    expect(new WorkerStoryComposer(null, 's3cret').compose(src, canvas)).toBeNull();
  });

  it('reads the secret from the environment and passes it to the default composer', () => {
    expect(loadMediaTransformConfig({MEDIA_STORY_COMPOSER_SECRET: ' abc '} as NodeJS.ProcessEnv).storyComposerSecret).toBe('abc');
    expect(loadMediaTransformConfig({} as NodeJS.ProcessEnv).storyComposerSecret).toBeNull();
    const signedTransforms = new MediaTransforms({transformBaseUrl: BASE, storyComposerUrl: 'https://w.dev/c', storyComposerSecret: 'k'});
    expect(new URL(signedTransforms.storyImage({path: 'a/s.png'}, canvas).url).searchParams.get('sig')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('HEIC images', () => {
  it('recognises HEIC/HEIF by MIME type or extension', () => {
    expect(isHeicFile({mime_type: 'image/heic'})).toBe(true);
    expect(isHeicFile({mime_type: 'image/HEIF; x=1'})).toBe(true);
    expect(isHeicFile({path: 'a/b.HEIC'})).toBe(true);
    expect(isHeicFile({mime_type: 'image/jpeg', path: 'a/b.jpg'})).toBe(false);
  });

  it('turns a HEIC feed image into a Cloudflare JPEG URL and leaves other images untouched', () => {
    expect(configured.feedImage({path: 'a/p.heic', mime_type: 'image/heic'})).toEqual({url: `${BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1440/a/p.heic`});
    expect(configured.feedImage({path: 'a/p.jpg', mime_type: 'image/jpeg'})).toEqual({url: `${BASE}/a/p.jpg`});
  });

  it('warns when a HEIC image cannot be converted because Cloudflare is not configured', () => {
    expect(bare.feedImage({path: 'a/p.heic', mime_type: 'image/heic'})).toEqual({url: `${BASE}/a/p.heic`, warning: 'heic_not_converted'});
  });

  it('only scales and re-encodes a 9:16 HEIC story and composes from the converted JPEG otherwise', () => {
    const tall = configured.storyImage({path: 'a/s.heic', mime_type: 'image/heic', meta: {width: 1080, height: 1920}}, canvas);
    expect(tall.url).toContain('format=jpeg,quality=90,fit=scale-down,width=1080,height=1920/a/s.heic');
    const wide = configured.storyImage({path: 'a/s.heic', mime_type: 'image/heic', meta: {width: 1000, height: 1000}}, canvas);
    expect(new URL(wide.url).searchParams.get('src')).toBe(`${BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1440/a/s.heic`);
  });
});
