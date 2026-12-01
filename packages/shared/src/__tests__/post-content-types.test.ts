import {describe, expect, it} from 'vitest';

import {
  CONTENT_TYPES,
  contentTypeForMedia,
  contentTypesForNetwork,
  contentTypesListing,
  defaultContentType,
  isCompatibleWith,
  isContentTypeEnabled,
  isPoll,
  maxContentLength,
  maxHashtags,
  mediaRules,
  mediaRulesForFrontend,
  takesThreadReplies,
} from '../post-content-types.js';

const MB = 1024 * 1024;
const listing = () => contentTypesListing();
const platform = (name: string) => listing().find(entry => entry.platform === name)!;
const type = (name: string, value: string) => platform(name).content_types.find(entry => entry.value === value)!;

// Ported from TryPost: ContentTypesListingParityTest, ContentTypeMediaRulesShareTest, ContentTypeParityTest.
describe('content types listing', () => {
  it('says which types publish no text', () => {
    expect(type('instagram', 'instagram_story').captionless).toBe(true);
    expect(type('instagram', 'instagram_feed').captionless).toBe(false);
  });

  it('says where thread replies are supported and how many', () => {
    expect(type('instagram', 'instagram_story')).toMatchObject({supports_thread_replies: false, max_thread_replies: null});
    expect(type('instagram', 'instagram_feed')).toMatchObject({supports_thread_replies: true, max_thread_replies: 1});
    expect(type('instagram', 'instagram_reel')).toMatchObject({supports_thread_replies: true, max_thread_replies: 1});
    expect(type('threads', 'threads_ghost_post').supports_thread_replies).toBe(false);
  });

  it('lists Instagram comments only per channel grant and never lists the comment type', () => {
    const without = contentTypesListing({INSTAGRAM: false});
    const feed = without.find(entry => entry.platform === 'instagram')!.content_types.find(entry => entry.value === 'instagram_feed')!;
    expect(feed).toMatchObject({supports_thread_replies: false, max_thread_replies: null});
    expect(listing().flatMap(entry => entry.content_types.map(item => item.value))).not.toContain('instagram_comment');
  });

  it('lists the meta required to schedule or publish', () => {
    expect(platform('tiktok').required_meta).toEqual(['privacy_level']);
    expect(platform('pinterest').required_meta).toEqual(['board_id']);
    expect(platform('instagram').required_meta).toEqual([]);
  });

  it('lists hashtag, alt text and length limits', () => {
    expect(platform('instagram')).toMatchObject({max_hashtags: 5, max_content_length: 2200, alt_text_max_length: 1000});
    expect(platform('threads').max_hashtags).toBeNull();
    expect(maxContentLength('THREADS')).toBe(500);
    expect(maxHashtags('FACEBOOK')).toBeNull();
  });

  it('enables only Instagram in stage 4', () => {
    expect(CONTENT_TYPES.filter(isContentTypeEnabled).sort()).toEqual(['instagram_comment', 'instagram_feed', 'instagram_reel', 'instagram_story']);
    expect(platform('instagram').enabled).toBe(true);
    expect(platform('telegram').enabled).toBe(false);
  });
});

describe('media rules shared with the composer', () => {
  it('shares the limits the server enforces', () => {
    const rules = mediaRulesForFrontend();
    expect(rules.instagram_reel).toMatchObject({max_video_duration_sec: 900, max_video_bytes: 300 * MB, accept_images: false});
    expect(rules.instagram_feed).toMatchObject({requires_media: true, crop_presets: ['3:4', '4:5', '1:1', '1.91:1'], supports_user_tags: true, accept_images: true});
    expect(rules.facebook_reel.max_video_duration_sec).toBe(90);
    expect(rules.tiktok_video.max_video_duration_sec).toBe(600);
    expect(rules.tiktok_photo.supports_alt_text).toBe(false);
    expect(rules.instagram_story).toMatchObject({auto_fits_image: true, max_files: 1});
  });

  it('caps every limit to the hard per-kind size', () => {
    expect(mediaRules('facebook_post').max_video_bytes).toBe(1024 * MB);
    expect(mediaRules('instagram_feed').max_image_bytes).toBe(8 * MB);
  });

  it('keeps media off the types that take none', () => {
    const medialess = CONTENT_TYPES.filter(item => mediaRules(item).max_files === 0 && !isPoll(item) && item !== 'instagram_comment');
    expect(medialess).toEqual(['threads_ghost_post']);
  });

  it('derives the type from the media on TikTok and Pinterest only', () => {
    expect(contentTypeForMedia('PINTEREST', [{type: 'video'}])).toBe('pinterest_video_pin');
    expect(contentTypeForMedia('PINTEREST', [{type: 'image'}, {type: 'image'}])).toBe('pinterest_carousel');
    expect(contentTypeForMedia('TIKTOK', [{type: 'image'}])).toBe('tiktok_photo');
    expect(contentTypeForMedia('TIKTOK', [])).toBe('tiktok_video');
    expect(contentTypeForMedia('INSTAGRAM', [{type: 'video'}])).toBe('instagram_feed');
  });

  it('keeps comments out of the compatible types and resolves defaults', () => {
    expect(contentTypesForNetwork('INSTAGRAM')).toEqual(['instagram_feed', 'instagram_reel', 'instagram_story']);
    expect(isCompatibleWith('instagram_feed', 'FACEBOOK')).toBe(false);
    expect(defaultContentType('INSTAGRAM')).toBe('instagram_feed');
    expect(takesThreadReplies('threads_post')).toBe(true);
  });
});
