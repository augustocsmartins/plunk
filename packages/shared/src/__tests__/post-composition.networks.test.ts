import {describe, expect, it} from 'vitest';

import {type ChannelInfo, type Composition, validateComposition} from '../post-composition.js';

const now = new Date('2026-12-01T12:00:00Z');
const future = '2026-12-05T12:00:00Z';
const channels = new Map<string, ChannelInfo>([
  ['th1', {id: 'th1', network: 'THREADS', hasPostingSchedule: true}],
  ['tt1', {id: 'tt1', network: 'TIKTOK', hasPostingSchedule: true}],
  ['yt1', {id: 'yt1', network: 'YOUTUBE', hasPostingSchedule: true}],
  ['pi1', {id: 'pi1', network: 'PINTEREST', hasPostingSchedule: true}],
  ['fb1', {id: 'fb1', network: 'FACEBOOK', hasPostingSchedule: true}],
  ['tg1', {id: 'tg1', network: 'TELEGRAM', hasPostingSchedule: true}],
]);
const video = {id: 'v1', path: 'p', url: 'https://cdn/v.mp4', type: 'video', mime_type: 'video/mp4', size: 1000, meta: {width: 1080, height: 1920, duration: 30}};
const draft = (destination: Composition['destinations'][number], content = 'Hello'): Composition => ({status: 'draft', content, destinations: [destination]});
const scheduled = (destination: Composition['destinations'][number], content = 'Hello'): Composition => ({status: 'scheduled', scheduled_at: future, content, media: [], destinations: [destination]});
const errors = (composition: Composition) => validateComposition(composition, channels, now).errors.map(error => `${error.field}:${error.code}`);

// Ported from TryPost: NetworkRulesParityTest, PostCompositionValidator through the stage 5 networks, PublishContentValidatorTest (caption limit).
describe('validateComposition on the stage 5 networks', () => {
  it('refuses the settings no post may store, even as a draft', () => {
    expect(errors(draft({social_account_id: 'th1', meta: {topic_tag: 'a.b'}}))).toEqual(['destinations.0.meta.topic_tag:posts.form.threads.topic_invalid']);
    expect(errors(draft({social_account_id: 'tt1', meta: {privacy_level: 'bogus'}}))).toEqual(['destinations.0.meta.privacy_level:validation.in']);
    expect(errors(draft({social_account_id: 'yt1', meta: {title: 'a<b'}}))).toEqual(['destinations.0.meta.title:posts.form.youtube.title_invalid']);
    expect(errors(draft({social_account_id: 'fb1', meta: {link_preview: 'no'}}))).toEqual(['destinations.0.meta.link_preview:validation.boolean']);
  });

  it('keeps a draft open: no privacy, board or title is asked before scheduling', () => {
    for (const id of ['th1', 'tt1', 'yt1', 'pi1', 'fb1', 'tg1']) expect(errors(draft({social_account_id: id}))).toEqual([]);
  });

  it('asks for the required settings when scheduling, besides saying the network is not live yet', () => {
    expect(errors(scheduled({social_account_id: 'tt1', media: [video]}))).toEqual(expect.arrayContaining(['destinations.0.meta.privacy_level:posts.form.tiktok.privacy_required', 'destinations.0.content_type:posts.errors.network_not_supported']));
    expect(errors(scheduled({social_account_id: 'pi1', media: [video]}))).toEqual(expect.arrayContaining(['destinations.0.meta.board_id:posts.form.pinterest.board_required']));
  });

  it('refuses scheduling a youtube video with no text and no title, and takes either', () => {
    expect(errors(scheduled({social_account_id: 'yt1', media: [video]}, ''))).toContain('destinations.0.meta.title:posts.form.youtube.title_required');
    expect(errors(scheduled({social_account_id: 'yt1', media: [video]}, 'A caption'))).not.toContain('destinations.0.meta.title:posts.form.youtube.title_required');
    expect(errors(scheduled({social_account_id: 'yt1', media: [video], meta: {title: 'Mine'}}, ''))).not.toContain('destinations.0.meta.title:posts.form.youtube.title_required');
  });

  it('accepts youtube_video as a YouTube destination and refuses it on another network', () => {
    expect(errors(draft({social_account_id: 'yt1', content_type: 'youtube_video'}))).toEqual([]);
    expect(errors(draft({social_account_id: 'tt1', content_type: 'youtube_video'}))).toEqual(['destinations.0.content_type:validation.in']);
  });

  it('needs the question of a Threads poll in the text and no media', () => {
    const poll = {social_account_id: 'th1', content_type: 'threads_poll', meta: {poll: {options: ['a', 'b']}}};
    expect(errors(scheduled(poll, ''))).toContain('destinations.0.content:posts.form.poll.question_required');
    expect(errors(scheduled(poll, 'Which?'))).not.toContain('destinations.0.content:posts.form.poll.question_required');
    expect(errors(scheduled({...poll, meta: {poll: {options: ['a']}}}, 'Which?'))).toContain('destinations.0.meta.poll.options:posts.form.poll.options_required');
    expect(errors(scheduled({...poll, media: [video]}, 'Which?'))).toContain('destinations.0.media:posts.errors.media_not_accepted');
  });

  it('checks the thread replies of a Threads post and refuses them on a network that takes none', () => {
    expect(errors(scheduled({social_account_id: 'th1', meta: {thread_replies: ['2/', '']}}))).toContain('destinations.0.meta.thread_replies.1:posts.form.thread.reply_empty');
    expect(errors(scheduled({social_account_id: 'th1', content_type: 'threads_ghost_post', meta: {thread_replies: ['x']}}))).toContain('destinations.0.meta.thread_replies:posts.form.thread.ghost_post');
    expect(errors(scheduled({social_account_id: 'tg1', meta: {thread_replies: ['x']}}))).toContain('destinations.0.meta.thread_replies:posts.form.thread.unsupported');
  });

  it('measures the caption by its network at scheduling time, not by a time', () => {
    expect(errors(scheduled({social_account_id: 'th1'}, 'a'.repeat(500)))).not.toContain('destinations.0.content:posts.errors.content_too_long');
    expect(errors(scheduled({social_account_id: 'th1'}, 'a'.repeat(501)))).toContain('destinations.0.content:posts.errors.content_too_long');
    expect(errors(draft({social_account_id: 'th1'}, 'a'.repeat(501)))).toEqual([]);
  });
});
