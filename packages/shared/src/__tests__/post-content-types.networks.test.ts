import {describe, expect, it} from 'vitest';

import {
  CONTENT_TYPES,
  contentTypeForMedia,
  contentTypeLabel,
  contentTypeNetwork,
  contentTypesForNetwork,
  contentTypesListing,
  defaultContentType,
  isCompatibleWith,
  isContentTypeEnabled,
  isPoll,
  mediaRules,
  maxVideoDurationSec,
  supportsCustomVideoCover,
} from '../post-content-types.js';
import {mediaViolation} from '../post-media-rules.js';

const MB = 1024 * 1024;
const video = (overrides: Record<string, unknown> = {}) => ({type: 'video', mime_type: 'video/mp4', size: 10 * MB, meta: {width: 1920, height: 1080, duration: 600}, ...overrides}) as never;

// Decision D1 (stage 5): youtube_video next to youtube_short, an extension beyond TryPost, which only has the Short.
describe('youtube video', () => {
  it('is a YouTube type of its own, off until the virada, and the Short stays the default', () => {
    expect(CONTENT_TYPES).toContain('youtube_video');
    expect(contentTypeNetwork('youtube_video')).toBe('YOUTUBE');
    expect(contentTypesForNetwork('YOUTUBE')).toEqual(['youtube_short', 'youtube_video']);
    expect(defaultContentType('YOUTUBE')).toBe('youtube_short');
    expect(isContentTypeEnabled('youtube_video')).toBe(false);
    expect(isCompatibleWith('youtube_video', 'YOUTUBE')).toBe(true);
    expect(isCompatibleWith('youtube_video', 'TIKTOK')).toBe(false);
  });

  it('has none of the Short limits: any length and shape, one video, a custom cover', () => {
    expect(maxVideoDurationSec('youtube_short')).toBe(180);
    expect(maxVideoDurationSec('youtube_video')).toBeNull();
    expect(mediaRules('youtube_video')).toMatchObject({max_files: 1, accept_videos: true, accept_images: false, requires_media: true, video_aspect_ratio_min: null, video_aspect_ratio_max: null, platform_label: 'YouTube'});
    expect(supportsCustomVideoCover('youtube_video')).toBe(true);
    expect(mediaViolation('youtube_video', [video()])).toBeNull();
    expect(mediaViolation('youtube_video', [video({meta: {width: 1080, height: 1920, duration: 30 * 60}})])).toBeNull();
    expect(mediaViolation('youtube_short', [video({meta: {width: 1080, height: 1920, duration: 30 * 60}})])).not.toBeNull();
  });

  it('is listed with the other YouTube type and asks for a video', () => {
    const youtube = contentTypesListing().find(entry => entry.platform === 'youtube')!;
    expect(youtube.content_types.map(entry => entry.value)).toEqual(['youtube_short', 'youtube_video']);
    expect(youtube.content_types[1]).toMatchObject({label: 'Video', requires_media: true, accept_videos: true, max_video_duration_sec: null});
    expect(youtube.enabled).toBe(false);
  });
});

// Ported from TryPost: ContentTypesListingParityTest, ContentTypeTest (the networks of stage 5), ContentTypeCompatibleWithMediaTest.
describe('content types of the stage 5 networks', () => {
  it('declares the limits each network documents', () => {
    expect(mediaRules('facebook_post')).toMatchObject({max_files: 10, max_image_bytes: 4 * MB, max_video_duration_sec: 240 * 60, supports_custom_video_cover: true});
    expect(mediaRules('facebook_reel')).toMatchObject({max_files: 1, requires_media: true, max_video_duration_sec: 90, video_aspect_ratio_min: 0.5, video_aspect_ratio_max: 0.6});
    expect(mediaRules('facebook_story')).toMatchObject({requires_media: true, auto_fits_image: true, max_video_duration_sec: 60, accept_images: true, accept_videos: true});
    expect(mediaRules('instagram_story')).toMatchObject({accept_images: true, accept_videos: true});
    expect(contentTypeLabel('tiktok_photo')).toBe('Photo carousel');
    expect(mediaRules('tiktok_video')).toMatchObject({max_files: 1, accept_images: false, max_video_duration_sec: 600});
    expect(mediaRules('tiktok_photo')).toMatchObject({max_files: 35, accept_videos: false, forbids_mixed_media: true, max_image_bytes: 10 * MB});
    expect(mediaRules('pinterest_carousel')).toMatchObject({max_files: 5, min_files: 2});
    expect(mediaRules('pinterest_video_pin')).toMatchObject({max_files: 1, accept_videos: true, max_video_duration_sec: 15 * 60});
    expect(mediaRules('telegram_post')).toMatchObject({max_files: 10, accepts_gif: true});
    expect(mediaRules('threads_post')).toMatchObject({max_files: 10, max_video_duration_sec: 300, supports_video_alt_text: true});
  });

  it('lists the required meta, hashtag, alt text and length limits of every network', () => {
    const listing = contentTypesListing();
    const of = (name: string) => listing.find(entry => entry.platform === name)!;
    expect(of('tiktok').required_meta).toEqual(['privacy_level']);
    expect(of('pinterest').required_meta).toEqual(['board_id']);
    expect(of('facebook').required_meta).toEqual([]);
    expect(of('threads')).toMatchObject({max_content_length: 500, alt_text_max_length: 1000, max_hashtags: null});
    expect(of('pinterest')).toMatchObject({max_content_length: 800, alt_text_max_length: 500});
    expect(of('youtube').max_content_length).toBe(5000);
    expect(of('telegram').max_content_length).toBe(4096);
    expect(listing.filter(entry => entry.enabled).map(entry => entry.platform)).toEqual(['instagram']);
  });

  it('says where thread replies go: 24 on Threads, none elsewhere and under a ghost post', () => {
    const threads = contentTypesListing().find(entry => entry.platform === 'threads')!.content_types;
    expect(threads.find(entry => entry.value === 'threads_post')).toMatchObject({supports_thread_replies: true, max_thread_replies: 24});
    expect(threads.find(entry => entry.value === 'threads_ghost_post')).toMatchObject({supports_thread_replies: false, max_thread_replies: null});
    for (const platform of ['facebook', 'tiktok', 'youtube', 'pinterest', 'telegram']) {
      for (const entry of contentTypesListing().find(item => item.platform === platform)!.content_types) expect(entry.supports_thread_replies).toBe(false);
    }
  });
});

// Ported from TryPost: tests/Unit/Enums/ContentTypeTest.php (the table invariants), ContentTypeForMediaTest, NetworkRulesParityTest (tiktok types).
describe('content type table invariants', () => {
  const NETWORKS = ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM'] as const;

  it('maps every type to one network, lists it for that network only, and gives each network a default of its own', () => {
    for (const type of CONTENT_TYPES) {
      const network = contentTypeNetwork(type);
      expect(NETWORKS).toContain(network);
      if (type !== 'instagram_comment') expect(contentTypesForNetwork(network)).toContain(type);
      for (const other of NETWORKS.filter(item => item !== network)) expect(isCompatibleWith(type, other), `${type} on ${other}`).toBe(false);
    }
    for (const network of NETWORKS) expect(contentTypeNetwork(defaultContentType(network))).toBe(network);
  });

  it('keeps byte caps within the global upload limits, crop presets non-empty and never repeated, and a video cap only where video goes', () => {
    for (const type of CONTENT_TYPES) {
      const rules = mediaRules(type);
      if (rules.max_image_bytes !== null) expect(rules.max_image_bytes, type).toBeLessThanOrEqual(10 * MB);
      if (rules.max_video_bytes !== null) expect(rules.max_video_bytes, type).toBeLessThanOrEqual(1024 * MB);
      expect(rules.crop_presets.length, type).toBeGreaterThan(0);
      expect(new Set(rules.crop_presets).size, type).toBe(rules.crop_presets.length);
      if (rules.max_video_duration_sec !== null) expect(rules.accept_videos, type).toBe(true);
      if (!rules.accept_images) expect(rules.supports_alt_text, type).toBe(false);
      if (!rules.accept_videos) expect(rules.accepts_mov, type).toBe(false);
      if (rules.max_files === 0) expect(rules.requires_media, type).toBe(false);
      expect(rules.platform_label.length).toBeGreaterThan(0);
    }
  });

  it('takes alt text on a video only on Threads, and names a poll only on the poll type', () => {
    expect(CONTENT_TYPES.filter(type => mediaRules(type).supports_video_alt_text).map(type => contentTypeNetwork(type))).toEqual(['THREADS']);
    expect(CONTENT_TYPES.filter(isPoll)).toEqual(['threads_poll']);
  });

  it('gives an Instagram account connected through Facebook the same types as a direct one', () => {
    expect(contentTypesForNetwork('INSTAGRAM')).toEqual(['instagram_feed', 'instagram_reel', 'instagram_story']);
  });

  it('decides a TikTok type from the first media (photos or video) and a Pinterest type from count and kind, every other network keeps its default', () => {
    const photo = {type: 'image'};
    const clip = {type: 'video'};
    expect(contentTypeForMedia('TIKTOK', [photo, photo])).toBe('tiktok_photo');
    expect(contentTypeForMedia('TIKTOK', [clip])).toBe('tiktok_video');
    expect(contentTypeForMedia('TIKTOK', [])).toBe('tiktok_video');
    expect(contentTypeForMedia('PINTEREST', [clip])).toBe('pinterest_video_pin');
    expect(contentTypeForMedia('PINTEREST', [photo, photo])).toBe('pinterest_carousel');
    expect(contentTypeForMedia('PINTEREST', [photo])).toBe('pinterest_pin');
    expect(contentTypeForMedia('YOUTUBE', [clip])).toBe('youtube_short');
    expect(contentTypeForMedia('FACEBOOK', [photo, photo])).toBe('facebook_post');
  });

  it('refuses a TikTok photo carousel that mixes media or has more than 35 photos, and takes a video as one clip', () => {
    const photo = (id: number) => ({id: String(id), type: 'image', mime_type: 'image/jpeg', size: 1000, meta: {width: 1080, height: 1080}}) as never;
    expect(mediaViolation('tiktok_photo', Array.from({length: 35}, (_, index) => photo(index)))).toBeNull();
    expect(mediaViolation('tiktok_photo', Array.from({length: 36}, (_, index) => photo(index)))).not.toBeNull();
    expect(mediaViolation('tiktok_photo', [photo(1), {type: 'video', mime_type: 'video/mp4', size: 1000, meta: {width: 1080, height: 1920, duration: 10}} as never])).not.toBeNull();
    expect(mediaViolation('tiktok_video', [video({meta: {width: 1080, height: 1920, duration: 30}})])).toBeNull();
  });
});
