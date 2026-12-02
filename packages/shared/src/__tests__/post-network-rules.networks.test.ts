import {describe, expect, it} from 'vitest';

import {
  contentLimitViolations,
  contentMetaViolation,
  knownMetaKeysFor,
  KNOWN_META_KEYS,
  onlyKnownMeta,
  requiredMetaViolation,
  sanitizeMeta,
  threadReplyViolations,
  validateMeta,
  youtubeTitle,
} from '../post-network-rules.js';
import {isContentTypeEnabled} from '../post-content-types.js';
import {NETWORKS_ENABLED} from '../post-networks-enabled.js';

const codes = (violations: Array<{field: string; code: string}>) => violations.map(violation => `${violation.field}:${violation.code}`);

// Ported from TryPost: PostPlatformMetaRulesTest (tiktok, youtube), NetworkRulesParityTest (tiktok, pinterest, youtube, threads, facebook,
// onlyKnown), ContentFitsPlatformLimitsTest. Only Instagram is enabled until the stage 5 virada (H1).
describe('networks enabled', () => {
  it('only Instagram is on, one network per line in post-networks-enabled', () => {
    expect(Object.entries(NETWORKS_ENABLED).filter(([, on]) => on).map(([network]) => network)).toEqual(['INSTAGRAM']);
    expect(isContentTypeEnabled('facebook_post')).toBe(false);
    expect(isContentTypeEnabled('instagram_feed')).toBe(true);
  });
});

describe('tiktok settings', () => {
  it('treats a missing or unknown privacy level as unpublished', () => {
    expect(requiredMetaViolation('TIKTOK', null, {}, 'tiktok_video')).toMatchObject({field: 'privacy_level', code: 'posts.form.tiktok.privacy_required'});
    expect(requiredMetaViolation('TIKTOK', null, {privacy_level: 'EVERYONE'}, 'tiktok_video')?.field).toBe('privacy_level');
    expect(requiredMetaViolation('TIKTOK', null, {privacy_level: ''}, 'tiktok_photo')?.field).toBe('privacy_level');
  });

  it('accepts every privacy level', () => {
    for (const level of ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY']) {
      expect(requiredMetaViolation('TIKTOK', null, {privacy_level: level}, 'tiktok_video')).toBeNull();
    }
  });

  it('refuses a private post that is branded content', () => {
    expect(requiredMetaViolation('TIKTOK', null, {privacy_level: 'SELF_ONLY', brand_content_toggle: true}, 'tiktok_video')).toMatchObject({
      field: 'privacy_level',
      code: 'posts.form.tiktok.privacy.private_disabled_branded',
    });
    expect(requiredMetaViolation('TIKTOK', null, {privacy_level: 'PUBLIC_TO_EVERYONE', brand_content_toggle: true}, 'tiktok_video')).toBeNull();
  });

  it('refuses an unknown privacy level and a non boolean flag even on a draft', () => {
    expect(codes(validateMeta('TIKTOK', 'tiktok_video', {privacy_level: 'bogus'}, false))).toEqual(['privacy_level:validation.in']);
    expect(codes(validateMeta('TIKTOK', 'tiktok_video', {allow_comments: 'yes', is_aigc: 1}, false))).toEqual(['allow_comments:validation.boolean', 'is_aigc:validation.boolean']);
    expect(validateMeta('TIKTOK', 'tiktok_video', {privacy_level: null, auto_add_music: true, disclose: false, brand_organic_toggle: true}, false)).toEqual([]);
  });

  it('checks the privacy level only when publishing, so a draft keeps it open', () => {
    expect(validateMeta('TIKTOK', 'tiktok_video', {}, false)).toEqual([]);
    expect(codes(validateMeta('TIKTOK', 'tiktok_video', {}, true))).toEqual(['privacy_level:posts.form.tiktok.privacy_required']);
  });
});

describe('pinterest settings', () => {
  it('needs a board to publish and takes a link and title within their limits', () => {
    expect(requiredMetaViolation('PINTEREST', null, {}, 'pinterest_pin')).toMatchObject({field: 'board_id', code: 'posts.form.pinterest.board_required'});
    expect(requiredMetaViolation('PINTEREST', null, {board_id: '12'}, 'pinterest_pin')).toBeNull();
    expect(codes(validateMeta('PINTEREST', 'pinterest_pin', {link: 'ftp://x', title: 'a'.repeat(101)}, false))).toEqual(['title:posts.form.pinterest.title_max', 'link:posts.form.pinterest.link_invalid']);
    expect(codes(validateMeta('PINTEREST', 'pinterest_pin', {link: `https://example.com/${'a'.repeat(2048)}`}, false))).toEqual(['link:posts.form.pinterest.link_max']);
    expect(validateMeta('PINTEREST', 'pinterest_pin', {link: 'https://example.com/a', title: 'Pin', board_id: '1'}, true)).toEqual([]);
  });
});

describe('youtube settings', () => {
  it('refuses a title with angle brackets even on a draft, and only for youtube', () => {
    expect(codes(validateMeta('YOUTUBE', 'youtube_short', {title: 'a<b'}, false))).toEqual(['title:posts.form.youtube.title_invalid']);
    expect(codes(validateMeta('YOUTUBE', 'youtube_video', {title: 'a>b'}, false))).toEqual(['title:posts.form.youtube.title_invalid']);
    expect(validateMeta('INSTAGRAM', 'instagram_feed', {title: 'a<b'}, false)).toEqual([]);
    expect(validateMeta('PINTEREST', 'pinterest_pin', {title: 'a<b'}, false)).toEqual([]);
  });

  it('keeps the enum keys to their values and the category to the fixed ids, numeric ids included', () => {
    expect(codes(validateMeta('YOUTUBE', 'youtube_short', {privacy_status: 'secret', license: 'free', category_id: '99'}, false))).toEqual([
      'category_id:validation.in',
      'privacy_status:validation.in',
      'license:validation.in',
    ]);
    expect(validateMeta('YOUTUBE', 'youtube_short', {privacy_status: 'unlisted', license: 'creativeCommon', category_id: 22, notify_subscribers: false, embeddable: true, made_for_kids: false, is_ai_generated: true}, false)).toEqual([]);
    expect(sanitizeMeta({category_id: 22})).toEqual({category_id: '22'});
  });

  it('checks the description in bytes and as valid text', () => {
    expect(codes(validateMeta('YOUTUBE', 'youtube_short', {description: '€'.repeat(2000)}, false))).toEqual(['description:posts.form.youtube.description_max']);
    expect(codes(validateMeta('YOUTUBE', 'youtube_short', {description: 5}, false))).toEqual(['description:posts.form.youtube.description_invalid']);
    expect(validateMeta('YOUTUBE', 'youtube_short', {description: null}, true)).toEqual([]);
    expect(validateMeta('INSTAGRAM', 'instagram_feed', {description: 'x'.repeat(6000)}, false)).toEqual([]);
  });

  it('derives the title from the first line of the text and needs one to publish', () => {
    expect(youtubeTitle({title: '  Mine  '}, 'Text')).toBe('Mine');
    expect(youtubeTitle({}, '\n <b>Hello</b> <i>x</i>\nsecond')).toBe('Hello x');
    expect(youtubeTitle({}, `${'a'.repeat(120)}`)).toHaveLength(100);
    expect(contentMetaViolation('YOUTUBE', {}, '')).toMatchObject({field: 'title', code: 'posts.form.youtube.title_required'});
    expect(contentMetaViolation('YOUTUBE', {}, 'A caption')).toBeNull();
    expect(contentMetaViolation('YOUTUBE', {title: 'T'}, '')).toBeNull();
    expect(contentMetaViolation('INSTAGRAM', {}, '')).toBeNull();
  });
});

describe('threads and facebook settings', () => {
  it('stores a topic tag without its # and refuses one Threads would', () => {
    expect(sanitizeMeta({topic_tag: ' #cats '})).toEqual({topic_tag: 'cats'});
    expect(validateMeta('THREADS', 'threads_post', {topic_tag: '#cats'}, false)).toEqual([]);
    for (const bad of ['', '#', 'a.b', 'a&b', 'a'.repeat(51)]) {
      expect(codes(validateMeta('THREADS', 'threads_post', {topic_tag: bad}, false))).toEqual(['topic_tag:posts.form.threads.topic_invalid']);
    }
    expect(validateMeta('THREADS', 'threads_post', {topic_tag: 'a'.repeat(50)}, false)).toEqual([]);
  });

  it('takes link_preview as a strict boolean', () => {
    expect(validateMeta('FACEBOOK', 'facebook_post', {link_preview: false}, false)).toEqual([]);
    expect(codes(validateMeta('FACEBOOK', 'facebook_post', {link_preview: 'false'}, false))).toEqual(['link_preview:validation.boolean']);
  });

  it('has no settings on telegram, facebook reels or stories', () => {
    expect(knownMetaKeysFor('TELEGRAM')).toEqual([]);
    expect(validateMeta('TELEGRAM', 'telegram_post', {anything: 1}, true)).toEqual([]);
    expect(validateMeta('FACEBOOK', 'facebook_reel', {}, true)).toEqual([]);
  });
});

describe('known meta keys', () => {
  it('keeps every key that has a rule on some network and drops the rest', () => {
    const meta = {aspect_ratio: '9:16', privacy_level: 'SELF_ONLY', board_id: '1', topic_tag: 't', link_preview: false, title: 'x', category_id: '22', share_to_feed: true, bogus: 1};
    expect(Object.keys(onlyKnownMeta(meta)).sort()).toEqual(['board_id', 'category_id', 'link_preview', 'privacy_level', 'share_to_feed', 'title', 'topic_tag']);
    expect(KNOWN_META_KEYS).toEqual(expect.arrayContaining(['thread_replies', 'poll', 'allow_duet', 'notify_subscribers', 'made_for_kids']));
    expect(KNOWN_META_KEYS).not.toContain('aspect_ratio');
  });

  it('can narrow the keys to one network', () => {
    expect(Object.keys(onlyKnownMeta({privacy_level: 'SELF_ONLY', board_id: '1', thread_replies: []}, 'PINTEREST')).sort()).toEqual(['board_id']);
    expect(knownMetaKeysFor('THREADS')).toEqual(expect.arrayContaining(['topic_tag', 'poll', 'thread_replies']));
    expect(knownMetaKeysFor('THREADS')).not.toContain('privacy_level');
  });
});

describe('threads polls', () => {
  it('refuses repeated, long or too many choices even on a draft', () => {
    expect(codes(validateMeta('THREADS', 'threads_poll', {poll: {options: ['Yes', 'yes ']}}, false))).toEqual(['poll.options:posts.form.poll.options_distinct']);
    expect(codes(validateMeta('THREADS', 'threads_poll', {poll: {options: ['a', 'b'.repeat(26)]}}, false))).toEqual(['poll.options.1:posts.form.poll.choice_max']);
    expect(codes(validateMeta('THREADS', 'threads_poll', {poll: {options: ['a', 'b', 'c', 'd', 'e']}}, false))).toEqual(['poll.options:posts.form.poll.options_max']);
    expect(validateMeta('THREADS', 'threads_poll', {poll: {options: ['a', 'b']}}, false)).toEqual([]);
  });

  it('needs two choices to schedule or publish', () => {
    expect(codes(validateMeta('THREADS', 'threads_poll', {poll: {options: ['only', '  ']}}, true))).toEqual(['poll.options:posts.form.poll.options_required']);
    expect(validateMeta('THREADS', 'threads_poll', {poll: {options: ['a', 'b']}}, true)).toEqual([]);
    expect(validateMeta('THREADS', 'threads_post', {}, true)).toEqual([]);
  });
});

describe('thread replies on Threads', () => {
  const replies = (list: unknown[]) => ({thread_replies: list});

  it('takes up to 24 text, media or poll replies and refuses an empty or long one', () => {
    expect(threadReplyViolations('threads_post', replies(['2/', {text: '3/', media: [{url: 'https://x/a.jpg'}]}]))).toEqual([]);
    expect(threadReplyViolations('threads_post', replies(Array.from({length: 25}, () => 'x')))[0]).toMatchObject({field: 'thread_replies', code: 'posts.form.thread.too_many', params: {max: 24}});
    expect(threadReplyViolations('threads_post', replies(['ok', '  ']))[0]).toMatchObject({field: 'thread_replies.1', code: 'posts.form.thread.reply_empty'});
    expect(threadReplyViolations('threads_post', replies(['a'.repeat(501)]))[0]).toMatchObject({field: 'thread_replies.0', code: 'posts.form.thread.reply_too_long', params: {limit: 500, over: 1}});
    expect(threadReplyViolations('threads_post', replies([{text: 'x', media: Array.from({length: 11}, () => ({url: 'https://x/a.jpg'}))}]))[0]).toMatchObject({field: 'thread_replies.0.media', code: 'posts.form.warnings.max_files_exceeded', params: {max: 10, current: 11}});
  });

  it('refuses replies under a ghost post and on networks that take none', () => {
    expect(threadReplyViolations('threads_ghost_post', replies(['x']))[0]).toMatchObject({field: 'thread_replies', code: 'posts.form.thread.ghost_post'});
    expect(threadReplyViolations('facebook_post', replies(['x']))[0]).toMatchObject({field: 'thread_replies', code: 'posts.form.thread.unsupported'});
    expect(threadReplyViolations('telegram_post', replies(['x']))[0]?.code).toBe('posts.form.thread.unsupported');
    expect(threadReplyViolations('threads_post', {})).toEqual([]);
  });

  it('checks a reply poll: its text is the question and its choices follow the poll rules', () => {
    const poll = (text: string, options: string[]) => replies([{text, poll: {options}}]);
    expect(threadReplyViolations('threads_post', poll('Which?', ['a', 'b']))).toEqual([]);
    expect(threadReplyViolations('threads_post', poll('', ['a', 'b']))[0]).toMatchObject({field: 'thread_replies.0', code: 'posts.form.poll.question_required'});
    expect(threadReplyViolations('threads_post', poll('Which?', ['a']))[0]).toMatchObject({field: 'thread_replies.0.poll.options', code: 'posts.form.poll.options_required'});
    expect(threadReplyViolations('threads_post', poll('Which?', ['a', 'A']))[0]).toMatchObject({field: 'thread_replies.0.poll.options', code: 'posts.form.poll.options_distinct'});
  });
});

describe('caption limits of the other networks', () => {
  it('measures each network by its own limit', () => {
    expect(contentLimitViolations('THREADS', 'threads_post', 'a'.repeat(501))[0]).toMatchObject({code: 'posts.errors.content_too_long', params: {max: 500, over: 1}});
    expect(contentLimitViolations('PINTEREST', 'pinterest_pin', 'a'.repeat(801))[0]?.params).toMatchObject({max: 800});
    expect(contentLimitViolations('YOUTUBE', 'youtube_short', 'a'.repeat(5000))).toEqual([]);
    expect(contentLimitViolations('TELEGRAM', 'telegram_post', 'a'.repeat(4097))[0]?.params).toMatchObject({max: 4096});
  });

  it('does not count html markup toward a cap and measures telegram against the rendered text', () => {
    expect(contentLimitViolations('THREADS', 'threads_post', `<p><strong>${'a'.repeat(500)}</strong></p>`)).toEqual([]);
    const ampersands = Array.from({length: 900}, () => 'a').join(' & ');
    expect(contentLimitViolations('TELEGRAM', 'telegram_post', ampersands)).toEqual([]);
  });

  it('counts the hashtags of the plain text of an html caption, and a captionless story is measured for neither', () => {
    expect(contentLimitViolations('INSTAGRAM', 'instagram_feed', '<p>#a #b #c #d #e #f</p>')[0]).toMatchObject({code: 'posts.errors.too_many_hashtags'});
    expect(contentLimitViolations('INSTAGRAM', 'instagram_story', `${'a '.repeat(3000)}#a #b #c #d #e #f`)).toEqual([]);
    expect(contentLimitViolations('FACEBOOK', 'facebook_story', 'a'.repeat(20000))).toEqual([]);
  });
});
