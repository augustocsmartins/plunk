import {describe, expect, it} from 'vitest';

import {
  ALT_TEXT_MAX_LENGTH,
  classifyMedia,
  inheritSharedAltText,
  mediaViolation,
  validateApiMediaItem,
  validateHostedMediaItem,
  validateMediaMeta,
} from '../post-media-rules.js';

const MB = 1024 * 1024;
const image = (width: number, height: number, extra: Record<string, unknown> = {}) => ({type: 'image', mime_type: 'image/jpeg', size: MB, meta: {width, height}, ...extra});
const video = (extra: Record<string, unknown> = {}) => ({type: 'video', mime_type: 'video/mp4', size: 10 * MB, meta: {width: 1080, height: 1920, duration: 10}, ...extra});

// Ported from TryPost: PostMediaRulesTest, MediaAspectRatioEnforcementTest, VideoAspectRatioRulesTest, media parity tests.
describe('media item shape', () => {
  it('requires id, path and url on a hosted item', () => {
    expect(validateHostedMediaItem({}).map(e => e.field)).toEqual(['media.0.id', 'media.0.path', 'media.0.url']);
    expect(validateHostedMediaItem({id: 'a', path: 'p', url: 'not a url but accepted'})).toEqual([]);
  });

  it('accepts exactly one reference per API item and checks it', () => {
    expect(validateApiMediaItem({url: 'https://example.com/a.jpg'})).toEqual([]);
    expect(validateApiMediaItem({url: 'https://example.com/a.jpg', id: 'x'})[0]!.code).toBe('posts.errors.media_item_shape');
    expect(validateApiMediaItem({})[0]!.code).toBe('posts.errors.media_item_shape');
    expect(validateApiMediaItem({upload_token: 'nope'}).map(e => e.code)).toContain('validation.uuid');
    expect(validateApiMediaItem({url: 'ftp://x'}).map(e => e.code)).toContain('validation.url');
  });

  it('keeps the meta rules on both variants', () => {
    expect(validateHostedMediaItem({id: 'a', path: 'p', url: 'u', meta: {alt_text: 'x'.repeat(ALT_TEXT_MAX_LENGTH + 1)}})[0]!.field).toBe('media.0.meta.alt_text');
    expect(validateApiMediaItem({id: 'a', meta: {alt_text: 5}})[0]!.field).toBe('media.0.meta.alt_text');
  });
});

describe('media meta', () => {
  it('checks people tags: at most 20, valid usernames, coordinates between 0 and 1', () => {
    expect(validateMediaMeta({user_tags: [{username: '@alice', x: 0.5, y: 1}]})).toEqual([]);
    expect(validateMediaMeta({user_tags: Array.from({length: 21}, () => ({username: 'a', x: 0, y: 0}))})[0]!.code).toBe('validation.max.array');
    expect(validateMediaMeta({user_tags: [{username: 'bad name', x: 0, y: 0}]})[0]!.code).toBe('validation.regex');
    expect(validateMediaMeta({user_tags: [{username: 'a', x: 1.1, y: 0}]})[0]!.code).toBe('validation.between.numeric');
    expect(validateMediaMeta({user_tags: {a: 1}})[0]!.code).toBe('validation.list');
  });

  it('checks the video cover offset against the measured duration', () => {
    expect(validateMediaMeta({cover_offset_ms: 2000, duration: 2})).toEqual([]);
    expect(validateMediaMeta({cover_offset_ms: 2001, duration: 2})[0]).toMatchObject({code: 'posts.errors.cover_offset_max', params: {max: 2000}});
    expect(validateMediaMeta({cover_offset_ms: -1})[0]!.code).toBe('posts.errors.cover_offset_min');
    expect(validateMediaMeta({cover_offset_ms: 1.5})[0]!.code).toBe('validation.integer');
  });

  it('checks the cover reference and source', () => {
    expect(validateMediaMeta({cover: {upload_token: 'abc'}, cover_source: 'image'})).toEqual([]);
    expect(validateMediaMeta({cover: 'x'})[0]!.code).toBe('posts.errors.cover_invalid');
    expect(validateMediaMeta({cover: {}, cover_source: 'frame'})).toEqual([]);
    expect(validateMediaMeta({cover: {url: 'x'.repeat(2049)}})[0]!.code).toBe('posts.errors.cover_invalid');
    expect(validateMediaMeta({cover_source: 'bogus'})[0]!.code).toBe('validation.in');
  });

  it('inherits shared alt text into a destination copy that has none', () => {
    const merged = inheritSharedAltText([{id: 'a'}, {id: 'b', meta: {alt_text: 'own'}}], [{id: 'a', meta: {alt_text: 'shared'}}, {id: 'b', meta: {alt_text: 'other'}}]);
    expect(merged).toEqual([{id: 'a', meta: {alt_text: 'shared'}}, {id: 'b', meta: {alt_text: 'own'}}]);
  });
});

describe('media against a content type', () => {
  it('classifies by MIME type, falling back to the extension', () => {
    expect(classifyMedia('image/webp')).toBe('image');
    expect(classifyMedia('application/pdf')).toBe('document');
    expect(classifyMedia(null, 'a/b/clip.MOV')).toBe('video');
    expect(classifyMedia('text/plain')).toBeNull();
  });

  it('requires media on a feed post and refuses it on a text-only type', () => {
    expect(mediaViolation('instagram_feed', [])?.code).toBe('posts.form.warnings.requires_media');
    expect(mediaViolation('threads_ghost_post', [image(1, 1)])?.code).toBe('posts.form.warnings.text_only');
    expect(mediaViolation('threads_poll', [image(1, 1)])?.code).toBe('posts.errors.media_not_accepted');
    expect(mediaViolation('facebook_post', [])).toBeNull();
  });

  it('enforces the 3:4 to 1.91:1 ratio on a feed image and accepts the boundaries', () => {
    expect(mediaViolation('instagram_feed', [image(1080, 1350)])).toBeNull();
    expect(mediaViolation('instagram_feed', [image(191, 100)])).toBeNull();
    expect(mediaViolation('instagram_feed', [image(3, 4)])).toBeNull();
    expect(mediaViolation('instagram_feed', [image(1920, 900)])?.code).toBe('posts.form.warnings.aspect_ratio_too_wide');
    // The message needs the ratio, its bound and the destination (TryPost `aspect_ratio_too_wide`).
    expect(mediaViolation('instagram_feed', [image(1920, 900)])?.params).toMatchObject({current: '2.13', max: '1.91', destination: expect.stringContaining('Instagram')});
    expect(mediaViolation('instagram_feed', [image(1000, 1500)])?.code).toBe('posts.form.warnings.aspect_ratio_too_narrow');
  });

  it('fits any image into a story frame, but not a video outside 0.1 to 10', () => {
    expect(mediaViolation('instagram_story', [image(4000, 100)])).toBeNull();
    expect(mediaViolation('instagram_story', [video({meta: {width: 5000, height: 100, duration: 5}})])?.code).toBe('posts.form.warnings.aspect_ratio_too_wide');
  });

  it('skips GIFs for ratio checks and refuses them where unsupported', () => {
    expect(mediaViolation('instagram_feed', [image(5000, 100, {mime_type: 'image/gif'})])?.code).toBe('posts.form.warnings.gif_not_allowed');
    expect(mediaViolation('telegram_post', [image(5000, 100, {mime_type: 'image/gif'})])).toBeNull();
  });

  it('enforces kind, count, size and duration caps in TryPost order', () => {
    expect(mediaViolation('instagram_reel', [image(1080, 1920)])?.code).toBe('posts.form.warnings.no_image_allowed');
    expect(mediaViolation('instagram_reel', [video(), video()])?.code).toBe('posts.form.warnings.max_files_exceeded');
    expect(mediaViolation('instagram_reel', [video({meta: {width: 1080, height: 1920, duration: 901}})])?.code).toBe('posts.form.warnings.video_too_long');
    expect(mediaViolation('instagram_reel', [video({size: 301 * MB})])?.code).toBe('posts.form.warnings.video_too_large');
    expect(mediaViolation('instagram_feed', [image(1080, 1080, {size: 9 * MB})])?.code).toBe('posts.form.warnings.image_too_large');
    expect(mediaViolation('tiktok_photo', [image(1, 1), video()])?.code).toBe('posts.form.warnings.no_mixed_media');
    expect(mediaViolation('pinterest_carousel', [image(2, 3)])?.code).toBe('posts.form.warnings.min_files_required');
  });

  it('skips the ratio check when the stored row has no dimensions', () => {
    expect(mediaViolation('instagram_feed', [{type: 'image', mime_type: 'image/jpeg', size: MB}])).toBeNull();
  });
});
