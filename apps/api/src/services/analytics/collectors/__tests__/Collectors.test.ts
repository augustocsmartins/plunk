/**
 * The per-network collectors against a scripted provider (TryPost `FollowerCollectorsTest`, `CollectorScopeGuardTest`,
 * `MetaPublicationCollectorsTest`, `MediaPublicationCollectorsTest`, `PublicationMetricsCollectorsTest`; no real key is used).
 */
import {beforeAll, describe, expect, it} from 'vitest';

import {AnalyticsCollectionError, httpFailure, metaFailure} from '../../AnalyticsErrors.js';
import {GraphResponse} from '../../../publishing/GraphResponse.js';
import {collectorFor, isIncludedInAnalytics} from '../../CollectorRegistry.js';
import {registerCollectors} from '../register.js';
import type {FollowerCollector, MeasuredPublication, MetricsCollector, PublicationCollector} from '../types.js';
import {account, provider} from './helpers.js';

const GRAPH = 'https://graph.instagram.com/v25.0';
const FB = 'https://graph.facebook.com/v25.0';
const THREADS = 'https://graph.threads.net/v1.0';
const TIKTOK = 'https://open.tiktokapis.com/v2';
const YOUTUBE = 'https://www.googleapis.com/youtube/v3';
const PINTEREST = 'https://api.pinterest.com/v5';

beforeAll(() => registerCollectors());

const followers = (a: ReturnType<typeof account>) => collectorFor<FollowerCollector>('followers', a)!;
const publications = (a: ReturnType<typeof account>) => collectorFor<PublicationCollector>('publications', a)!;
const metrics = (a: ReturnType<typeof account>) => collectorFor<MetricsCollector>('metrics', a)!;
const publication = (over: Partial<MeasuredPublication> = {}): MeasuredPublication => ({id: 'p1', remoteId: '1790', contentType: 'image', providerPublishedAt: new Date('2026-11-30T10:00:00Z'), ...over});
const rejection = async (promise: Promise<unknown>): Promise<AnalyticsCollectionError> => {
  try {
    await promise;
  } catch (error) {
    return error as AnalyticsCollectionError;
  }
  throw new Error('expected a failure');
};
const insight = (values: Record<string, number>) => ({data: Object.entries(values).map(([name, value]) => ({name, values: [{value}]}))});

describe('follower collectors', () => {
  it('reads each network from its canonical path', async () => {
    const meta = provider([{match: '/1784?fields=followers_count', answer: {body: {followers_count: 120}}}]);
    expect(await followers(account('INSTAGRAM')).collect(meta.context(GRAPH))).toEqual({followers: 120, precision: 'exact'});
    const fb = provider([{match: '/1784?fields=followers_count', answer: {body: {followers_count: 9}}}]);
    expect((await followers(account('FACEBOOK')).collect(fb.context(FB))).followers).toBe(9);
    const threads = provider([{match: '/1784/threads_insights?metric=followers_count', answer: {body: {data: [{name: 'followers_count', total_value: {value: 33}}]}}}]);
    expect((await followers(account('THREADS')).collect(threads.context(THREADS))).followers).toBe(33);
    const tiktok = provider([{match: '/user/info/?fields=follower_count', answer: {body: {data: {user: {follower_count: 77}}}}}]);
    expect((await followers(account('TIKTOK')).collect(tiktok.context(TIKTOK))).followers).toBe(77);
    const yt = provider([{match: '/channels?part=statistics&id=1784', answer: {body: {items: [{statistics: {subscriberCount: '1500'}}]}}}]);
    expect(await followers(account('YOUTUBE')).collect(yt.context(YOUTUBE))).toEqual({followers: 1500, precision: 'approximate'});
    const pin = provider([{match: '/user_account', answer: {body: {follower_count: 5}}}]);
    expect((await followers(account('PINTEREST')).collect(pin.context(PINTEREST))).followers).toBe(5);
  });

  it('classifies Meta failures from the Graph code even on HTTP 400', async () => {
    const meta = provider([{match: '/1784', answer: {status: 400, body: {error: {code: 190, message: 'expired'}}}}]);
    const error = await rejection(followers(account('INSTAGRAM')).collect(meta.context(GRAPH)));
    expect(error.category).toBe('authentication');
    const limited = provider([{match: '/1784', answer: {status: 400, body: {error: {code: 80002}}}}]);
    expect((await rejection(followers(account('INSTAGRAM')).collect(limited.context(GRAPH)))).category).toBe('rate_limited');
  });

  it('treats YouTube quota failures as rate limited, not as permission failures', async () => {
    const yt = provider([{match: '/channels', answer: {status: 403, body: {error: {errors: [{reason: 'quotaExceeded'}]}}}}]);
    expect((await rejection(followers(account('YOUTUBE')).collect(yt.context(YOUTUBE)))).category).toBe('rate_limited');
  });

  it('never turns a missing field into a measured zero', async () => {
    const meta = provider([{match: '/1784', answer: {body: {}}}]);
    expect((await rejection(followers(account('INSTAGRAM')).collect(meta.context(GRAPH)))).category).toBe('malformed');
  });

  it('persists a hidden YouTube subscriber total as unavailable (null)', async () => {
    const yt = provider([{match: '/channels', answer: {body: {items: [{statistics: {hiddenSubscriberCount: true, subscriberCount: '0'}}]}}}]);
    expect((await followers(account('YOUTUBE')).collect(yt.context(YOUTUBE))).followers).toBeNull();
  });

  it('has no collector for Telegram and makes no request', () => {
    expect(isIncludedInAnalytics('telegram')).toBe(false);
    expect(collectorFor('followers', account('TELEGRAM'))).toBeNull();
    expect(collectorFor('publications', account('TELEGRAM'))).toBeNull();
    expect(collectorFor('metrics', account('TELEGRAM'))).toBeNull();
  });
});

describe('permission guard', () => {
  it('refuses a read the grant does not cover before any request', async () => {
    const meta = provider([]);
    const lacking = account('INSTAGRAM', {scopes: ['instagram_business_content_publish']});
    expect((await rejection(followers(lacking).collect(meta.context(GRAPH)))).category).toBe('permission');
    expect((await rejection(publications(lacking).page(meta.context(GRAPH), {cursor: null, cutoff: null, firstPage: true}))).category).toBe('permission');
    expect((await rejection(metrics(lacking).collect(meta.context(GRAPH), publication(), '2026-12-02'))).category).toBe('permission');
    expect(meta.calls).toHaveLength(0);
  });

  it('collects when the stored grant is unknown (empty scopes)', async () => {
    const meta = provider([{match: '/1784', answer: {body: {followers_count: 1}}}]);
    expect((await followers(account('INSTAGRAM', {scopes: []})).collect(meta.context(GRAPH))).followers).toBe(1);
  });

  it('refuses a metrics read on the post history scopes alone', async () => {
    const meta = provider([]);
    const only = account('INSTAGRAM', {scopes: ['instagram_business_basic']});
    expect((await rejection(metrics(only).collect(meta.context(GRAPH), publication(), '2026-12-02'))).category).toBe('permission');
  });

  it('YouTube keeps the Data API counts and skips the Analytics report without its scope', async () => {
    const yt = provider([{match: '/videos?part=statistics', answer: {body: {items: [{id: 'v1', statistics: {viewCount: '10', likeCount: '2', commentCount: '1'}}]}}}]);
    const readOnly = account('YOUTUBE', {scopes: ['https://www.googleapis.com/auth/youtube.readonly']});
    const reading = await metrics(readOnly).collect(yt.context(YOUTUBE), publication({remoteId: 'v1'}), '2026-12-02');
    expect(reading.metrics.views!.value).toBe(10);
    expect(yt.paths().some(path => path.includes('/reports'))).toBe(false);
  });

  it('Facebook keeps the post counts and skips page insights without read_insights', async () => {
    const fb = provider([
      {match: 'fields=reactions.limit(0)', answer: {body: {reactions: {summary: {total_count: 4}}, shares: {count: 2}}}},
      {match: 'fields=comments.limit(0)', answer: {body: {comments: {summary: {total_count: 1}}}}},
    ]);
    const noInsights = account('FACEBOOK', {scopes: ['pages_show_list', 'pages_read_engagement']});
    const reading = await metrics(noInsights).collect(fb.context(FB), publication({remoteId: '99_1'}), '2026-12-02');
    expect(reading.metrics.reactions!.value).toBe(4);
    expect(reading.metrics.shares!.value).toBe(2);
    expect(fb.paths().some(path => path.includes('/insights'))).toBe(false);
  });
});

describe('Instagram', () => {
  const login = account('INSTAGRAM');

  it('reads one media page and skips rows older than the cutoff, ending the walk there', async () => {
    const meta = provider([
      {match: '/1784/stories', answer: {body: {data: []}}},
      {match: '/1784/media', answer: {body: {data: [{id: 'm1', media_type: 'IMAGE', timestamp: '2026-12-01T10:00:00+0000', permalink: 'https://ig/p/1'}, {id: 'm0', media_type: 'IMAGE', timestamp: '2026-01-01T10:00:00+0000'}], paging: {cursors: {after: 'C2'}, next: 'x'}}}},
    ]);
    const page = await publications(login).page(meta.context(GRAPH), {cursor: null, cutoff: new Date('2026-06-01'), firstPage: true});
    expect(page.publications.map(p => p.remoteId)).toEqual(['m1']);
    expect(page.reachedCutoff).toBe(true);
    expect(page.nextCursor).toBeNull();
    expect(meta.calls[1]!.url.searchParams.get('fields')).toBe('id,caption,media_type,media_url,permalink,thumbnail_url,timestamp');
  });

  it('maps media types by login and captures stories only on the first page', async () => {
    const stories = provider([
      {match: '/1784/stories', answer: {body: {data: [{id: 's1', timestamp: '2026-12-02T09:00:00+0000'}]}}},
      {match: '/1784/media', answer: {body: {data: [{id: 'v', media_type: 'VIDEO', timestamp: '2026-12-01T10:00:00+0000'}, {id: 'c', media_type: 'CAROUSEL_ALBUM', timestamp: '2026-12-01T09:00:00+0000'}]}}},
    ]);
    const first = await publications(login).page(stories.context(GRAPH), {cursor: null, cutoff: null, firstPage: true});
    expect(first.publications.map(p => [p.remoteId, p.contentType])).toEqual([['s1', 'story'], ['v', 'reel'], ['c', 'carousel']]);
    expect(first.publications[0]!.expiresAt?.toISOString()).toBe('2026-12-03T09:00:00.000Z');
    const unified = provider([{match: '/1784/media', answer: {body: {data: [{id: 'v', media_type: 'VIDEO', timestamp: '2026-12-01T10:00:00+0000'}]}}}]);
    const later = await publications(account('INSTAGRAM', {metaLogin: 'UNIFIED', scopes: []})).page(unified.context(FB), {cursor: 'X', cutoff: null, firstPage: false});
    expect(later.publications[0]!.contentType).toBe('video');
    expect(unified.calls[0]!.url.searchParams.get('fields')).toContain('media_product_type');
    expect(unified.paths().some(path => path.includes('/stories'))).toBe(false);
  });

  it('swallows a refused stories read and skips a row with an unparseable timestamp as undated', async () => {
    const meta = provider([
      {match: '/1784/stories', answer: {status: 403, body: {error: {code: 10}}}},
      {match: '/1784/media', answer: {body: {data: [{id: 'bad', media_type: 'IMAGE', timestamp: 'nope'}]}}},
    ]);
    const page = await publications(login).page(meta.context(GRAPH), {cursor: null, cutoff: null, firstPage: true});
    expect(page.publications).toHaveLength(0);
    expect(page.undated).toBe(1);
  });

  it('resets an invalid saved cursor without treating it as a revoked token', async () => {
    const meta = provider([{match: '/1784/media', answer: {status: 400, body: {error: {code: 100, message: 'bad cursor'}}}}]);
    expect((await rejection(publications(login).page(meta.context(GRAPH), {cursor: 'old', cutoff: null, firstPage: false}))).category).toBe('invalid_cursor');
  });

  it('reads a feed post: required insights, optional insights, derived engagement from total_interactions', async () => {
    const meta = provider([
      {match: 'metric=reach,views,likes', answer: {body: insight({reach: 100, views: 150, likes: 10, comments: 2, shares: 1, saved: 3})}},
      {match: 'total_interactions', answer: {body: insight({total_interactions: 20, reposts: 1, follows: 2})}},
    ]);
    const reading = await metrics(login).collect(meta.context(GRAPH), publication(), '2026-12-02');
    expect(Object.fromEntries(Object.entries(reading.metrics).map(([key, value]) => [key, value.value]))).toMatchObject({reach: 100, views: 150, reactions: 10, comments: 2, shares: 1, saves: 3, reposts: 1, follows: 2, total_interactions: 20, engagements: 20});
    expect(reading.metrics.reactions!.providerMetric).toBe('likes');
    expect(reading.metrics.reactions!.timeBasis).toBe('lifetime');
  });

  it('keeps the required read when the optional insights are refused, one metric at a time', async () => {
    const meta = provider([
      {match: 'metric=reach,views,likes', answer: {body: insight({reach: 10, views: 10, likes: 1, comments: 1, shares: 1, saved: 1})}},
      {match: 'metric=total_interactions,reposts', answer: {status: 400, body: {error: {code: 100}}}},
      {match: 'metric=total_interactions', answer: {body: insight({total_interactions: 7})}, once: true},
      {match: 'metric=reposts', answer: {status: 400, body: {error: {code: 100}}}},
      {match: 'metric=follows', answer: {status: 400, body: {error: {code: 100}}}},
      {match: 'metric=profile_visits', answer: {status: 400, body: {error: {code: 100}}}},
      {match: 'metric=profile_activity', answer: {status: 400, body: {error: {code: 100}}}},
    ]);
    const reading = await metrics(login).collect(meta.context(GRAPH), publication(), '2026-12-02');
    expect(reading.metrics.total_interactions!.value).toBe(7);
    expect(reading.metrics.reposts).toBeUndefined();
  });

  it('derives engagement without reposts when total_interactions is not reported', async () => {
    const meta = provider([
      {match: 'metric=reach,views,likes', answer: {body: insight({reach: 100, views: 1, likes: 10, comments: 2, shares: 1, saved: 3})}},
      {match: /metric=total_interactions/, answer: {status: 403, body: {error: {code: 10}}}},
      {match: /metric=(reposts|follows|profile_visits|profile_activity|total_interactions)/, answer: {status: 403, body: {error: {code: 10}}}},
    ]);
    const reading = await metrics(login).collect(meta.context(GRAPH), publication(), '2026-12-02');
    expect(reading.metrics.engagements).toMatchObject({value: 16, providerMetric: 'derived_interactions'});
  });

  it('reads a story with navigation breakdown and maps replies to comments', async () => {
    const meta = provider([
      {match: 'metric=reach,views,replies', answer: {body: insight({reach: 50, views: 60, replies: 4})}},
      {match: 'metric=navigation', answer: {body: {data: [{name: 'navigation', total_value: {value: 30, breakdowns: [{results: [{dimension_values: ['TAP_FORWARD'], value: 20}, {dimension_values: ['TAP_EXIT'], value: 10}]}]}}]}}},
      {match: 'metric=shares', answer: {body: insight({shares: 2, total_interactions: 9})}},
    ]);
    const reading = await metrics(login).collect(meta.context(GRAPH), publication({contentType: 'story'}), '2026-12-02');
    expect(reading.metrics.comments!.value).toBe(4);
    expect(reading.metrics.story_taps_forward!.value).toBe(20);
    expect(reading.metrics.story_exits!.value).toBe(10);
    expect(reading.metrics.story_navigation!.value).toBe(30);
  });

  it('reads reel watch times in milliseconds without a multiplier', async () => {
    const meta = provider([
      {match: 'metric=reach,views,likes', answer: {body: insight({reach: 5, views: 5, likes: 1, comments: 1, shares: 1, saved: 1})}},
      {match: 'ig_reels_video_view_total_time', answer: {body: insight({ig_reels_video_view_total_time: 90000, ig_reels_avg_watch_time: 4500, total_interactions: 4})}},
    ]);
    const reading = await metrics(login).collect(meta.context(GRAPH), publication({contentType: 'reel'}), '2026-12-02');
    expect(reading.metrics.watch_time_milliseconds).toMatchObject({value: 90000, unit: 'milliseconds'});
    expect(reading.metrics.average_watch_time_milliseconds!.value).toBe(4500);
  });

  it('confirms an exclusion only when the object is gone and the account still lists media', async () => {
    const gone = provider([
      {match: '/1790/insights', answer: {status: 400, body: {error: {code: 100, error_subcode: 33}}}},
      {match: '/1790?fields=id', answer: {status: 400, body: {error: {code: 100, error_subcode: 33}}}},
      {match: '/1784/media?fields=id', answer: {body: {data: []}}},
    ]);
    const error = await rejection(metrics(login).collect(gone.context(GRAPH), publication(), '2026-12-02'));
    expect(error.deletedOnNetwork).toBe(true);
    const token = provider([
      {match: '/1790/insights', answer: {status: 400, body: {error: {code: 100, error_subcode: 33}}}},
      {match: '/1790?fields=id', answer: {status: 400, body: {error: {code: 100, error_subcode: 33}}}},
      {match: '/1784/media?fields=id', answer: {status: 400, body: {error: {code: 190}}}},
    ]);
    expect((await rejection(metrics(login).collect(token.context(GRAPH), publication(), '2026-12-02'))).deletedOnNetwork).toBe(false);
  });

  it('never checks a story for exclusion', async () => {
    const meta = provider([{match: '/1790/insights', answer: {status: 400, body: {error: {code: 100, error_subcode: 33}}}}]);
    const error = await rejection(metrics(login).collect(meta.context(GRAPH), publication({contentType: 'story'}), '2026-12-02'));
    expect(error.deletedOnNetwork).toBe(false);
    expect(meta.calls).toHaveLength(1);
  });
});

describe('Facebook', () => {
  const page = account('FACEBOOK', {platformUserId: '99'});

  it('reads page-owned published posts and keeps a video when preview hydration fails', async () => {
    const fb = provider([
      {match: '/99/published_posts', answer: {body: {data: [
        {id: '99_1', message: 'hi', created_time: '2026-12-01T10:00:00+0000', permalink_url: 'https://fb/1', attachments: {data: [{media_type: 'video', type: 'video_inline', target: {id: 'v9'}}]}},
        {id: '99_2', created_time: '2026-11-30T10:00:00+0000', attachments: {data: [{media_type: 'photo', subattachments: {data: [{}, {}]}}]}},
        {id: '99_3', created_time: '2026-11-29T10:00:00+0000'},
      ]}}},
      {match: '/v9?fields=picture', answer: {status: 500}},
    ]);
    const result = await publications(page).page(fb.context(FB), {cursor: null, cutoff: null, firstPage: true});
    expect(result.publications.map(p => [p.remoteId, p.contentType])).toEqual([['99_1', 'video'], ['99_2', 'carousel'], ['99_3', 'text']]);
    expect(result.publications[0]!.providerMetadata).toEqual({video_id: 'v9'});
    expect(result.publications.some(p => p.contentType === ('story' as string))).toBe(false);
  });

  it('keeps photo identity only for a single photo attachment', async () => {
    const fb = provider([{match: '/99/published_posts', answer: {body: {data: [{id: '99_1', created_time: '2026-12-01T10:00:00+0000', attachments: {data: [{media_type: 'photo', target: {id: 'ph1'}}]}}]}}}]);
    const result = await publications(page).page(fb.context(FB), {cursor: null, cutoff: null, firstPage: true});
    expect(result.publications[0]!.providerMetadata).toEqual({photo_id: 'ph1'});
  });

  it('maps a post: insights tab plus the node counts, reach before impressions', async () => {
    const fb = provider([
      {match: '/99_1/insights', answer: {body: insight({post_media_view: 300, post_total_media_view_unique: 200, post_reactions_like_total: 5, post_clicks: 8})}},
      {match: 'fields=reactions.limit(0)', answer: {body: {reactions: {summary: {total_count: 12}}, shares: {count: 3}}}},
      {match: 'fields=comments.limit(0)', answer: {body: {comments: {summary: {total_count: 4}}}}},
    ]);
    const reading = await metrics(page).collect(fb.context(FB), publication({remoteId: '99_1'}), '2026-12-02');
    expect(Object.fromEntries(Object.entries(reading.metrics).map(([key, value]) => [key, value.value]))).toMatchObject({impressions: 300, reach: 200, reactions: 12, comments: 4, shares: 3, clicks: 8, engagements: 27});
  });

  it('reads a video id (no underscore) through video_insights and a story through the story metrics', async () => {
    const video = provider([{match: '/v9/video_insights', answer: {body: insight({fb_reels_total_plays: 90, post_video_likes_by_reaction_type: 7, post_video_social_actions: 11})}}]);
    const reading = await metrics(page).collect(video.context(FB), publication({remoteId: 'v9', contentType: 'reel'}), '2026-12-02');
    expect(reading.metrics.views!.value).toBe(90);
    expect(reading.metrics.reactions!.value).toBe(7);
    expect(reading.metrics.total_interactions!.value).toBe(11);
    const story = provider([{match: '/99_5/insights', answer: {body: insight({page_story_impressions_by_story_id: 40, page_story_impressions_by_story_id_unique: 30, story_interaction: 6, pages_fb_story_replies: 2, pages_fb_story_shares: 1, pages_fb_story_thread_lightweight_reactions: 3})}}]);
    const read = await metrics(page).collect(story.context(FB), publication({remoteId: '99_5', contentType: 'story'}), '2026-12-02');
    expect(read.metrics).toMatchObject({impressions: {value: 40}, reach: {value: 30}, comments: {value: 2}, shares: {value: 1}, reactions: {value: 3}, total_interactions: {value: 6}});
  });

  it('ends as permission when every read was refused for permission', async () => {
    const fb = provider([
      {match: '/99_1/insights', answer: {status: 403, body: {error: {code: 10}}}},
      {match: /\/99_1\?fields=/, answer: {status: 403, body: {error: {code: 10}}}},
    ]);
    expect((await rejection(metrics(page).collect(fb.context(FB), publication({remoteId: '99_1'}), '2026-12-02'))).category).toBe('permission');
  });

  it('confirms a deleted post through its insights and the page list', async () => {
    const fb = provider([
      {match: '/99_1/insights?metric=post_media_view', answer: {status: 400, body: {error: {code: 100, error_subcode: 33}}}},
      {match: '/99_1/insights', answer: {status: 400, body: {error: {code: 100, error_subcode: 33}}}, once: false},
      {match: /\/99_1\?fields=/, answer: {status: 400, body: {error: {code: 100, error_subcode: 33}}}},
      {match: '/99/published_posts?fields=id', answer: {body: {data: []}}},
    ]);
    const error = await rejection(metrics(page).collect(fb.context(FB), publication({remoteId: '99_1'}), '2026-12-02'));
    expect(error.deletedOnNetwork).toBe(true);
  });
});

describe('Threads', () => {
  const user = account('THREADS');

  it('reads one owned post page, detecting polls, and returns its cursor', async () => {
    const meta = provider([{match: '/1784/threads', answer: {body: {data: [
      {id: 't1', media_type: 'TEXT_POST', text: 'hello', timestamp: '2026-12-01T10:00:00+0000', permalink: 'https://threads/1'},
      {id: 't2', media_type: 'TEXT_POST', timestamp: '2026-12-01T09:00:00+0000', poll_attachment: {option_a: 'y', option_b: 'n'}},
      {id: 't3', media_type: 'VIDEO', timestamp: '2026-12-01T08:00:00+0000'},
    ], paging: {cursors: {after: 'N'}, next: 'x'}}}}]);
    const page = await publications(user).page(meta.context(THREADS), {cursor: null, cutoff: null, firstPage: true});
    expect(page.publications.map(p => p.contentType)).toEqual(['text', 'poll', 'video']);
    expect(page.nextCursor).toBe('N');
  });

  it('maps views, likes, replies, reposts and quotes; engagement has no reach, exposure is views', async () => {
    const meta = provider([{match: '/t1/insights?metric=views,likes,replies,reposts,quotes', answer: {body: insight({views: 100, likes: 5, replies: 2, reposts: 1, quotes: 1})}}]);
    const reading = await metrics(user).collect(meta.context(THREADS), publication({remoteId: 't1'}), '2026-12-02');
    expect(reading.metrics).toMatchObject({views: {value: 100}, reactions: {value: 5}, comments: {value: 2}, shares: {value: 1}, quotes: {value: 1}, engagements: {value: 9}});
  });

  it('reads an open poll and a closed one stops being read', async () => {
    const open = provider([
      {match: '/t2/insights', answer: {body: insight({views: 10, likes: 1, replies: 0, reposts: 0, quotes: 0})}},
      {match: '/t2?fields=poll_attachment', answer: {body: {poll_attachment: {option_a_votes_percentage: 0.6, expiration_timestamp: '2026-12-02T20:00:00+0000'}}}},
    ]);
    const reading = await metrics(user).collect(open.context(THREADS), publication({remoteId: 't2', contentType: 'poll'}), '2026-12-02');
    expect((reading.providerMetadata!.poll as {closed: boolean}).closed).toBe(false);
    const closed = provider([{match: '/t2/insights', answer: {body: insight({views: 10})}}]);
    await metrics(user).collect(closed.context(THREADS), publication({remoteId: 't2', contentType: 'poll', providerMetadata: {poll: {closed: true}}}), '2026-12-02');
    expect(closed.paths().some(path => path.includes('poll_attachment'))).toBe(false);
  });
});

describe('TikTok', () => {
  const user = account('TIKTOK');

  it('reads at most twenty videos, marks expiring covers and types every row as video', async () => {
    const tiktok = provider([{match: '/video/list/', answer: {body: {data: {videos: [{id: '7001', create_time: 1764669600, duration: 30, cover_image_url: 'https://cdn/c.jpg?x-expires=1764800000', share_url: 'https://tiktok/1', video_description: 'd'}], has_more: true, cursor: 1764600000000}}}}]);
    const page = await publications(user).page(tiktok.context(TIKTOK), {cursor: null, cutoff: null, firstPage: true});
    expect(JSON.parse(String(tiktok.calls[0]!.init.body))).toEqual({max_count: 20});
    expect(page.publications[0]).toMatchObject({remoteId: '7001', contentType: 'video'});
    expect((page.publications[0]!.previewMetadata as {thumbnail_expires_at: string}).thumbnail_expires_at).toBe('2025-12-03T22:13:20.000Z');
    expect(page.nextCursor).toBe('1764600000000');
  });

  it('classifies an invalid saved cursor from the HTTP 200 envelope and from HTTP 400', async () => {
    const envelope = provider([{match: '/video/list/', answer: {body: {error: {code: 'invalid_params', message: 'cursor is invalid'}}}}]);
    expect((await rejection(publications(user).page(envelope.context(TIKTOK), {cursor: '1', cutoff: null, firstPage: false}))).category).toBe('invalid_cursor');
    const http = provider([{match: '/video/list/', answer: {status: 400, body: {error: {code: 'invalid_params', message: 'Invalid cursor'}}}}]);
    expect((await rejection(publications(user).page(http.context(TIKTOK), {cursor: '1', cutoff: null, firstPage: false}))).category).toBe('invalid_cursor');
  });

  it('reports only four metrics; reach and watch time are never collected', async () => {
    const tiktok = provider([{match: '/video/query/', answer: {body: {data: {videos: [{id: '7001', view_count: 100, like_count: 10, comment_count: 2, share_count: 1}]}}}}]);
    const reading = await metrics(user).collect(tiktok.context(TIKTOK), publication({remoteId: '7001'}), '2026-12-02');
    expect(Object.keys(reading.metrics).sort()).toEqual(['comments', 'engagements', 'reactions', 'shares', 'views']);
    expect(reading.metrics.reach).toBeUndefined();
    expect(reading.metrics.engagements!.value).toBe(13);
  });

  it('maps the error envelope to categories', async () => {
    for (const [code, category] of [['rate_limit_exceeded', 'rate_limited'], ['access_token_invalid', 'authentication'], ['internal_error', 'transient'], ['scope_not_authorized', 'permission']] as const) {
      const tiktok = provider([{match: '/video/query/', answer: {body: {error: {code, message: 'x'}}}}]);
      expect((await rejection(metrics(user).collect(tiktok.context(TIKTOK), publication({remoteId: '7001'}), '2026-12-02'))).category).toBe(category);
    }
  });

  it('resolves a publish id to the public video id, or waits (delayed)', async () => {
    const ready = provider([
      {match: '/post/publish/status/fetch/', answer: {body: {data: {publicaly_available_post_id: ['7002']}}}},
      {match: '/video/query/', answer: {body: {data: {videos: [{id: '7002', view_count: 1, like_count: 0, comment_count: 0, share_count: 0}]}}}},
    ]);
    const reading = await metrics(user).collect(ready.context(TIKTOK), publication({remoteId: 'v_pub_file~v2.123'}), '2026-12-02');
    expect(reading.resolvedRemoteId).toBe('7002');
    const waiting = provider([{match: '/post/publish/status/fetch/', answer: {body: {data: {publicaly_available_post_id: []}}}}]);
    expect((await rejection(metrics(user).collect(waiting.context(TIKTOK), publication({remoteId: 'v_pub_file~v2.123'}), '2026-12-02'))).category).toBe('delayed');
  });

  it('reports a video missing from the answer as malformed', async () => {
    const tiktok = provider([{match: '/video/query/', answer: {body: {data: {videos: []}}}}]);
    expect((await rejection(metrics(user).collect(tiktok.context(TIKTOK), publication({remoteId: '7001'}), '2026-12-02'))).category).toBe('malformed');
  });
});

describe('YouTube', () => {
  const channel = account('YOUTUBE', {platformUserId: 'UC1'});

  it('pages the uploads playlist, hydrates the videos in one batch and resolves the playlist once', async () => {
    const yt = provider([
      {match: '/channels?part=contentDetails', answer: {body: {items: [{contentDetails: {relatedPlaylists: {uploads: 'UU1'}}}]}}, once: true},
      {match: '/playlistItems', answer: {body: {items: [{contentDetails: {videoId: 'a'}}, {contentDetails: {videoId: 'b'}}], nextPageToken: 'T2'}}},
      {match: '/videos?part=snippet', answer: {body: {items: [{id: 'a', snippet: {title: 'A', publishedAt: '2026-12-01T10:00:00Z'}}, {id: 'b', snippet: {title: 'B', publishedAt: '2026-11-30T10:00:00Z'}}]}}},
    ]);
    const context = yt.context(YOUTUBE);
    const first = await publications(channel).page(context, {cursor: null, cutoff: null, firstPage: true});
    expect(first.publications.map(p => [p.remoteId, p.contentType])).toEqual([['a', 'video'], ['b', 'video']]);
    expect(first.nextCursor).toBe('T2');
    expect(first.publications[0]!.providerMetadata).toMatchObject({short_classification: 'unknown'});
    await publications(channel).page(context, {cursor: 'T2', cutoff: null, firstPage: false});
    expect(yt.paths().filter(path => path.includes('part=contentDetails&id')).length).toBe(1);
  });

  it('classifies an invalid saved page token for recovery', async () => {
    const yt = provider([
      {match: '/channels?part=contentDetails', answer: {body: {items: [{contentDetails: {relatedPlaylists: {uploads: 'UU1'}}}]}}},
      {match: '/playlistItems', answer: {status: 400, body: {error: {errors: [{reason: 'invalidPageToken'}]}}}},
    ]);
    expect((await rejection(publications(channel).page(yt.context(YOUTUBE), {cursor: 'bad', cutoff: null, firstPage: false}))).category).toBe('invalid_cursor');
  });

  it('reads counts from the Data API and the extended report from the Analytics API', async () => {
    const yt = provider([
      {match: '/videos?part=statistics', answer: {body: {items: [{id: 'v1', statistics: {viewCount: '1000', likeCount: '50', commentCount: '5'}}, {id: 'v2', statistics: {viewCount: '9'}}]}}},
      {match: '/v2/reports', answer: {body: {columnHeaders: [{name: 'views'}, {name: 'engagedViews'}, {name: 'estimatedMinutesWatched'}, {name: 'averageViewDuration'}, {name: 'averageViewPercentage'}, {name: 'shares'}, {name: 'videosAddedToPlaylists'}, {name: 'subscribersGained'}, {name: 'subscribersLost'}], rows: [[1000, 800, 120, 45, 61.5, 7, 3, 4, 1]]}}},
    ]);
    const reading = await metrics(channel).collect(yt.context(YOUTUBE), publication({remoteId: 'v1', siblingRemoteIds: ['v2']}), '2026-12-02');
    expect(yt.calls[0]!.url.searchParams.get('id')).toBe('v1,v2');
    expect(reading.metrics).toMatchObject({views: {value: 1000}, reactions: {value: 50}, comments: {value: 5}, watch_time_milliseconds: {value: 7_200_000, unit: 'milliseconds'}, average_watch_time_milliseconds: {value: 45_000}, average_percentage_viewed: {value: 61.5, unit: 'percent'}, shares: {value: 7}, saves: {value: 3}, subscribers_gained: {value: 4}, subscribers_lost: {value: 1}, engaged_views: {value: 800}});
    expect(reading.metrics.engagements!.value).toBe(65);
  });

  it('keeps the Data API counts when the Analytics report is refused, and marks a video absent from the answer as gone', async () => {
    const yt = provider([
      {match: '/videos?part=statistics', answer: {body: {items: [{id: 'v1', statistics: {viewCount: '3'}}]}}},
      {match: '/v2/reports', answer: {status: 403, body: {error: {}}}},
    ]);
    expect((await metrics(channel).collect(yt.context(YOUTUBE), publication({remoteId: 'v1'}), '2026-12-02')).metrics.views!.value).toBe(3);
    const missing = provider([{match: '/videos?part=statistics', answer: {body: {items: []}}}]);
    expect((await rejection(metrics(channel).collect(missing.context(YOUTUBE), publication({remoteId: 'v1'}), '2026-12-02'))).deletedOnNetwork).toBe(true);
  });
});

describe('Pinterest', () => {
  const user = account('PINTEREST');

  it('keeps paging when an older pin precedes an eligible pin: it cannot stop at the cutoff', async () => {
    const pin = provider([{match: '/pins?page_size=250', answer: {body: {items: [
      {id: 'old', created_at: '2020-01-01T00:00:00', media: {media_type: 'image'}},
      {id: 'new', created_at: '2026-12-01T00:00:00', title: 'T', media: {media_type: 'video', images: {originals: {url: 'https://o'}, '600x': {url: 'https://s'}}}},
    ], bookmark: 'B2'}}}]);
    const collector = publications(user);
    expect(collector.canStopAtTarget).toBe(false);
    const page = await collector.page(pin.context(PINTEREST), {cursor: null, cutoff: new Date('2026-01-01'), firstPage: true});
    expect(page.publications.map(p => p.remoteId)).toEqual(['new']);
    expect(page.nextCursor).toBe('B2');
    expect(page.publications[0]).toMatchObject({contentType: 'video', permalink: 'https://www.pinterest.com/pin/new/'});
    expect(page.publications[0]!.previewMetadata).toEqual({thumbnail_url: 'https://s'});
    expect(pin.calls[0]!.url.searchParams.get('pin_filter')).toBe('exclude_repins');
  });

  it('records rolling 90-day semantics for impressions and lifetime for comments and reactions', async () => {
    const pin = provider([{match: '/pins/pin1/analytics', answer: {body: {all: {summary_metrics: {IMPRESSION: 1000, SAVE: 20, PIN_CLICK: 10, OUTBOUND_CLICK: 5, SAVE_RATE: 0.02, VIDEO_MRC_VIEW: 40, VIDEO_AVG_WATCH_TIME: 3000}, lifetime_metrics: {TOTAL_COMMENTS: 3, TOTAL_REACTIONS: 9}}}}}]);
    const reading = await metrics(user).collect(pin.context(PINTEREST), publication({remoteId: 'pin1', contentType: 'video'}), '2026-12-02');
    expect(reading.metrics.impressions).toMatchObject({value: 1000, timeBasis: 'rolling_90_days'});
    expect(reading.metrics.save_rate).toMatchObject({value: 2, unit: 'percent', timeBasis: 'rolling_90_days'});
    expect(reading.metrics.comments).toMatchObject({value: 3, timeBasis: 'lifetime'});
    expect(reading.metrics.engagements!.value).toBe(20 + 10 + 5 + 3 + 9);
    const query = pin.calls[0]!.url.searchParams;
    expect(query.get('start_date')).toBe('2026-09-04');
    expect(query.get('end_date')).toBe('2026-12-02');
    expect(query.get('metric_types')).toContain('VIDEO_V50_WATCH_TIME');
  });

  it('asks only the base metrics for an image pin', async () => {
    const pin = provider([{match: '/pins/pin1/analytics', answer: {body: {all: {summary_metrics: {IMPRESSION: 1}, lifetime_metrics: {}}}}}]);
    await metrics(user).collect(pin.context(PINTEREST), publication({remoteId: 'pin1', contentType: 'image'}), '2026-12-02');
    expect(pin.calls[0]!.url.searchParams.get('metric_types')).not.toContain('VIDEO');
  });

  it('treats a 404 as an exclusion only if the pin is gone and the pin list answers', async () => {
    const pin = provider([
      {match: '/pins/pin1/analytics', answer: {status: 404}},
      {match: /\/pins\/pin1$/, answer: {status: 404}},
      {match: '/pins?page_size=1', answer: {body: {items: []}}},
    ]);
    expect((await rejection(metrics(user).collect(pin.context(PINTEREST), publication({remoteId: 'pin1'}), '2026-12-02'))).deletedOnNetwork).toBe(true);
  });
});

describe('error categories', () => {
  const answer = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => new GraphResponse(status, JSON.stringify(body), new Headers(headers));

  it('classifies Meta failures from the Graph code first, then the HTTP status', () => {
    const category = (status: number, code?: number, subcode?: number) => metaFailure(answer(status, code === undefined ? {} : {error: {code, error_subcode: subcode}})).category;
    for (const code of [4, 17, 32, 80001, 80002]) expect(category(400, code)).toBe('rate_limited');
    expect(category(400, 190)).toBe('authentication');
    for (const code of [10, 200]) expect(category(400, code)).toBe('permission');
    for (const code of [1, 2]) expect(category(400, code)).toBe('transient');
    expect(category(429)).toBe('rate_limited');
    expect(category(401)).toBe('authentication');
    expect(category(403)).toBe('permission');
    expect(category(503)).toBe('transient');
    expect(category(400, 100)).toBe('malformed');
    expect(metaFailure(answer(400, {error: {code: 100, error_subcode: 33}})).missingObject).toBe(true);
  });

  it('classifies the other networks by status, and a 404 or 410 as gone', () => {
    expect(httpFailure(answer(429), 'X').category).toBe('rate_limited');
    expect(httpFailure(answer(401), 'X').category).toBe('authentication');
    expect(httpFailure(answer(403), 'X').category).toBe('permission');
    expect(httpFailure(answer(500), 'X').category).toBe('transient');
    expect(httpFailure(answer(404), 'X')).toMatchObject({category: 'malformed', gone: true});
    expect(httpFailure(answer(410), 'X').gone).toBe(true);
    expect(httpFailure(answer(403, {error: {errors: [{reason: 'userRateLimitExceeded'}]}}), 'X').category).toBe('rate_limited');
  });

  it('carries the provider time a limit lifts', () => {
    const at = new Date(Date.now() + 3600_000);
    expect(httpFailure(answer(429, {}, {'retry-after': at.toUTCString()}), 'X').retryAt!.getTime()).toBe(Math.floor(at.getTime() / 1000) * 1000);
  });
});

describe('details of the Meta reads', () => {
  const login = account('INSTAGRAM');

  it('never mistakes a refused first page for an invalid saved cursor', async () => {
    const meta = provider([{match: '/1784/media', answer: {status: 400, body: {error: {code: 100}}}}]);
    expect((await rejection(publications(login).page(meta.context(GRAPH), {cursor: null, cutoff: null, firstPage: false}))).category).toBe('malformed');
  });

  it('keeps an optional insight rate limit retryable instead of ignoring it', async () => {
    const meta = provider([
      {match: 'metric=reach,views,likes', answer: {body: insight({reach: 1, views: 1, likes: 1, comments: 1, shares: 1, saved: 1})}},
      {match: 'total_interactions', answer: {status: 429, body: {}}},
    ]);
    expect((await rejection(metrics(login).collect(meta.context(GRAPH), publication(), '2026-12-02'))).category).toBe('rate_limited');
  });

  it('never asks a Reel for the feed-only follows and profile metrics, nor a feed post for the Reel watch times', async () => {
    const reel = provider([{match: 'metric=reach,views,likes', answer: {body: insight({reach: 1, views: 1, likes: 1, comments: 1, shares: 1, saved: 1})}}, {match: 'ig_reels', answer: {body: insight({total_interactions: 1})}}]);
    await metrics(login).collect(reel.context(GRAPH), publication({contentType: 'reel'}), '2026-12-02');
    expect(reel.paths().join(' ')).not.toMatch(/follows|profile_visits|profile_activity/);
    const feed = provider([{match: 'metric=reach,views,likes', answer: {body: insight({reach: 1, views: 1, likes: 1, comments: 1, shares: 1, saved: 1})}}, {match: 'follows', answer: {body: insight({follows: 1})}}]);
    await metrics(login).collect(feed.context(GRAPH), publication(), '2026-12-02');
    expect(feed.paths().join(' ')).not.toContain('ig_reels');
  });

  it('reads an imported Facebook video through the video its attachment points to', async () => {
    const page = account('FACEBOOK', {platformUserId: '99'});
    const fb = provider([{match: '/v9/video_insights', answer: {body: insight({fb_reels_total_plays: 5, post_video_likes_by_reaction_type: 2, post_video_social_actions: 3})}}]);
    const reading = await metrics(page).collect(fb.context(FB), publication({remoteId: '99_1', contentType: 'video', providerMetadata: {video_id: 'v9'}}), '2026-12-02');
    expect(reading.metrics.views!.value).toBe(5);
    expect(fb.paths().every(path => !path.includes('/99_1'))).toBe(true);
  });

  it('reports a Facebook reel without insights deleted only when its video is gone and the page still lists posts', async () => {
    const page = account('FACEBOOK', {platformUserId: '99', scopes: ['pages_show_list', 'pages_read_engagement']});
    const gone = {error: {code: 100, error_subcode: 33}};
    const deleted = provider([{match: '/v9?fields=id', answer: {status: 400, body: gone}}, {match: '/99/published_posts?fields=id', answer: {body: {data: []}}}, {match: /\/v9$/, answer: {status: 400, body: gone}}]);
    const error = await rejection(metrics(page).collect(deleted.context(FB), publication({remoteId: 'v9', contentType: 'reel'}), '2026-12-02'));
    expect(error.deletedOnNetwork || error.category === 'permission').toBe(true);
    const alive = provider([{match: /\/v9\?fields=id/, answer: {body: {id: 'v9'}}}, {match: /\/v9$/, answer: {status: 403, body: {error: {code: 10}}}}]);
    const kept = await rejection(metrics(page).collect(alive.context(FB), publication({remoteId: 'v9', contentType: 'reel'}), '2026-12-02'));
    expect(kept.deletedOnNetwork).toBe(false);
  });

  it('reads no poll for a post that is not a poll, and keeps the metrics when the poll read is refused', async () => {
    const user = account('THREADS');
    const text = provider([{match: '/t1/insights', answer: {body: insight({views: 1})}}]);
    await metrics(user).collect(text.context(THREADS), publication({remoteId: 't1', contentType: 'text'}), '2026-12-02');
    expect(text.paths().some(path => path.includes('poll_attachment'))).toBe(false);
    const refused = provider([{match: '/t2/insights', answer: {body: insight({views: 1})}}, {match: 'poll_attachment', answer: {status: 500}}]);
    const reading = await metrics(user).collect(refused.context(THREADS), publication({remoteId: 't2', contentType: 'poll'}), '2026-12-02');
    expect(reading.metrics.views!.value).toBe(1);
    expect(reading.providerMetadata).toBeUndefined();
  });

  it('closes a Threads poll once its end has passed', async () => {
    const user = account('THREADS');
    const meta = provider([{match: '/t2/insights', answer: {body: insight({views: 1})}}, {match: 'poll_attachment', answer: {body: {poll_attachment: {expiration_timestamp: '2026-12-01T00:00:00+0000'}}}}]);
    const reading = await metrics(user).collect(meta.context(THREADS), publication({remoteId: 't2', contentType: 'poll'}), '2026-12-02');
    expect((reading.providerMetadata!.poll as {closed: boolean}).closed).toBe(true);
  });

  it('asks for a YouTube video missing from a batch on its own before reporting it gone', async () => {
    const channel = account('YOUTUBE', {platformUserId: 'UC1'});
    const yt = provider([
      {match: 'id=v1,v2', answer: {body: {items: [{id: 'v2', statistics: {viewCount: '1'}}]}}},
      {match: /id=v1$/, answer: {body: {items: [{id: 'v1', statistics: {viewCount: '9', likeCount: '1'}}]}}},
      {match: '/v2/reports', answer: {status: 403, body: {error: {}}}},
    ]);
    const reading = await metrics(channel).collect(yt.context(YOUTUBE), publication({remoteId: 'v1', siblingRemoteIds: ['v2']}), '2026-12-02');
    expect(reading.metrics.views!.value).toBe(9);
    const gone = provider([{match: 'id=v1,v2', answer: {body: {items: []}}}, {match: /id=v1$/, answer: {body: {items: []}}}]);
    expect((await rejection(metrics(channel).collect(gone.context(YOUTUBE), publication({remoteId: 'v1', siblingRemoteIds: ['v2']}), '2026-12-02'))).deletedOnNetwork).toBe(true);
  });
});
