import {describe, expect, it} from 'vitest';

import {validateComposition, type Composition, type ChannelInfo} from '../post-composition.js';
import {sanitizeMeta, threadRepliesOf, threadReplyViolations, validateMeta} from '../post-network-rules.js';

const FUTURE = '2030-06-05T12:00:00.000Z';
const NOW = new Date('2030-06-01T00:00:00Z');
const media = (id: string) => ({id, path: `plunk/w/${id}.jpg`, url: `https://m.test/${id}.jpg`, type: 'image', mime_type: 'image/jpeg', original_filename: `${id}.jpg`, size: 1000, meta: {width: 1080, height: 1350}});

const channel = (network: ChannelInfo['network'], repliesEnabled = true): Map<string, ChannelInfo> => new Map([['c1', {id: 'c1', network, hasPostingSchedule: true, repliesEnabled} as ChannelInfo]]);
const compose = (type: string, meta: Record<string, unknown>, options: {network?: ChannelInfo['network']; status?: string; repliesEnabled?: boolean; content?: string} = {}) => {
  const composition = {status: options.status ?? 'scheduled', scheduled_at: FUTURE, content: options.content ?? 'First', destinations: [{social_account_id: 'c1', content_type: type, meta}]} as unknown as Composition;
  return validateComposition(composition, channel(options.network ?? 'THREADS', options.repliesEnabled), NOW);
};
const fields = (result: ReturnType<typeof compose>) => result.errors.map(error => error.field);
const metaFields = (result: ReturnType<typeof compose>) => fields(result).filter(field => field.includes('.meta.'));

// Ported from TryPost: tests/Feature/Parity/ThreadsParityTest.php (one rule set for the web, the API and MCP; here the shared rules every one of
// them runs) and the Threads rows of NetworkRulesParityTest. The LinkedIn comment cases have no channel in Plunk.
describe('thread replies, whichever way a post comes in', () => {
  it('stores replies sent as strings as text objects', () => {
    expect(threadRepliesOf({thread_replies: ['Second', 'Third']}).map(reply => reply.text)).toEqual(['Second', 'Third']);
    expect(threadRepliesOf({thread_replies: ['Second']})[0]).toEqual({text: 'Second', media: []});
  });

  it('accepts a scheduled thread with text replies the same way on every network that chains', () => {
    for (const [network, type] of [['THREADS', 'threads_post']] as const) {
      expect(metaFields(compose(type, {thread_replies: ['Second', 'Third']}, {network})), network).toEqual([]);
    }
    expect(metaFields(compose('instagram_feed', {thread_replies: ['one comment']}, {network: 'INSTAGRAM'}))).toEqual([]);
  });

  it('keeps the media of a reply with the reply', () => {
    const result = compose('threads_post', {thread_replies: [{text: 'Look', media: [media('r1')]}]});
    expect(metaFields(result)).toEqual([]);
    expect(result.destinations[0]!.meta.thread_replies).toEqual([{text: 'Look', media: [media('r1')]}]);
  });

  it('reads a reply back as a text and media object', () => {
    expect(threadRepliesOf({thread_replies: ['A', {text: 'B', media: [media('r1')]}]})).toEqual([{text: 'A', media: []}, {text: 'B', media: [media('r1')]}]);
  });

  it('refuses a reply over the limit, five-plus images over the cap, and more than 24 replies, with the same field and message code', () => {
    expect(metaFields(compose('threads_post', {thread_replies: ['a'.repeat(501)]}))).toContain('destinations.0.meta.thread_replies.0');
    expect(metaFields(compose('threads_post', {thread_replies: [{text: 'x', media: Array.from({length: 11}, (_, index) => media(`m${index}`))}]}))).toContain('destinations.0.meta.thread_replies.0.media');
    const result = compose('threads_post', {thread_replies: Array.from({length: 25}, () => 'x')});
    expect(result.errors.find(error => error.field === 'destinations.0.meta.thread_replies')).toMatchObject({code: 'posts.form.thread.too_many', params: {max: 24}});
    // A draft keeps a thread it could not schedule yet.
    expect(metaFields(compose('threads_post', {thread_replies: Array.from({length: 25}, () => 'x')}, {status: 'draft'}))).toEqual([]);
    expect(threadReplyViolations('threads_post', {thread_replies: Array.from({length: 25}, () => 'x')})[0]).toMatchObject({code: 'posts.form.thread.too_many'});
  });

  it('refuses replies on a network that cannot chain', () => {
    const result = compose('facebook_post', {thread_replies: ['x']}, {network: 'FACEBOOK'});
    expect(fields(result)).not.toContain('destinations.0.meta.thread_replies.0');
    expect(threadReplyViolations('facebook_post', {thread_replies: ['x']})[0]?.code).toBe('posts.form.thread.unsupported');
  });

  it('refuses a thread under a ghost post when it is scheduled', () => {
    expect(compose('threads_ghost_post', {thread_replies: ['x']}).errors.find(error => error.field === 'destinations.0.meta.thread_replies')?.code).toBe('posts.form.thread.ghost_post');
  });

  it('refuses a reply poll with a repeated choice even as a draft, and keeps only its choices', () => {
    const repeated = compose('threads_post', {thread_replies: [{text: 'Which?', poll: {options: ['a', 'A']}}]}, {status: 'draft'});
    expect(fields(repeated)).toContain('destinations.0.meta.thread_replies.0.poll.options');
    const valid = compose('threads_post', {thread_replies: [{text: 'Which?', poll: {options: ['a', 'b'], duration_minutes: 60, multiple: true}}]}, {status: 'draft'});
    expect(metaFields(valid)).toEqual([]);
    expect(threadRepliesOf(valid.destinations[0]!.meta)[0]!.poll).toEqual({options: ['a', 'b']});
  });

  it('keeps only the choices of a Threads poll, on the post and on a reply, dropping a length or a switch', () => {
    expect(sanitizeMeta({poll: {options: [' a ', 'b'], duration_minutes: 60, multiple: true, hide_totals: true}}).poll).toEqual({options: ['a', 'b']});
    expect(threadRepliesOf({thread_replies: [{text: 'Which?', poll: {options: ['a', 'b'], duration_minutes: 60, multiple: true}}]})[0]!.poll).toEqual({options: ['a', 'b']});
  });

  it('keeps a stored thread through a save that touches only the text', () => {
    expect(sanitizeMeta({thread_replies: ['x'], topic_tag: '#laravel', junk: 1})).toEqual({thread_replies: ['x'], topic_tag: 'laravel'});
  });
});

describe('Threads settings at the composition', () => {
  it('stores the topic without its # and refuses one Threads would', () => {
    expect(metaFields(compose('threads_post', {topic_tag: '#laravel'}))).toEqual([]);
    expect(compose('threads_post', {topic_tag: 'a.b'}).errors.map(error => `${error.field}:${error.code}`)).toContain('destinations.0.meta.topic_tag:posts.form.threads.topic_invalid');
    expect(validateMeta('THREADS', 'threads_post', {topic_tag: 'a'.repeat(51)}, false)).toEqual([{field: 'topic_tag', code: 'posts.form.threads.topic_invalid'}]);
  });

  it('blocks a thread on an account without the replies grant only when it is scheduled (the API says so with reconnect.thread_replies)', () => {
    expect(metaFields(compose('threads_post', {thread_replies: ['Second']}, {status: 'draft', repliesEnabled: false}))).toEqual([]);
    expect(threadReplyViolations('threads_post', {thread_replies: ['Second']})).toEqual([]);
  });

  it('refuses a poll with media, even as a draft', () => {
    const composition = {status: 'draft', content: 'Which?', media: [media('m1')], destinations: [{social_account_id: 'c1', content_type: 'threads_poll', meta: {poll: {options: ['a', 'b']}}}]} as unknown as Composition;
    const result = validateComposition(composition, channel('THREADS'), NOW);
    expect(result.errors.map(error => `${error.field}:${error.code}`)).toContain('media:posts.errors.media_not_accepted');
  });
});
