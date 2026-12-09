/** The pure rules of results: merge, projection, exposure, engagement rate and comparison (`INV-M 4, 5.2, 5.3`; SyncCadence `INV-M 1.5`). */
import {describe, expect, it} from 'vitest';

import {engagementRate, exposureOf, mergeMetrics, type MetricMap, metricChange, metricValue, projectColumns, put, withEngagements} from '../metrics.js';
import {analyticsDelayMs, PER_ACCOUNT_PER_MINUTE, TIKTOK_APP_PER_MINUTE} from '../AnalyticsRateLimits.js';
import {backoffLadder, discoveryCron, firstReadAt, metricsWindowStart, nextReadWindow, syncBackoff} from '../SyncCadence.js';

const count = (value: number | null, availability: 'available' | 'unavailable' = 'available') => ({value, unit: 'count', timeBasis: 'lifetime', precision: 'exact', availability, providerMetric: 'x'}) as const;

describe('metric values', () => {
  it('turns a missing or non-numeric value into nothing, never a measured zero', () => {
    expect(metricValue(undefined, 'x')).toBeNull();
    expect(metricValue('abc', 'x')).toBeNull();
    expect(metricValue('12', 'x')!.value).toBe(12);
    const map: MetricMap = {};
    put(map, 'views', null, 'views');
    expect(map).toEqual({});
  });

  it('rounds milliseconds after the multiplier', () => {
    expect(metricValue(1.5, 'm', {unit: 'milliseconds', multiplier: 60_000})!.value).toBe(90_000);
  });
});

describe('derived engagement', () => {
  it('prefers a reported engagement, then total_interactions, then the sum of the interactions present', () => {
    expect(withEngagements({engagements: count(5), reactions: count(1)}).engagements!.value).toBe(5);
    expect(withEngagements({total_interactions: count(9), reactions: count(1)}).engagements!.value).toBe(9);
    const summed = withEngagements({reactions: count(1), comments: count(2), shares: count(3), saves: count(4), reposts: count(100)});
    expect(summed.engagements).toMatchObject({value: 10, providerMetric: 'derived_interactions'});
    expect(withEngagements({views: count(5)}).engagements).toBeUndefined();
  });
});

describe('exposure and engagement rate', () => {
  it('uses reach, then impressions, then views', () => {
    expect(exposureOf({reach: count(10), impressions: count(20), views: count(30)})).toEqual({kind: 'reach', count: 10});
    expect(exposureOf({impressions: count(20), views: count(30)})).toEqual({kind: 'impressions', count: 20});
    expect(exposureOf({views: count(30)})).toEqual({kind: 'views', count: 30});
    expect(exposureOf({reach: count(null, 'unavailable'), views: count(3)})).toEqual({kind: 'views', count: 3});
    expect(exposureOf({})).toBeNull();
  });

  it('is percent with two decimals, null without engagement or exposure', () => {
    expect(engagementRate(1, 3)).toBe(33.33);
    expect(engagementRate(5, 0)).toBeNull();
    expect(engagementRate(null, 10)).toBeNull();
    expect(engagementRate(0, 10)).toBe(0);
  });

  it('compares periods in percent, null when the earlier is zero or missing', () => {
    expect(metricChange(15, 10)).toBe(50);
    expect(metricChange(5, 10)).toBe(-50);
    expect(metricChange(5, 0)).toBeNull();
    expect(metricChange(null, 5)).toBeNull();
    expect(metricChange(1, 3)).toBe(-66.67);
  });
});

describe('same-day merge', () => {
  it('never lowers a lifetime count and keeps values only one side has', () => {
    const merged = mergeMetrics({reactions: count(10), saves: count(3)}, {reactions: count(7), comments: count(2)});
    expect(merged.reactions!.value).toBe(10);
    expect(merged.saves!.value).toBe(3);
    expect(merged.comments!.value).toBe(2);
  });

  it('lets a higher or a measured reading replace the current one, and never erases a value with an unavailable one', () => {
    expect(mergeMetrics({reactions: count(10)}, {reactions: count(12)}).reactions!.value).toBe(12);
    expect(mergeMetrics({reactions: count(null, 'unavailable')}, {reactions: count(4)}).reactions!.value).toBe(4);
    expect(mergeMetrics({reactions: count(10)}, {reactions: count(null, 'unavailable')}).reactions!.value).toBe(10);
  });

  it('lets a rolling-90-day count fall (the rule protects lifetime counts only)', () => {
    const rolling = (value: number) => ({...count(value), timeBasis: 'rolling_90_days'}) as const;
    expect(mergeMetrics({impressions: rolling(100)}, {impressions: rolling(80)}).impressions!.value).toBe(80);
  });
});

describe('projected columns', () => {
  it('fills columns only from available numeric values, with the exposure kind', () => {
    const columns = projectColumns(withEngagements({reactions: count(4), comments: count(1), reach: count(40), views: count(90), watch_time_milliseconds: {...count(5000), unit: 'milliseconds'}}));
    expect(columns).toMatchObject({reactionsCount: 4n, commentsCount: 1n, reachCount: 40n, viewsCount: 90n, engagementCount: 5n, exposureCount: 40n, exposureKind: 'reach', watchTimeMilliseconds: 5000n, sharesCount: null});
  });
});

describe('cadence', () => {
  it('reads a post an hour after publishing and for 30 days', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    expect(firstReadAt(new Date('2026-12-02T11:30:00Z'), now).toISOString()).toBe('2026-12-02T12:30:00.000Z');
    expect(firstReadAt(new Date('2026-12-01T11:30:00Z'), now)).toEqual(now);
    expect(metricsWindowStart(now).toISOString()).toBe('2026-11-02T00:00:00.000Z');
  });

  it('defers a read to the next of the five daily windows, honoring a later provider time but never past the day', () => {
    const day = new Date('2026-12-02T00:00:00Z');
    expect(nextReadWindow(new Date('2026-12-02T07:00:00Z'), day)!.toISOString()).toBe('2026-12-02T10:00:00.000Z');
    expect(nextReadWindow(new Date('2026-12-02T23:00:00Z'), day)).toBeNull();
    expect(nextReadWindow(new Date('2026-12-02T07:00:00Z'), day, {retryAt: new Date('2026-12-02T15:30:00Z')})!.toISOString()).toBe('2026-12-02T15:30:00.000Z');
    expect(nextReadWindow(new Date('2026-12-02T07:00:00Z'), day, {retryAt: new Date('2026-12-03T03:00:00Z')})).toBeNull();
  });

  it('waits 30 minutes for a story and never past published + 24 h', () => {
    const day = new Date('2026-12-02T00:00:00Z');
    const publishedAt = new Date('2026-12-02T01:00:00Z');
    expect(nextReadWindow(new Date('2026-12-02T08:00:00Z'), day, {story: {publishedAt}})!.toISOString()).toBe('2026-12-02T08:30:00.000Z');
    expect(nextReadWindow(new Date('2026-12-02T23:50:00Z'), day, {story: {publishedAt}})).toBeNull();
  });

  it('backs a failed sync page off on the ladder, capped at the end of the day for a provider time', () => {
    expect(backoffLadder()).toEqual([300, 3600, 7200, 10_800, 14_400]);
    const now = new Date('2026-12-02T12:00:00Z');
    expect(syncBackoff(0, now)).toBe(300);
    expect(syncBackoff(4, now)).toBe(14_400);
    expect(syncBackoff(9, now)).toBe(14_400);
    expect(syncBackoff(0, now, new Date('2026-12-02T12:20:00Z'))).toBe(1200);
    expect(syncBackoff(0, now, new Date('2026-12-05T12:00:00Z'))).toBe(43_200);
  });
});

describe('discovery schedule', () => {
  it('runs every N hours on the hour, N between 1 and 24', () => {
    expect(discoveryCron(3)).toBe('0 */3 * * *');
    expect(discoveryCron(0)).toBe('0 */1 * * *');
    expect(discoveryCron(99)).toBe('0 */24 * * *');
    expect(discoveryCron(2.9)).toBe('0 */2 * * *');
  });
});

describe('rate limits', () => {
  const limiter = () => {
    const counts = new Map<string, number>();
    return {hit: async (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)!};
  };
  const at = new Date('2026-12-02T12:00:10Z');

  it('lets 30 reads a minute through per account and makes the 31st wait for the next minute', async () => {
    const guard = limiter();
    for (let i = 0; i < PER_ACCOUNT_PER_MINUTE; i++) expect(await analyticsDelayMs({id: 'a', platform: 'INSTAGRAM'}, at, guard)).toBe(0);
    expect(await analyticsDelayMs({id: 'a', platform: 'INSTAGRAM'}, at, guard)).toBe(50_000);
    expect(await analyticsDelayMs({id: 'b', platform: 'INSTAGRAM'}, at, guard)).toBe(0);
  });

  it('adds a shared limit for the whole TikTok app, and none for the other networks', async () => {
    const guard = limiter();
    for (let i = 0; i < TIKTOK_APP_PER_MINUTE; i++) expect(await analyticsDelayMs({id: `t${i}`, platform: 'TIKTOK'}, at, guard)).toBe(0);
    expect(await analyticsDelayMs({id: 'late', platform: 'TIKTOK'}, at, guard)).toBe(50_000);
    expect(await analyticsDelayMs({id: 'y', platform: 'YOUTUBE'}, at, guard)).toBe(0);
  });
});
