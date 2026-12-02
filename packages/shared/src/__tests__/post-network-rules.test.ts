import {describe, expect, it} from 'vitest';

import {
  contentLimitViolations,
  hashtagOverflow,
  instagramCollaborators,
  onlyKnownMeta,
  overflowFor,
  requiredMetaViolation,
  sanitizeMeta,
  threadRepliesOf,
  threadReplyViolations,
  validateInstagramMeta,
  validateMeta,
} from '../post-network-rules.js';

// Ported from TryPost: PostPlatformMetaRulesTest (instagram), InstagramSettingsParityTest, NetworkRulesParityTest.
describe('instagram settings', () => {
  it('stores collaborators without the @ and music with only the known fields', () => {
    expect(sanitizeMeta({collaborators: ['@alice', 'bob', 'ALICE', ' '], bogus: 1})).toEqual({collaborators: ['alice', 'bob']});
    expect(sanitizeMeta({audio: {id: '1234567890', title: 'Song', artist: 'Band', audio_volume: 80, video_volume: 20, unknown: 'dropped'}})).toEqual({
      audio: {id: '1234567890', title: 'Song', artist: 'Band', audio_volume: 80, video_volume: 20},
    });
    expect(instagramCollaborators(['@@a', 'a'])).toEqual(['a']);
    expect(onlyKnownMeta({share_to_feed: true, x: 1})).toEqual({share_to_feed: true});
  });

  it('refuses more than three collaborators and an unknown trial strategy, even on a draft', () => {
    expect(validateInstagramMeta({collaborators: ['a', 'b', 'c', 'd']}).map(e => e.field)).toEqual(['collaborators']);
    expect(validateInstagramMeta({trial_graduation: 'SOMETIMES'}).map(e => e.field)).toEqual(['trial_graduation']);
    expect(validateInstagramMeta({collaborators: ['bad name']})[0]!.code).toBe('posts.form.instagram.collaborators.invalid');
    expect(validateInstagramMeta({collaborators: ['alice', 'bob'], trial_graduation: 'MANUAL', share_to_feed: true, is_ai_generated: false})).toEqual([]);
    expect(validateInstagramMeta({audio: {id: 'abc', audio_volume: 101, cover_url: 'ftp://x'}}).map(e => e.field)).toEqual(['audio.id', 'audio.cover_url', 'audio.audio_volume']);
  });

  it('applies music and trial reel rules only to reels', () => {
    const trial = {collaborators: ['alice'], trial_graduation: 'MANUAL'};
    const music = {audio: {id: '1234567890'}};
    expect(requiredMetaViolation('INSTAGRAM', 'FACEBOOK', trial, 'instagram_reel')?.field).toBe('trial_graduation');
    expect(requiredMetaViolation('INSTAGRAM', 'INSTAGRAM', music, 'instagram_reel')?.field).toBe('audio');
    expect(requiredMetaViolation('INSTAGRAM', 'FACEBOOK', {audio: {title: 'Song'}}, 'instagram_reel')?.field).toBe('audio.id');
    expect(requiredMetaViolation('INSTAGRAM', 'FACEBOOK', music, 'instagram_reel')).toBeNull();
    expect(requiredMetaViolation('INSTAGRAM', 'FACEBOOK', trial, 'instagram_feed')).toBeNull();
    expect(requiredMetaViolation('INSTAGRAM', 'INSTAGRAM', music, 'instagram_story')).toBeNull();
  });

  it('checks the reel rules only when publishing, so a draft keeps music without a track id', () => {
    expect(validateMeta('INSTAGRAM', 'instagram_reel', {audio: {title: 'Song'}}, false, 'FACEBOOK')).toEqual([]);
    expect(validateMeta('INSTAGRAM', 'instagram_reel', {audio: {title: 'Song'}}, true, 'FACEBOOK')[0]!.field).toBe('audio.id');
  });

  it('requires the meta a network lists before it can publish', () => {
    expect(requiredMetaViolation('PINTEREST', null, {}, 'pinterest_pin')?.field).toBe('board_id');
    expect(requiredMetaViolation('PINTEREST', null, {board_id: '1'}, 'pinterest_pin')).toBeNull();
    expect(requiredMetaViolation('TIKTOK', null, {privacy_level: ''}, 'tiktok_video')?.field).toBe('privacy_level');
  });
});

describe('caption limits', () => {
  it('allows five hashtags and refuses six on a feed post, while a story skips both limits', () => {
    expect(hashtagOverflow('INSTAGRAM', '#a #b #c #d #e')).toBe(0);
    expect(hashtagOverflow('INSTAGRAM', '#a #b #c #d #e #f')).toBe(1);
    expect(contentLimitViolations('INSTAGRAM', 'instagram_feed', '#a #b #c #d #e #f').map(e => e.code)).toEqual(['posts.errors.too_many_hashtags']);
    expect(contentLimitViolations('INSTAGRAM', 'instagram_story', '#a #b #c #d #e #f')).toEqual([]);
    expect(contentLimitViolations('INSTAGRAM', 'instagram_story', 'x'.repeat(5000))).toEqual([]);
  });

  it('counts the caption by code point and trims the edges', () => {
    expect(overflowFor('INSTAGRAM', '🎉'.repeat(2200))).toBe(0);
    expect(overflowFor('INSTAGRAM', '🎉'.repeat(2201))).toBe(1);
    expect(overflowFor('INSTAGRAM', `  ${'a'.repeat(2200)}  `)).toBe(0);
    expect(contentLimitViolations('INSTAGRAM', 'instagram_feed', 'a'.repeat(2201))[0]).toMatchObject({code: 'posts.errors.content_too_long', params: {max: 2200, over: 1}});
  });
});

// First comment rules (TryPost `ThreadReplies::violation` for the Instagram comment type).
describe('threadReplyViolations', () => {
  const codes = (type: Parameters<typeof threadReplyViolations>[0], replies: unknown[]) => threadReplyViolations(type, {thread_replies: replies}).map(violation => `${violation.field}:${violation.code}`);

  it('accepts one text comment, as a string or an object, on a feed post and a reel', () => {
    expect(codes('instagram_feed', ['A comment'])).toEqual([]);
    expect(codes('instagram_reel', [{text: 'A comment', media: []}])).toEqual([]);
    expect(threadReplyViolations('instagram_feed', {})).toEqual([]);
  });

  it('refuses any comment on a story, before anything else', () => {
    expect(codes('instagram_story', [{text: 'x'}, {text: 'y'}])).toEqual(['thread_replies:posts.form.thread.instagram_story']);
  });

  it('refuses a second comment, media on a comment, an empty comment and one over 2,200 characters', () => {
    expect(codes('instagram_feed', ['a', 'b'])).toEqual(['thread_replies:posts.form.thread.too_many']);
    expect(codes('instagram_feed', [{text: 'a', media: [{id: '1'}]}])).toEqual(['thread_replies.0.media:posts.form.warnings.max_files_exceeded']);
    expect(codes('instagram_feed', [{text: '<p>&nbsp;</p>'}])).toEqual(['thread_replies.0:posts.form.thread.comment_empty']);
    // Invisible characters are empty like on the server (TryPost: a reply of zero-width characters).
    expect(codes('instagram_feed', [{text: '\u200b\u2060 \ufeff'}])).toEqual(['thread_replies.0:posts.form.thread.comment_empty']);
    expect(codes('instagram_feed', ['a'.repeat(2201)])).toEqual(['thread_replies.0:posts.form.thread.comment_too_long']);
    expect(codes('instagram_feed', ['a'.repeat(2200)])).toEqual([]);
  });

  it('reads a bare string as a text-only reply and ignores a malformed one', () => {
    expect(threadRepliesOf({thread_replies: ['hi', {text: 'yo', media: [1, {id: 'm'}]}, 5]})).toEqual([{text: 'hi', media: []}, {text: 'yo', media: [{id: 'm'}]}, {text: '', media: []}]);
    expect(threadRepliesOf({thread_replies: 'nope'})).toEqual([]);
  });
});
