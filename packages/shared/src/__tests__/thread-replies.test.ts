import {describe, expect, it} from 'vitest';

import {contentTypeNetwork, maxThreadReplies, takesThreadReplies} from '../post-content-types.js';
import type {ContentType, SocialNetwork} from '../post-content-types.js';
import {sanitizeContent} from '../post-sanitizer.js';
import {knownMetaKeysFor, onlyKnownMeta, threadRepliesOf, threadReplyViolations} from '../post-network-rules.js';

const replies = (list: unknown[]) => ({thread_replies: list});
const first = (type: ContentType, list: unknown[]) => threadReplyViolations(type, replies(list))[0];

// Ported from TryPost: tests/Unit/ThreadRepliesTest.php and ThreadRepliesParityTest.php (the shared rules; the checkpoint cases of that file
// are in apps/api `PublishesThreads.test.ts`, the poll cases in `post-poll-rules.test.ts`), plus ThreadReplyMediaUrlParityTest, whose
// URL hosting is Plunk's `media` + upload token model (see `ThreadReplyMedia.test.ts`).
describe('thread replies are checked per network', () => {
  it('lets an Instagram feed post or Reel take one text comment, and a story none', () => {
    expect(threadReplyViolations('instagram_feed', replies(['Link in bio']))).toEqual([]);
    expect(threadReplyViolations('instagram_reel', replies(['Link in bio']))).toEqual([]);
    expect(first('instagram_feed', ['one', 'two'])).toMatchObject({field: 'thread_replies', code: 'posts.form.thread.too_many', params: {max: 1}});
    expect(first('instagram_story', ['Link in bio'])).toMatchObject({field: 'thread_replies', code: 'posts.form.thread.instagram_story'});
  });

  it('chains up to 24 replies on Threads and takes none on the networks that cannot chain', () => {
    expect(threadReplyViolations('threads_post', replies(Array.from({length: 24}, (_, index) => `Reply ${index}`)))).toEqual([]);
    expect(first('threads_post', Array.from({length: 25}, () => 'x'))).toMatchObject({code: 'posts.form.thread.too_many', params: {max: 24}});
    for (const type of ['facebook_post', 'tiktok_video', 'youtube_short', 'pinterest_pin', 'telegram_post'] as const) {
      expect(first(type, ['x']), type).toMatchObject({field: 'thread_replies', code: 'posts.form.thread.unsupported'});
    }
  });

  it('makes a post type that stands alone refuse replies with its own message', () => {
    expect(first('threads_ghost_post', ['x'])?.code).toBe('posts.form.thread.ghost_post');
    expect(first('instagram_story', ['x'])?.code).toBe('posts.form.thread.instagram_story');
    expect(first('facebook_post', ['x'])?.code).toBe('posts.form.thread.unsupported');
  });

  it('takes how many replies a network takes from its replies setting', () => {
    expect(maxThreadReplies('threads_post')).toBe(24);
    expect(maxThreadReplies('threads_post', false)).toBe(0);
    expect(maxThreadReplies('instagram_feed')).toBe(1);
    expect(maxThreadReplies('instagram_story')).toBe(0);
    expect(takesThreadReplies('facebook_post')).toBe(false);
  });

  it('says every network that chains replies sets how many it takes, and none sets more than the ceiling', () => {
    const types: Record<SocialNetwork, ContentType> = {INSTAGRAM: 'instagram_feed', FACEBOOK: 'facebook_post', THREADS: 'threads_post', TIKTOK: 'tiktok_video', YOUTUBE: 'youtube_short', PINTEREST: 'pinterest_pin', TELEGRAM: 'telegram_post'};
    for (const [network, type] of Object.entries(types)) {
      expect(contentTypeNetwork(type)).toBe(network);
      expect(maxThreadReplies(type), network).toBeGreaterThanOrEqual(0);
      expect(maxThreadReplies(type), network).toBeLessThanOrEqual(24);
    }
  });

  it('keeps thread_replies in the meta of the networks that take replies, and drops it elsewhere (so a save keeps it)', () => {
    expect(knownMetaKeysFor('THREADS')).toContain('thread_replies');
    expect(knownMetaKeysFor('INSTAGRAM')).toContain('thread_replies');
    expect(knownMetaKeysFor('FACEBOOK')).not.toContain('thread_replies');
    expect(onlyKnownMeta({thread_replies: ['x'], topic_tag: 'a', other: 1}, 'THREADS')).toEqual({thread_replies: ['x'], topic_tag: 'a'});
    expect(onlyKnownMeta({thread_replies: ['x']}, 'TELEGRAM')).toEqual({});
  });
});

describe('what a reply is', () => {
  it('reads a string as a text reply and keeps the media and poll of an object', () => {
    const media = {id: 'm1', url: 'https://x/a.jpg'};
    expect(threadRepliesOf(replies(['Two', {text: 'Three', media: [media]}, {text: 'Four?', poll: {options: [' a ', 'b']}}]))).toEqual([
      {text: 'Two', media: []},
      {text: 'Three', media: [media]},
      {text: 'Four?', media: [], poll: {options: ['a', 'b']}},
    ]);
    expect(threadRepliesOf(replies([{text: 7}, 5]))).toEqual([{text: '', media: []}, {text: '', media: []}]);
    expect(threadRepliesOf({})).toEqual([]);
  });

  it('is a reply with only media valid, and an empty one not', () => {
    expect(threadReplyViolations('threads_post', replies([{text: '', media: [{id: 'm1', url: 'https://x/a.jpg'}]}]))).toEqual([]);
    expect(first('threads_post', [{text: '', media: []}])).toMatchObject({field: 'thread_replies.0', code: 'posts.form.thread.reply_empty'});
    expect(first('threads_post', [{text: '<p> </p>', media: []}])?.code).toBe('posts.form.thread.reply_empty');
  });

  it('is a reply publishes as its network post type and takes its media rules: up to 10 items', () => {
    const items = (count: number) => Array.from({length: count}, (_, index) => ({id: `m${index}`, url: 'https://x/a.jpg'}));
    expect(threadReplyViolations('threads_post', replies([{text: 'Look', media: items(10)}]))).toEqual([]);
    expect(first('threads_post', [{text: 'Look', media: items(11)}])).toMatchObject({field: 'thread_replies.0.media', code: 'posts.form.warnings.max_files_exceeded', params: {max: 10, current: 11}});
  });

  it('measures a reply with the network sanitizer, like the post itself', () => {
    expect(sanitizeContent('<p>One <b>two</b> &amp; three</p>', 'THREADS')).toBe('One two & three');
    expect(threadReplyViolations('threads_post', replies([`<p><b>${'a'.repeat(500)}</b></p>`]))).toEqual([]);
    expect(first('threads_post', ['a'.repeat(501)])).toMatchObject({field: 'thread_replies.0', code: 'posts.form.thread.reply_too_long', params: {limit: 500, over: 1}});
  });

  it('checks the replies against the default post type when the content type is omitted by the caller', () => {
    expect(threadReplyViolations('threads_post', replies(['ok']))).toEqual([]);
    expect(threadReplyViolations('threads_post', null)).toEqual([]);
    expect(threadReplyViolations('threads_post', undefined)).toEqual([]);
  });
});
