import {describe, expect, it, vi} from 'vitest';

import {IMAGE_LIMITS, MediaTransforms} from '../MediaTransforms.js';

vi.mock('../../S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`}));

const BASE = 'https://media.example.com';
const configured = new MediaTransforms({transformBaseUrl: BASE, storyComposerUrl: null});
const bare = new MediaTransforms({transformBaseUrl: null, storyComposerUrl: null});
const jpeg = {path: 'a/p.jpg', mime_type: 'image/jpeg', size: 1000, meta: {width: 4000, height: 3000}};
const via = (width: number, source = 'a/p.jpg') => `${BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=${width}/${source}`;

// Ported from TryPost: MediaOptimizerTest (the per network width table), rewritten as Cloudflare Images URLs: the server never decodes an image.
describe('image for a network', () => {
  it('scales down to the width each network takes and re-encodes as JPEG', () => {
    expect(IMAGE_LIMITS).toEqual({INSTAGRAM: {width: 1440, bytes: 8 * 1024 * 1024}, THREADS: {width: 1440, bytes: 8 * 1024 * 1024}, FACEBOOK: {width: 2048, bytes: 4 * 1024 * 1024}, TIKTOK: {width: 1080, bytes: 20 * 1024 * 1024}, PINTEREST: {width: 1000, bytes: 20 * 1024 * 1024}, YOUTUBE: {width: 1920, bytes: 2 * 1024 * 1024}, TELEGRAM: {width: 2048, bytes: 10 * 1024 * 1024}});
    expect(configured.imageFor('INSTAGRAM', jpeg)).toEqual({url: via(1440)});
    expect(configured.imageFor('THREADS', jpeg)).toEqual({url: via(1440)});
    expect(configured.imageFor('FACEBOOK', jpeg)).toEqual({url: via(2048)});
    expect(configured.imageFor('TIKTOK', jpeg)).toEqual({url: via(1080)});
    expect(configured.imageFor('PINTEREST', jpeg)).toEqual({url: via(1000)});
    expect(configured.imageFor('YOUTUBE', jpeg)).toEqual({url: via(1920)});
    expect(configured.imageFor('TELEGRAM', jpeg)).toEqual({url: via(2048)});
  });

  it('converts HEIC, WebP and PNG to JPEG the same way', () => {
    for (const [path, mime] of [['a/p.heic', 'image/heic'], ['a/p.webp', 'image/webp'], ['a/p.png', 'image/png']] as const) {
      expect(configured.imageFor('TIKTOK', {path, mime_type: mime}).url).toBe(via(1080, path));
    }
  });

  it('leaves a GIF as it is: Cloudflare would flatten it, and TryPost does not optimize it either', () => {
    expect(configured.imageFor('PINTEREST', {path: 'a/p.gif', mime_type: 'image/gif'})).toEqual({url: `${BASE}/a/p.gif`});
    expect(configured.imageFor('TELEGRAM', {path: 'a/p.gif', mime_type: 'image/gif'})).toEqual({url: `${BASE}/a/p.gif`});
  });

  it('goes out as the original, with a warning, when the transformation is not configured', () => {
    expect(bare.imageFor('FACEBOOK', jpeg)).toEqual({url: `${BASE}/a/p.jpg`, warning: 'image_not_resized'});
    expect(bare.imageFor('PINTEREST', {path: 'a/p.gif', mime_type: 'image/gif'})).toEqual({url: `${BASE}/a/p.gif`});
  });

  it('keeps Instagram feed images as before (feedImage is untouched)', () => {
    expect(configured.feedImage(jpeg)).toEqual({url: `${BASE}/a/p.jpg`});
  });
});

describe('video cover for a network', () => {
  it('sends a Facebook thumbnail as a JPEG of up to 10 MB: one that fits goes as it is, anything else is converted', () => {
    expect(configured.cover('FACEBOOK', {path: 'a/c.jpg', mime_type: 'image/jpeg', size: 10 * 1024 * 1024})).toEqual({url: `${BASE}/a/c.jpg`});
    expect(configured.cover('FACEBOOK', {path: 'a/c.png', mime_type: 'image/png', size: 100})?.url).toBe(`${BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1440/a/c.png`);
    expect(configured.cover('FACEBOOK', {path: 'a/c.jpg', mime_type: 'image/jpeg', size: 10 * 1024 * 1024 + 1})?.url).toContain('/cdn-cgi/image/');
    expect(bare.cover('FACEBOOK', {path: 'a/c.webp', mime_type: 'image/webp', size: 100})).toBeNull();
  });

  it('sends a YouTube thumbnail as JPEG or PNG as they are, and converts any other format', () => {
    expect(configured.cover('YOUTUBE', {path: 'a/c.png', mime_type: 'image/png', size: 100})).toEqual({url: `${BASE}/a/c.png`});
    expect(configured.cover('YOUTUBE', {path: 'a/c.jpg', mime_type: 'image/jpeg', size: 100})).toEqual({url: `${BASE}/a/c.jpg`});
    expect(configured.cover('YOUTUBE', {path: 'a/c.webp', mime_type: 'image/webp', size: 100})?.url).toBe(`${BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1920/a/c.webp`);
    expect(bare.cover('YOUTUBE', {path: 'a/c.webp', mime_type: 'image/webp', size: 100})).toBeNull();
    expect(bare.cover('YOUTUBE', {path: 'a/c.png', mime_type: 'image/png', size: 100})).toEqual({url: `${BASE}/a/c.png`});
  });

  it('keeps Instagram Reel covers on their own rule', () => {
    expect(configured.cover('INSTAGRAM', {path: 'a/c.webp', mime_type: 'image/webp', size: 100})?.url).toBe(`${BASE}/cdn-cgi/image/format=jpeg,quality=85,fit=scale-down,width=1440/a/c.webp`);
  });

  it('has no cover on the networks that take none', () => {
    expect(configured.cover('TELEGRAM', {path: 'a/c.jpg', mime_type: 'image/jpeg', size: 100})).toBeNull();
  });
});
