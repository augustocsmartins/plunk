import {describe, expect, it} from 'vitest';

import {normalizePoll, pollChoices, pollFirstViolation, pollFormatErrors, pollOptionsCountViolation, pollPublishViolation, pollQuestionViolation, threadsPollPayload} from '../post-poll-rules.js';

// Ported from TryPost: tests/Unit/Support/Social/PollTest.php and MastodonThreadsPollParityTest (the Threads rows):
// 2 to 4 choices of 1 to 25 UTF-16 units, no two the same, the post text is the question, no media.
describe('threads poll', () => {
  it('reads the choices as trimmed, non blank text', () => {
    expect(pollChoices(['  a ', '', 3, 'b', '   '])).toEqual(['a', 'b']);
    expect(pollChoices(undefined)).toEqual([]);
  });

  it('normalizes what a client sent: submitted choices trimmed, length and flags as numbers and booleans', () => {
    expect(normalizePoll({options: [' a ', 5, 'b'], duration_minutes: '60', multiple: 'true', hide_totals: null})).toEqual({options: ['a', '', 'b'], duration_minutes: 60, multiple: true});
  });

  it('allows four choices at most, counting only filled ones', () => {
    expect(pollOptionsCountViolation(['a', 'b', 'c', 'd'])).toBeNull();
    expect(pollOptionsCountViolation(['a', 'b', 'c', 'd', ' '])).toBeNull();
    expect(pollOptionsCountViolation(['a', 'b', 'c', 'd', 'e'])).toMatchObject({code: 'posts.form.poll.options_max', params: {max: 4}});
  });

  it('refuses repeated choices (case insensitive) and a choice over 25 characters, with the index of the long one', () => {
    expect(pollFormatErrors({poll: {options: ['A', 'a']}})).toEqual([{field: 'poll.options', code: 'posts.form.poll.options_distinct'}]);
    expect(pollFormatErrors({poll: {options: ['ok', 'x'.repeat(26)]}})).toEqual([{field: 'poll.options.1', code: 'posts.form.poll.choice_max', params: {max: 25}}]);
    expect(pollFormatErrors({poll: {options: ['ok', 'x'.repeat(25)]}})).toEqual([]);
    expect(pollFormatErrors({poll: {options: ['a', 'A']}}, 'thread_replies.2.')[0]?.field).toBe('thread_replies.2.poll.options');
  });

  it('counts a choice in UTF-16 units, so an emoji takes two', () => {
    expect(pollFormatErrors({poll: {options: ['a', '😀'.repeat(13)]}})).toHaveLength(1);
    expect(pollFormatErrors({poll: {options: ['a', '😀'.repeat(12)]}})).toEqual([]);
  });

  it('needs two choices; the first violation is a format error before a missing choice', () => {
    expect(pollFirstViolation({poll: {options: ['one']}})).toMatchObject({field: 'poll.options', code: 'posts.form.poll.options_required', params: {min: 2}});
    expect(pollFirstViolation({poll: {options: ['a', 'A', 'b']}})?.code).toBe('posts.form.poll.options_distinct');
    expect(pollFirstViolation({poll: {options: ['a', 'b']}})).toBeNull();
    expect(pollFirstViolation({})?.code).toBe('posts.form.poll.options_required');
  });

  it('needs the question in the text and takes no media', () => {
    expect(pollQuestionViolation('  ')).toMatchObject({field: 'content', code: 'posts.form.poll.question_required'});
    expect(pollQuestionViolation('<p> </p>')?.code).toBe('posts.form.poll.question_required');
    expect(pollQuestionViolation('Which one?')).toBeNull();
    expect(pollPublishViolation('Which?', true, {poll: {options: ['a', 'b']}})).toMatchObject({field: 'media', code: 'posts.errors.media_not_accepted'});
    expect(pollPublishViolation('', false, {poll: {options: ['a', 'b']}})?.code).toBe('posts.form.poll.question_required');
    expect(pollPublishViolation('Which?', false, {poll: {options: ['a']}})?.code).toBe('posts.form.poll.options_required');
    expect(pollPublishViolation('Which?', false, {poll: {options: ['a', 'b']}})).toBeNull();
  });

  it('sends the choices as the option_a to option_d the Threads API names', () => {
    expect(threadsPollPayload({poll: {options: ['a', 'b', 'c']}})).toEqual({option_a: 'a', option_b: 'b', option_c: 'c'});
    expect(threadsPollPayload({poll: {options: ['a', 'b', 'c', 'd', 'e']}})).toEqual({option_a: 'a', option_b: 'b', option_c: 'c', option_d: 'd'});
  });
});
