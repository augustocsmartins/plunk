// @vitest-environment jsdom
import type {PostCardDto} from '@plunk/types';
import {afterEach, describe, expect, it} from 'vitest';

import {post} from '../../calendar/__tests__/fixtures';
import {filterParams, readListQuery, tabHref, viewHref} from '../listQuery';
import {contentTypeBadge, dayHeading, formatCompactCount, isDeletedOnNetwork, postAttemptAt, postDisplayStatus, postPermalink, postThreadOf, relativeTime} from '../postCard';
import {buildQueueView, computeQueueMoves, dayKeyIn, dropOrder, lastLoadedPostAt, neededQueueDays, resolveQueueMove, withChannelOrder, withPostInSlot} from '../queue';
import {PUBLISH_ZONE_KEY, readStoredZone, resolveDisplayZone, writeStoredZone} from '../timezone';

const card = (id: string, at: string, extra: Partial<PostCardDto> = {}): PostCardDto => post(id, {scheduleMode: 'queue', scheduledAt: at, calendarAt: at, ...extra});
const NOW = Date.parse('2030-01-07T12:00:00Z');

describe('post cards', () => {
  it('a post deleted on the network reads deleted before published, and a publishing one never does', () => {
    expect(postDisplayStatus({status: 'published', publishStatus: 'deleted'})).toBe('deleted_on_network');
    expect(postDisplayStatus({status: 'publishing', publishStatus: 'deleted'})).toBe('publishing');
    expect(postDisplayStatus({status: 'publishing', publishStatus: 'pending_review'})).toBe('pending_review');
    expect(isDeletedOnNetwork({status: 'publishing', publishStatus: 'deleted'})).toBe(false);
    expect(postPermalink({status: 'published', publishStatus: 'deleted', platformUrl: 'https://x'})).toBeNull();
    expect(postPermalink({status: 'published', publishStatus: 'published', platformUrl: 'https://x'})).toBe('https://x');
  });

  it('the sort instant is when it went out, else when it is due, else when it was created', () => {
    expect(postAttemptAt({publishedAt: 'a', scheduledAt: 'b', createdAt: 'c'})).toBe('a');
    expect(postAttemptAt({publishedAt: null, scheduledAt: 'b', createdAt: 'c'})).toBe('b');
    expect(postAttemptAt({publishedAt: null, scheduledAt: null, createdAt: 'c'})).toBe('c');
  });

  it('only Instagram Reels and Stories get a content type badge', () => {
    expect(contentTypeBadge('INSTAGRAM', 'instagram_reel')).toBe('Reel');
    expect(contentTypeBadge('INSTAGRAM', 'instagram_story')).toBe('Story');
    expect(contentTypeBadge('INSTAGRAM', 'instagram_feed')).toBeNull();
    expect(contentTypeBadge(null, 'instagram_reel')).toBeNull();
  });

  it('a count of a thousand or more is short and the same in every language', () => {
    expect([999, 1000, 1500, 12_345, 2_000_000].map(value => formatCompactCount(value))).toEqual(['999', '1K', '1.5K', '12.3K', '2M']);
  });

  it('the thread of a post is the replies that have text or media', () => {
    expect(postThreadOf({meta: {thread_replies: [{text: 'a'}, {text: '  '}, {content: 'b', media: [{id: 'm'}]}, null]}} as never).map(reply => reply.text)).toEqual(['a', 'b']);
    expect(postThreadOf({meta: {}} as never)).toEqual([]);
  });

  it('days read Today, Tomorrow, Yesterday, else the date, in the zone given', () => {
    const now = new Date('2030-01-07T23:30:00Z');
    expect(dayHeading('2030-01-07', 'UTC', 'en', now)).toEqual({kind: 'today'});
    expect(dayHeading('2030-01-08', 'UTC', 'en', now)).toEqual({kind: 'tomorrow'});
    expect(dayHeading('2030-01-06', 'UTC', 'en', now)).toEqual({kind: 'yesterday'});
    expect(dayHeading('2030-01-08', 'Pacific/Auckland', 'en', now)).toEqual({kind: 'today'});
    expect(dayHeading('2030-02-15', 'UTC', 'en', now)).toEqual({kind: 'date', text: 'Friday, February 15'});
  });

  it('relative time reads in the reader language', () => {
    expect(relativeTime('2030-01-07T10:00:00Z', 'en', new Date('2030-01-07T12:00:00Z'))).toBe('2 hours ago');
    expect(relativeTime('2030-01-05T12:00:00Z', 'pt-BR', new Date('2030-01-07T12:00:00Z'))).toBe('anteontem');
  });
});

describe('the queue model', () => {
  const dayKey = dayKeyIn('UTC');
  const a = card('a', '2030-01-09T09:00:00Z');
  const b = card('b', '2030-01-09T12:00:00Z');
  const c = card('c', '2030-01-10T09:00:00Z');
  const item = (p: PostCardDto) => ({type: 'post' as const, at: p.scheduledAt!, channelId: 'c1', postId: p.id});
  const free = (at: string) => ({type: 'slot' as const, at, channelId: 'c1', postId: null});

  it('shows the timeline as it is while nothing is scheduled, and the posts with the free times up to the last one loaded', () => {
    const queue = {days: [{date: '2030-01-09', items: [free('2030-01-09T10:00:00Z')]}], pending: [], publishing: [], queueDays: 14, maxQueueDays: 90};
    expect(buildQueueView({posts: [], queue, hasMorePosts: false, channelScope: true, dayKey}).days).toEqual(queue.days);
    const view = buildQueueView({posts: [a, c], queue: {...queue, days: [{date: '2030-01-09', items: [item(a), free('2030-01-09T10:00:00Z'), free('2030-01-11T10:00:00Z'), item(c)]}]}, hasMorePosts: true, channelScope: true, dayKey});
    expect(view.days.flatMap(day => day.items.map(entry => entry.type + ':' + (entry.postId ?? entry.at)))).toEqual(['post:a', 'slot:2030-01-09T10:00:00Z', 'post:c']);
    expect(Object.keys(view.posts)).toEqual(['a', 'c']);
  });

  it('on all channels the scheduled posts replace the free times', () => {
    const queue = {days: [{date: '2030-01-09', items: [free('2030-01-09T10:00:00Z')]}], pending: [], publishing: [], queueDays: 14, maxQueueDays: 90};
    const view = buildQueueView({posts: [a], queue, hasMorePosts: false, channelScope: false, dayKey});
    expect(view.days.flatMap(day => day.items.map(entry => entry.type))).toEqual(['post']);
  });

  it('how far the timeline must reach follows the last loaded post of a channel', () => {
    expect(lastLoadedPostAt([a, c], true, 'queue')).toBe(Date.parse('2030-01-10T09:00:00Z'));
    expect(lastLoadedPostAt([a], false, 'queue')).toBeNull();
    expect(lastLoadedPostAt([a], true, 'drafts')).toBeNull();
    expect(neededQueueDays({lastAt: NOW + 20 * 86_400_000, queueDays: 14, maxQueueDays: 90, now: NOW})).toBe(21);
    expect(neededQueueDays({lastAt: NOW + 5 * 86_400_000, queueDays: 14, maxQueueDays: 90, now: NOW})).toBeNull();
    expect(neededQueueDays({lastAt: NOW + 200 * 86_400_000, queueDays: 14, maxQueueDays: 90, now: NOW})).toBe(90);
  });

  it('reordering puts the posts in the times the channel held, in the order given', () => {
    const view = {days: [{date: '2030-01-09', items: [item(a), item(b)]}], posts: {a, b}};
    const next = withChannelOrder(view, 'c1', ['b', 'a']);
    expect(next.days[0]!.items.map(entry => entry.postId)).toEqual(['b', 'a']);
    expect(next.posts.b!.scheduledAt).toBe('2030-01-09T09:00:00Z');
    expect(next.posts.a!.scheduledAt).toBe('2030-01-09T12:00:00Z');
  });

  it('a post moved into a free time frees the queue time it held', () => {
    const view = {days: [{date: '2030-01-09', items: [item(a), free('2030-01-09T11:00:00Z')]}], posts: {a}};
    const next = withPostInSlot(view, 'a', {channelId: 'c1', at: '2030-01-09T11:00:00Z'}, dayKey);
    expect(next.days[0]!.items.map(entry => `${entry.type}:${entry.at}`)).toEqual(['slot:2030-01-09T09:00:00Z', 'post:2030-01-09T11:00:00Z']);
    expect(next.posts.a!.scheduleMode).toBe('queue');
  });

  it('a post less than a minute from going out does not move, and a custom post moves only to free times of a channel page', () => {
    const soon = card('s', '2030-01-07T12:00:30Z');
    const custom = card('u', '2030-01-09T10:00:00Z', {scheduleMode: 'custom'});
    const days = [{date: '2030-01-09', items: [item(a), item(custom), free('2030-01-09T11:00:00Z'), item(b)]}, {date: '2030-01-07', items: [item(soon)]}];
    const moves = computeQueueMoves({days, posts: {a, b, s: soon, u: custom}, reorderable: true, slotDrop: true, now: NOW});
    expect(moves.positions.s).toBeUndefined();
    expect(moves.draggables.u).toEqual({postId: 'u', channelId: 'c1', queued: false});
    expect(moves.positions.u).toEqual({canMoveToTop: true, canMoveUp: false, canMoveDown: true});
    const none = computeQueueMoves({days, posts: {a, b, u: custom}, reorderable: true, slotDrop: false, now: NOW});
    expect(none.positions.u).toBeUndefined();
    expect(resolveQueueMove(moves, a, 'down')).toEqual({kind: 'slot', postId: 'a', slot: {channelId: 'c1', at: '2030-01-09T11:00:00Z'}});
    expect(resolveQueueMove(moves, b, 'up')).toEqual({kind: 'slot', postId: 'b', slot: {channelId: 'c1', at: '2030-01-09T11:00:00Z'}});
    expect(resolveQueueMove(moves, a, 'top')).toEqual({kind: 'top'});
  });

  it('dropping a post above or below another moves it there, and a drop that changes nothing is none', () => {
    expect(dropOrder(['a', 'b', 'c'], 'c', 'a', 'top')).toEqual(['c', 'a', 'b']);
    expect(dropOrder(['a', 'b', 'c'], 'a', 'c', 'bottom')).toEqual(['b', 'c', 'a']);
    expect(dropOrder(['a', 'b', 'c'], 'b', 'a', 'bottom')).toBeNull();
    expect(dropOrder(['a', 'b'], 'a', 'a', 'top')).toBeNull();
    expect(dropOrder(['a', 'b'], 'x', 'a', 'top')).toBeNull();
  });
});

describe('the address of the list and the board', () => {
  it('reads the filters in both spellings of a list parameter, the channel and the grouping', () => {
    const query = readListQuery({'labels[]': ['l1'], 'channels[0]': 'c2', untagged: '1', tz: 'UTC', group: 'tag', post: 'p1'});
    expect(query).toMatchObject({labels: ['l1'], channels: ['c2'], untagged: true, tz: 'UTC', group: 'tag', post: 'p1', channel: null});
    expect(readListQuery({channel: 'c1', 'channels[]': ['c2']}).channels).toEqual([]);
    expect(readListQuery({group: 'bogus'}).group).toBeNull();
  });

  it('the view links carry every filter; the grouping only the board; Status stays out of the address', () => {
    const query = readListQuery({'labels[]': ['l1'], 'channels[]': ['c1'], tz: 'UTC', group: 'tag'});
    expect(viewHref('board', query)).toBe('/publish/board?labels%5B%5D=l1&channels%5B%5D=c1&tz=UTC&group=tag');
    expect(viewHref('list', query)).toBe('/publish/queue?labels%5B%5D=l1&channels%5B%5D=c1&tz=UTC');
    expect(viewHref('calendar', query, {phone: true})).toContain('view=days');
    expect(filterParams({...query, group: 'status'}, {withGroup: true}).has('group')).toBe(false);
    expect(tabHref('drafts', {channel: 'c1', post: 'p1', edit: 'p2', tab: 'sent'})).toBe('/publish/drafts?channel=c1');
  });
});

describe('the display time zone', () => {
  afterEach(() => window.localStorage.clear());

  it('the zone picked is kept in the browser and shown again on the next load; the address wins; an unknown zone is ignored', () => {
    expect(readStoredZone()).toBeNull();
    writeStoredZone('America/Sao_Paulo');
    expect(window.localStorage.getItem(PUBLISH_ZONE_KEY)).toBe('America/Sao_Paulo');
    expect(resolveDisplayZone(null)).toBe('America/Sao_Paulo');
    expect(resolveDisplayZone('Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(resolveDisplayZone('Not/AZone')).toBe('America/Sao_Paulo');
    window.localStorage.setItem(PUBLISH_ZONE_KEY, 'Nope');
    expect(readStoredZone()).toBeNull();
  });
});
