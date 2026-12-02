import {defaultContentType} from '@plunk/shared';
import {describe, expect, it} from 'vitest';

import {account, image} from '../__fixtures__';
import {type CompositionState, initialState} from '../composition';
import type {MediaItem} from '../types';
import {composerValidation} from '../validation';

const FUTURE = '2030-06-05T12:00:00.000Z';
const NOW = new Date('2030-06-01T00:00:00Z');
const video = (id: string, seconds: number, extra: Partial<MediaItem> = {}): MediaItem => ({id, url: `https://m.test/${id}.mp4`, path: `p/${id}.mp4`, type: 'video', mime_type: 'video/mp4', original_filename: `${id}.mp4`, size: 1000, meta: {width: 1080, height: 1920, duration: seconds}, ...extra});

function issuesOf(platform: 'FACEBOOK' | 'THREADS' | 'TIKTOK' | 'YOUTUBE' | 'PINTEREST' | 'TELEGRAM', options: {contentType?: string; meta?: Record<string, unknown>; content?: string; media?: MediaItem[]}) {
  const channel = account('c1', platform, {content_types: [defaultContentType(platform)]});
  const state: CompositionState = {
    ...initialState(),
    content: options.content ?? 'Hello',
    media: options.media ?? [],
    scheduledAt: FUTURE,
    selectedAccountIds: [channel.id],
    overrides: {[channel.id]: {content_type: options.contentType ?? channel.content_types[0], meta: options.meta ?? {}}},
  };
  const result = composerValidation(state, [channel], 'custom', FUTURE, NOW);
  return {result, inCard: (result.byAccount[channel.id] ?? []).map(issue => issue.message)};
}

// Ported from TryPost: tests/Browser/ChannelMediaIssueTest.php ("every network says why its media is refused inside its card", "a thread reply says
// why its media is refused", "a post type that takes no media says so"), ComposerChannelSettingsTest (the required settings per network).
describe('what a card says is wrong with its channel, per network', () => {
  it('says why a thread reply refuses its media, under the reply', () => {
    const {result, inCard} = issuesOf('THREADS', {meta: {thread_replies: [{text: 'x', media: Array.from({length: 11}, (_, index) => ({url: `https://m.test/${index}.jpg`}))}]}});
    expect(result.byAccount['c1']!.map(issue => issue.field)).toContain('meta.thread_replies.0.media');
    expect(inCard).toContain('This post type accepts up to 10 media files (you have 11).');
  });

  it('says the media of each network in its own card, not in another one', () => {
    const media = Array.from({length: 11}, (_, index) => image(`i${index}`, {meta: {width: 1080, height: 1080}}));
    for (const platform of ['FACEBOOK', 'THREADS', 'TELEGRAM'] as const) {
      expect(issuesOf(platform, {media}).inCard, platform).toContain('This post type accepts up to 10 media files (you have 11).');
    }
    expect(issuesOf('TIKTOK', {contentType: 'tiktok_photo', media: Array.from({length: 36}, (_, index) => image(`i${index}`))}).inCard).toContain('This post type accepts up to 35 media files (you have 36).');
  });

  it('asks a video network for its video, and refuses a type that takes no media with media', () => {
    expect(issuesOf('YOUTUBE', {contentType: 'youtube_video', media: []}).inCard).toContain('Please include an image or video.');
    expect(issuesOf('TIKTOK', {media: []}).inCard).toContain('Please include an image or video.');
    expect(issuesOf('THREADS', {contentType: 'threads_ghost_post', media: [image('a')]}).inCard.length).toBeGreaterThan(0);
  });

  it('lets a YouTube video of any length through that a Short would refuse', () => {
    const long = video('long', 30 * 60);
    expect(issuesOf('YOUTUBE', {contentType: 'youtube_video', media: [long], content: 'A video'}).inCard.filter(text => /allows up to/.test(text))).toEqual([]);
    expect(issuesOf('YOUTUBE', {contentType: 'youtube_short', media: [long], content: 'A video'}).inCard.some(text => /allows up to/.test(text))).toBe(true);
  });

  it('shows the required settings of each network in its card', () => {
    expect(issuesOf('TIKTOK', {media: [video('v', 30)]}).inCard).toContain('TikTok privacy level is required when publishing.');
    expect(issuesOf('PINTEREST', {media: [image('a')]}).inCard).toContain('Select a Pinterest board to publish this post.');
    expect(issuesOf('YOUTUBE', {media: [video('v', 30)], content: ''}).inCard).toContain('Add a title for the video, or write the post text.');
    expect(issuesOf('THREADS', {contentType: 'threads_poll', content: '', meta: {poll: {options: ['a']}}}).inCard).toEqual(expect.arrayContaining(['Write your poll question in the post text.', 'Add at least 2 choices to your poll.']));
  });

  it('names the problem with a setting the way TryPost does', () => {
    expect(issuesOf('THREADS', {meta: {topic_tag: 'a.b'}}).inCard).toContain('The topic must have 1 to 50 characters, without . or &.');
    expect(issuesOf('YOUTUBE', {media: [video('v', 30)], meta: {title: 'a<b'}}).inCard).toContain('The YouTube title cannot contain < or >.');
    expect(issuesOf('PINTEREST', {media: [image('a')], meta: {board_id: '1', link: 'ftp://x'}}).inCard).toContain('Enter a valid destination link (http or https).');
  });

  it('says a network that is not on yet cannot be scheduled, once', () => {
    const {inCard} = issuesOf('TELEGRAM', {});
    expect(inCard.filter(text => text === 'Publishing to this network is not available yet.')).toHaveLength(1);
  });
});
