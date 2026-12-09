/**
 * Period reports, channel insights, series, activity, streak, a post's metrics and exports (TryPost `InsightsRangePreset`, `WeekStartBuckets`,
 * `AnalyticsChannelFilter`, `InsightsLabelFilter`, `WorkspaceAnalyticsReport`, `ChannelScopedAnalyticsReport`, `ChannelMetricSeries`,
 * `ChannelInsightsPage`, `InsightsExport`, `PostingActivity`, `PostingStreak`, `InsightsViewerTimezone`; no real key).
 */
import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {resolveAccountKey, upsertPublication, writeAccountSnapshot, writePublicationSnapshot} from '../AnalyticsStorage.js';
import {BOM, buildExport, exportContent, exportStatus, neutralize, queueExport, runExport, sectionToText} from '../InsightsExport.js';
import {bucketIndex, bucketsFor, DateRange, installationTimeZone, resolutionOf, resolveRange} from '../InsightsRange.js';
import {
  loadChannelInsights,
  loadChannelPublications,
  loadChannelSeries,
  loadPostingActivity,
  loadPostingStreak,
  loadPublicationAnalytics,
  loadWorkspaceReport,
  streaks,
  weekOf,
  weekStreak,
} from '../InsightsReport.js';
import type {MetricMap} from '../metrics.js';

const prisma = getPrismaClient();
const NOW = new Date('2026-12-02T12:00:00Z');
const count = (value: number) => ({value, unit: 'count', timeBasis: 'lifetime', precision: 'exact', availability: 'available', providerMetric: 'x'}) as const;
const base = {now: NOW, fresh: true, timeZone: 'UTC'} as const;

async function workspaceWith(...platforms: string[]) {
  const {workspace} = await factories.createUserWithWorkspace();
  const accounts = [];
  for (const [index, platform] of (platforms.length ? platforms : ['INSTAGRAM']).entries()) {
    // Connected before the periods the tests read (a channel counts only for the days after it was created).
    accounts.push(await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform, platformUserId: `u${index}`, username: `user${index}`, displayName: `Name ${index}`, createdAt: new Date('2026-10-01T00:00:00Z')}}));
  }
  return {workspace, accounts};
}

interface Seed {
  remoteId: string;
  at: string;
  type?: string;
  /** Snapshots oldest first; the report reads the latest. */
  snapshots?: Array<{date: string; metrics: MetricMap}>;
  postId?: string;
}
async function seed(account: {id: string; workspaceId: string; platform: string; platformUserId: string}, items: Seed[]) {
  const accountKey = await resolveAccountKey(account);
  const out = [];
  for (const item of items) {
    const row = await upsertPublication({account, accountKey, discovered: {remoteId: item.remoteId, publishedAt: new Date(item.at), contentType: (item.type ?? 'image') as 'image', permalink: `https://x/${item.remoteId}`, excerpt: item.remoteId}, origin: 'external', postId: item.postId ?? null, now: NOW});
    for (const snapshot of item.snapshots ?? []) await writePublicationSnapshot(row.id, snapshot.date, {metrics: snapshot.metrics}, NOW);
    out.push(row);
  }
  return out;
}
const snap = (metrics: MetricMap, date = '2026-12-02') => [{date, metrics}];

describe('periods', () => {
  it('resolves the presets in the viewer zone and defaults to 30 days', () => {
    expect(resolveRange({range: '7d'}, 'UTC', NOW).range.toJSON()).toEqual({start: '2026-11-26', end: '2026-12-02'});
    expect(resolveRange({range: '30d'}, 'UTC', NOW).range.toJSON()).toEqual({start: '2026-11-03', end: '2026-12-02'});
    expect(resolveRange({range: 'mtd'}, 'UTC', NOW).range.toJSON()).toEqual({start: '2026-12-01', end: '2026-12-02'});
    expect(resolveRange({}, 'UTC', NOW).preset).toBe('30d');
    expect(resolveRange({range: 'bogus'}, 'UTC', NOW).preset).toBe('30d');
    expect(resolveRange({range: '7d'}, 'Pacific/Kiritimati', new Date('2026-12-02T12:00:00Z')).range.end).toBe('2026-12-03');
  });

  it('clamps a custom range to the data and falls back when it is invalid', () => {
    expect(resolveRange({range: 'custom', start: '2026-01-01', end: '2026-12-31'}, 'UTC', NOW, {first: '2026-06-01', last: '2026-11-30'}).range.toJSON()).toEqual({start: '2026-06-01', end: '2026-11-30'});
    expect(resolveRange({range: 'custom', start: '2026-12-02', end: '2026-12-01'}, 'UTC', NOW).preset).toBe('30d');
    expect(resolveRange({range: 'custom', start: 'x', end: '2026-12-01'}, 'UTC', NOW).preset).toBe('30d');
    expect(resolveRange({range: 'custom', start: '2026-12-01', end: '2027-01-01'}, 'UTC', NOW).range.end).toBe('2026-12-02');
  });

  it('compares with the same number of days immediately before', () => {
    const range = new DateRange('2026-11-03', '2026-12-02');
    expect(range.days).toBe(30);
    expect(range.previous().toJSON()).toEqual({start: '2026-10-04', end: '2026-11-02'});
  });

  it('counts a publication on the day its instant falls on in the viewer zone, while followers keep the UTC date', () => {
    const range = resolveRange({range: '7d'}, 'America/Sao_Paulo', new Date('2026-12-03T01:00:00Z'));
    expect(range.range.end).toBe('2026-12-02');
    expect(range.range.observedThrough).toBe('2026-12-03');
    expect(range.range.localDate(new Date('2026-12-03T01:00:00Z'))).toBe('2026-12-02');
    expect(range.range.contains(new Date('2026-12-03T01:00:00Z'))).toBe(true);
    expect(range.range.startsAt.toISOString()).toBe('2026-11-26T03:00:00.000Z');
  });

  it('does not let a range that ended before today take a later follower observation', () => {
    const range = resolveRange({range: 'custom', start: '2026-11-01', end: '2026-11-30'}, 'UTC', NOW).range;
    expect(range.observedThrough).toBe('2026-11-30');
  });

  it('buckets daily up to 14 days, weekly up to 90 and monthly beyond; weeks end the day before the week start', () => {
    expect(resolutionOf(new DateRange('2026-11-19', '2026-12-02'))).toBe('daily');
    expect(resolutionOf(new DateRange('2026-09-04', '2026-12-02'))).toBe('weekly');
    expect(resolutionOf(new DateRange('2026-09-03', '2026-12-02'))).toBe('monthly');
    const sundayWeeks = bucketsFor(new DateRange('2026-11-04', '2026-11-20'), 0);
    expect(sundayWeeks.map(b => [b.start, b.end])).toEqual([['2026-11-04', '2026-11-07'], ['2026-11-08', '2026-11-14'], ['2026-11-15', '2026-11-20']]);
    const mondayWeeks = bucketsFor(new DateRange('2026-11-04', '2026-11-20'), 1);
    expect(mondayWeeks.map(b => [b.start, b.end])).toEqual([['2026-11-04', '2026-11-08'], ['2026-11-09', '2026-11-15'], ['2026-11-16', '2026-11-20']]);
    expect(bucketsFor(new DateRange('2026-10-20', '2026-12-02'), 0, 'monthly').map(b => b.end)).toEqual(['2026-10-31', '2026-11-30', '2026-12-02']);
    expect(bucketIndex(sundayWeeks).get('2026-11-09')).toBe(1);
  });
});

describe('workspace report', () => {
  it('sums the latest snapshot of each post published in the period, never a delta', async () => {
    const {workspace, accounts} = await workspaceWith();
    await seed(accounts[0]!, [
      {remoteId: 'a', at: '2026-11-20T10:00:00Z', snapshots: [{date: '2026-11-21', metrics: {reactions: count(2), reach: count(10)}}, {date: '2026-12-02', metrics: {reactions: count(8), comments: count(1), reach: count(40)}}]},
      {remoteId: 'b', at: '2026-11-25T10:00:00Z', snapshots: snap({reactions: count(4), comments: count(2), reach: count(60), engagements: count(10)})},
      {remoteId: 'old', at: '2026-10-10T10:00:00Z', snapshots: snap({reactions: count(100)})},
    ]);
    const report = await loadWorkspaceReport(workspace.id, {...base, range: '30d'});
    const card = Object.fromEntries(report.summary.map(c => [c.key, c.figure]));
    expect(card.posts).toEqual({current: 2, previous: 1, change: 100});
    expect(card.reactions).toEqual({current: 12, previous: 100, change: -88});
    expect(card.comments!.current).toBe(3);
    // engagement: a (reactions 8 + comments 1 = 9) over reach 40, b (10) over reach 60 => 19 / 100
    expect(card.engagement_rate!.current).toBe(19);
    expect(report.performance).toHaveLength(1);
    expect(report.performance[0]!.metrics.reach.current).toBe(100);
    expect(report.performance[0]!.metrics.shares.current).toBeNull();
  });

  it('shows a total only when some post had the value, and a null change when the earlier period is zero', async () => {
    const {workspace, accounts} = await workspaceWith();
    await seed(accounts[0]!, [{remoteId: 'a', at: '2026-11-20T10:00:00Z', snapshots: snap({reactions: count(3)})}, {remoteId: 'unread', at: '2026-11-21T10:00:00Z'}]);
    const report = await loadWorkspaceReport(workspace.id, {...base});
    const metrics = report.performance[0]!.metrics;
    expect(metrics.posts.current).toBe(2);
    expect(metrics.reactions).toEqual({current: 3, previous: null, change: null});
    expect(metrics.views.current).toBeNull();
    expect(metrics.engagement_rate.current).toBeNull();
    expect(metrics.watch_time_minutes.current).toBeNull();
  });

  it('derives watch time minutes and the mean watch time in seconds, and the optional measured metrics', async () => {
    const {workspace, accounts} = await workspaceWith('YOUTUBE');
    const ms = (value: number) => ({...count(value), unit: 'milliseconds'}) as const;
    await seed(accounts[0]!, [
      {remoteId: 'v1', at: '2026-11-20T10:00:00Z', type: 'video', snapshots: snap({views: count(10), watch_time_milliseconds: ms(120_000), average_watch_time_milliseconds: ms(30_000), saves: count(2)})},
      {remoteId: 'v2', at: '2026-11-21T10:00:00Z', type: 'video', snapshots: snap({views: count(5), watch_time_milliseconds: ms(60_000), average_watch_time_milliseconds: ms(10_000), link_clicks: count(4), reposts: count(1), follows: count(3)})},
    ]);
    const metrics = (await loadWorkspaceReport(workspace.id, base)).performance[0]!.metrics;
    expect(metrics.watch_time_minutes.current).toBe(3);
    expect(metrics.average_watch_time_seconds.current).toBe(20);
    expect(metrics.clicks.current).toBe(4);
    expect(metrics.reposts.current).toBe(1);
    expect(metrics.follows_gained.current).toBe(3);
    expect(metrics.views.current).toBe(15);
  });

  it('keeps accounts apart, filters by channel and excludes deleted publications', async () => {
    const {workspace, accounts} = await workspaceWith('INSTAGRAM', 'TIKTOK');
    const [a, b] = accounts;
    const rows = await seed(a!, [{remoteId: 'a1', at: '2026-11-20T10:00:00Z', snapshots: snap({reactions: count(5)})}, {remoteId: 'gone', at: '2026-11-21T10:00:00Z', snapshots: snap({reactions: count(50)})}]);
    await prisma.analyticsPublication.update({where: {id: rows[1]!.id}, data: {availability: 'deleted'}});
    await seed(b!, [{remoteId: 'b1', at: '2026-11-22T10:00:00Z', snapshots: snap({views: count(9)})}]);
    const all = await loadWorkspaceReport(workspace.id, base);
    expect(all.performance.map(r => [r.platform, r.metrics.posts.current])).toEqual([['instagram', 1], ['tiktok', 1]]);
    expect(all.summary.find(c => c.key === 'reactions')!.figure.current).toBe(5);
    const only = await loadWorkspaceReport(workspace.id, {...base, channels: [b!.id]});
    expect(only.performance.map(r => r.platform)).toEqual(['tiktok']);
    expect(only.posts.accounts).toHaveLength(1);
  });

  it('filters by label and by untagged, and by content type', async () => {
    const {workspace, accounts} = await workspaceWith();
    const label = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'Launch', color: '#ff0000'}});
    const tagged = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: accounts[0]!.id, platform: 'INSTAGRAM', publishStatus: 'published'}});
    await prisma.postLabel.create({data: {postId: tagged.id, labelId: label.id}});
    await seed(accounts[0]!, [
      {remoteId: 't', at: '2026-11-20T10:00:00Z', postId: tagged.id, type: 'reel', snapshots: snap({reactions: count(1)})},
      {remoteId: 'u', at: '2026-11-21T10:00:00Z', snapshots: snap({reactions: count(2)})},
    ]);
    const posts = async (extra: object) => (await loadWorkspaceReport(workspace.id, {...base, ...extra})).summary[0]!.figure.current;
    expect(await posts({labels: [label.id]})).toBe(1);
    expect(await posts({untagged: true})).toBe(1);
    expect(await posts({labels: [label.id], untagged: true})).toBe(2);
    expect(await posts({contentTypes: ['reel']})).toBe(1);
    expect((await loadWorkspaceReport(workspace.id, base)).labels.map(l => l.name)).toEqual(['Launch']);
  });

  it('matches no post for a deleted label or a label of another workspace, and counts a post with only a deleted label as untagged', async () => {
    const {workspace, accounts} = await workspaceWith();
    const other = await workspaceWith();
    const live = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'Live', color: '#000000'}});
    const dead = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'Dead', color: '#000000', deletedAt: new Date()}});
    const foreign = await prisma.workspaceLabel.create({data: {workspaceId: other.workspace.id, name: 'Foreign', color: '#000000'}});
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: accounts[0]!.id, platform: 'INSTAGRAM', publishStatus: 'published'}});
    await prisma.postLabel.createMany({data: [{postId: post.id, labelId: live.id}, {postId: post.id, labelId: dead.id}]});
    const lonely = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: accounts[0]!.id, platform: 'INSTAGRAM', publishStatus: 'published'}});
    await prisma.postLabel.create({data: {postId: lonely.id, labelId: dead.id}});
    await seed(accounts[0]!, [{remoteId: 'a', at: '2026-11-20T10:00:00Z', postId: post.id}, {remoteId: 'b', at: '2026-11-21T10:00:00Z', postId: lonely.id}]);
    const posts = async (extra: object) => (await loadWorkspaceReport(workspace.id, {...base, ...extra})).summary[0]!.figure.current;
    expect(await posts({labels: [live.id]})).toBe(1);
    expect(await posts({labels: [dead.id]})).toBe(0);
    expect(await posts({labels: [foreign.id]})).toBe(0);
    expect(await posts({untagged: true})).toBe(1);
  });

  it('ranks the top five by reactions and comments, ties by most recent then id, skipping posts without the value', async () => {
    const {workspace, accounts} = await workspaceWith();
    const items: Seed[] = [];
    for (let i = 0; i < 7; i++) items.push({remoteId: `p${i}`, at: `2026-11-2${i}T10:00:00Z`, snapshots: snap({reactions: count(i < 2 ? 9 : i), comments: count(1)})});
    items.push({remoteId: 'none', at: '2026-11-29T10:00:00Z', snapshots: snap({views: count(1)})});
    await seed(accounts[0]!, items);
    const top = (await loadWorkspaceReport(workspace.id, base)).topPosts;
    expect(top.reactions.map(p => p.excerpt)).toEqual(['p1', 'p0', 'p6', 'p5', 'p4']);
    expect(top.comments).toHaveLength(5);
    expect(top.reactions.every(p => p.reactions !== null)).toBe(true);
  });

  it('charts posts per bucket and account, and reads the post counts in the viewer zone', async () => {
    const {workspace, accounts} = await workspaceWith('INSTAGRAM', 'THREADS');
    await seed(accounts[0]!, [{remoteId: 'a', at: '2026-12-02T01:00:00Z'}, {remoteId: 'b', at: '2026-12-01T10:00:00Z'}]);
    await seed(accounts[1]!, [{remoteId: 'c', at: '2026-12-01T12:00:00Z'}]);
    const utc = await loadWorkspaceReport(workspace.id, {...base, range: '7d'});
    expect(utc.posts.resolution).toBe('daily');
    expect(utc.posts.total).toBe(3);
    const day = (date: string) => utc.posts.buckets.find(b => b.start === date)!;
    expect(day('2026-12-02').total).toBe(1);
    expect(day('2026-12-01').total).toBe(2);
    const sao = await loadWorkspaceReport(workspace.id, {...base, range: '7d', timeZone: 'America/Sao_Paulo'});
    expect(sao.posts.buckets.find(b => b.start === '2026-12-02')!.total).toBe(0);
    expect(sao.posts.buckets.find(b => b.start === '2026-12-01')!.total).toBe(3);
  });

  it('reports followers: total of the last value of each account, null when a connected account has no reading, net and growth', async () => {
    const {workspace, accounts} = await workspaceWith('INSTAGRAM', 'FACEBOOK');
    const [a, b] = accounts;
    const ka = await resolveAccountKey(a!);
    const put = (account: typeof a, key: string, date: string, followers: number) => writeAccountSnapshot({account: account!, accountKey: key, date, followers, provenance: 'actual', precision: 'exact', now: NOW});
    await put(a, ka, '2026-11-01', 100);
    await put(a, ka, '2026-11-10', 110);
    await put(a, ka, '2026-12-02', 130);
    const partial = await loadWorkspaceReport(workspace.id, base);
    expect(partial.followers.currentTotal).toBeNull();
    const kb = await resolveAccountKey(b!);
    await put(b, kb, '2026-10-20', 40);
    await put(b, kb, '2026-11-05', 50);
    await put(b, kb, '2026-12-01', 60);
    const full = await loadWorkspaceReport(workspace.id, {...base});
    expect(full.followers.currentTotal).toBe(190);
    expect(full.followers.previousTotal).toBe(140);
    expect(full.summary.find(c => c.key === 'followers')!.figure).toEqual({current: 190, previous: 140, change: 50});
    const row = full.followers.accounts.find(r => r.key === ka)!;
    expect(row).toMatchObject({followers: 130, growth: 20, net: 30});
    expect(full.followers.currentNet).toBe(30 + 20);
    expect(full.followers.growthRate).toHaveLength(12);
  });

  it('computes the monthly growth rate of the follower total from the closing values, null without a base', async () => {
    const {workspace, accounts} = await workspaceWith();
    const key = await resolveAccountKey(accounts[0]!);
    for (const [date, followers] of [['2026-09-15', 100], ['2026-10-20', 110], ['2026-11-20', 132]] as const) await writeAccountSnapshot({account: accounts[0]!, accountKey: key, date, followers, provenance: 'actual', precision: 'exact', now: NOW});
    const rates = new Map((await loadWorkspaceReport(workspace.id, base)).followers.growthRate.map(r => [r.month, r.rate]));
    expect(rates.get('2026-09')).toBeNull();
    expect(rates.get('2026-10')).toBe(10);
    expect(rates.get('2026-11')).toBe(20);
    expect(rates.get('2026-12')).toBe(0);
  });

  it('reads the sync coverage: pending or running while the backfill runs', async () => {
    const {workspace, accounts} = await workspaceWith();
    expect((await loadWorkspaceReport(workspace.id, base)).sync).toMatchObject({status: 'idle', metricsDays: 30});
    await prisma.analyticsSyncState.create({data: {socialAccountId: accounts[0]!.id, workspaceId: workspace.id, network: 'instagram', platformUserId: 'u0', identityKey: 'k'.repeat(64), collector: 'publication_backfill', status: 'running', lastSuccessAt: new Date('2026-12-02T08:00:00Z')}});
    expect((await loadWorkspaceReport(workspace.id, base)).sync).toMatchObject({status: 'running', lastSuccessAt: '2026-12-02T08:00:00.000Z'});
  });

  it('serves a repeated report from the cache and recomputes when asked', async () => {
    const {workspace, accounts} = await workspaceWith();
    await seed(accounts[0]!, [{remoteId: 'a', at: '2026-11-20T10:00:00Z'}]);
    const first = await loadWorkspaceReport(workspace.id, {now: NOW, timeZone: 'UTC'});
    await seed(accounts[0]!, [{remoteId: 'b', at: '2026-11-21T10:00:00Z'}]);
    expect((await loadWorkspaceReport(workspace.id, {now: NOW, timeZone: 'UTC'})).summary[0]!.figure.current).toBe(first.summary[0]!.figure.current);
    expect((await loadWorkspaceReport(workspace.id, {now: NOW, timeZone: 'UTC', fresh: true})).summary[0]!.figure.current).toBe(2);
  });

  it('counts days in the installation zone (TZ), not in the workspace zone', async () => {
    const {workspace, accounts} = await workspaceWith();
    await prisma.workspace.update({where: {id: workspace.id}, data: {timezone: 'Asia/Tokyo'}});
    await seed(accounts[0]!, [{remoteId: 'a', at: '2026-12-02T01:00:00Z'}]);
    const previous = process.env.TZ;
    process.env.TZ = 'America/Sao_Paulo';
    try {
      expect(installationTimeZone()).toBe('America/Sao_Paulo');
      const report = await loadWorkspaceReport(workspace.id, {now: NOW, fresh: true, range: '7d'});
      expect(report.range.timeZone).toBe('America/Sao_Paulo');
      expect(report.posts.buckets.find(b => b.start === '2026-12-01')!.total).toBe(1);
      process.env.TZ = 'Not/AZone';
      expect(installationTimeZone()).not.toBe('Not/AZone');
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});

describe('channel insights', () => {
  it('says "not supported" for Telegram and returns null for an unknown channel', async () => {
    const {workspace} = await workspaceWith();
    const telegram = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TELEGRAM', platformUserId: 'tg1'}});
    expect(await loadChannelInsights(workspace.id, 'unknown', base)).toBeNull();
    // Telegram is not one of the channels with results: it is not even in the scope.
    expect(await loadChannelInsights(workspace.id, telegram.id, base)).toBeNull();
  });

  it('offers only the metrics some post has, follows gained only for Instagram, and net followers from two observations', async () => {
    const {workspace, accounts} = await workspaceWith('INSTAGRAM', 'THREADS');
    const [ig, th] = accounts;
    await seed(ig!, [{remoteId: 'a', at: '2026-11-20T10:00:00Z', snapshots: snap({reach: count(10), reactions: count(2), follows: count(1), profile_visits: count(5), engagements: count(2)})}]);
    await seed(th!, [{remoteId: 't', at: '2026-11-20T10:00:00Z', snapshots: snap({views: count(10), follows: count(1), quotes: count(2)})}]);
    const key = await resolveAccountKey(ig!);
    await writeAccountSnapshot({account: ig!, accountKey: key, date: '2026-11-10', followers: 10, provenance: 'actual', precision: 'exact', now: NOW});
    const one = await loadChannelInsights(workspace.id, ig!.id, base);
    expect(one!.available).toEqual(expect.arrayContaining(['posts', 'followers', 'reach', 'reactions', 'engagement_rate', 'follows_gained', 'profile_visits']));
    expect(one!.available).not.toContain('net_followers');
    expect(one!.available).not.toContain('views');
    await writeAccountSnapshot({account: ig!, accountKey: key, date: '2026-12-01', followers: 15, provenance: 'actual', precision: 'exact', now: NOW});
    const two = await loadChannelInsights(workspace.id, ig!.id, {...base, fresh: true});
    expect(two!.available).toContain('net_followers');
    expect(two!.summary.find(c => c.key === 'followers')!.figure.current).toBe(15);
    const threads = await loadChannelInsights(workspace.id, th!.id, base);
    expect(threads!.available).toEqual(expect.arrayContaining(['views', 'quotes']));
    expect(threads!.available).not.toContain('follows_gained');
    expect(threads!.contentTypes).toEqual(['image']);
  });

  it('warns about a missing permission with the reconnect copy, only for features that are on', async () => {
    const {workspace, accounts} = await workspaceWith();
    await prisma.socialAccount.update({where: {id: accounts[0]!.id}, data: {scopes: ['instagram_business_content_publish']}});
    const insights = await loadChannelInsights(workspace.id, accounts[0]!.id, base);
    expect(Object.keys(insights!.missingPermissions).sort()).toEqual(['followers', 'post_history', 'post_insights']);
    expect(insights!.missingPermissions.post_insights!.message).toContain('reconnect');
    await prisma.socialAccount.update({where: {id: accounts[0]!.id}, data: {scopes: ['instagram_business_basic', 'instagram_business_manage_insights']}});
    expect((await loadChannelInsights(workspace.id, accounts[0]!.id, {...base, fresh: true}))!.missingPermissions).toEqual({});
  });

  it('ranks the best posts by the chosen metric, nulls last, ties by most recent, at most fifty', async () => {
    const {workspace, accounts} = await workspaceWith();
    const items: Seed[] = [];
    for (let i = 0; i < 55; i++) items.push({remoteId: `p${i}`, at: new Date(Date.UTC(2026, 10, 10, 10, i)).toISOString(), snapshots: snap({reactions: count(i % 5), views: count(100 - i), engagements: count(i), reach: count(10)})});
    items.push({remoteId: 'nothing', at: '2026-11-30T10:00:00Z'});
    await seed(accounts[0]!, items);
    const byReactions = await loadChannelPublications(workspace.id, accounts[0]!.id, base);
    expect(byReactions!.posts).toHaveLength(50);
    expect(byReactions!.posts[0]!.reactions).toBe(4);
    expect(byReactions!.posts.some(p => p.excerpt === 'nothing')).toBe(false);
    const byViews = await loadChannelPublications(workspace.id, accounts[0]!.id, {...base, sort: 'views', limit: 3});
    expect(byViews!.posts.map(p => p.views)).toEqual([100, 99, 98]);
    const byRate = await loadChannelPublications(workspace.id, accounts[0]!.id, {...base, sort: 'engagement_rate', limit: 2});
    expect(byRate!.posts.map(p => p.engagementRate)).toEqual([540, 530]);
    const tail = await loadChannelPublications(workspace.id, accounts[0]!.id, {...base, sort: 'reach', limit: 50});
    expect(tail!.posts.at(-1)!.excerpt).not.toBe('nothing');
  });

  it('builds the series per bucket: posts, summed values of the posts published there, followers carried forward and net', async () => {
    const {workspace, accounts} = await workspaceWith();
    await seed(accounts[0]!, [
      {remoteId: 'early', at: '2026-06-02T10:00:00Z'},
      {remoteId: 'a', at: '2026-12-01T10:00:00Z', snapshots: snap({reach: count(10), views: count(20)})},
      {remoteId: 'b', at: '2026-12-01T11:00:00Z', snapshots: snap({reach: count(5)})},
      {remoteId: 'c', at: '2026-11-29T11:00:00Z'},
    ]);
    const key = await resolveAccountKey(accounts[0]!);
    await writeAccountSnapshot({account: accounts[0]!, accountKey: key, date: '2026-11-25', followers: 100, provenance: 'actual', precision: 'exact', now: NOW});
    await writeAccountSnapshot({account: accounts[0]!, accountKey: key, date: '2026-12-01', followers: 120, provenance: 'actual', precision: 'exact', now: NOW});
    const series = await loadChannelSeries(workspace.id, accounts[0]!.id, {...base, range: '7d'});
    expect(series!.resolution).toBe('daily');
    const point = (date: string) => series!.points.find(p => p.start === date)!.values;
    expect(point('2026-12-01')).toMatchObject({posts: 2, reach: 15, views: 20, followers: 120, net_followers: 20});
    expect(point('2026-11-29')).toMatchObject({posts: 1, followers: 100, net_followers: 0});
    expect(point('2026-11-29').reach).toBeUndefined();
    expect(point('2026-12-02')).toMatchObject({posts: 0, followers: 120});
    const wide = await loadChannelSeries(workspace.id, accounts[0]!.id, {...base, range: 'custom', start: '2026-06-01', end: '2026-12-02'});
    expect(wide!.resolution).toBe('weekly');
  });
});

describe('posting activity and streak', () => {
  it('finds runs of days; the current run ends the day before when the last day has no post yet', () => {
    const days = (counts: number[]) => counts.map((count, i) => ({date: `2026-11-${String(i + 1).padStart(2, '0')}`, count}));
    expect(streaks(days([1, 1, 0, 1, 1, 1]))).toEqual({current: 3, best: 3});
    expect(streaks(days([1, 1, 1, 0]))).toEqual({current: 3, best: 3});
    expect(streaks(days([0, 0, 0]))).toEqual({current: 0, best: 0});
    expect(streaks(days([1, 1, 1, 1, 0, 1]))).toEqual({current: 1, best: 4});
    expect(streaks([])).toEqual({current: 0, best: 0});
  });

  it('counts the posts of the last 365 days on the viewer days', async () => {
    const {workspace, accounts} = await workspaceWith();
    await seed(accounts[0]!, [{remoteId: 'a', at: '2026-12-02T01:00:00Z'}, {remoteId: 'b', at: '2026-12-01T10:00:00Z'}, {remoteId: 'c', at: '2026-11-30T10:00:00Z'}, {remoteId: 'old', at: '2025-11-01T10:00:00Z'}]);
    const activity = await loadPostingActivity(workspace.id, base);
    expect(activity.days).toHaveLength(365);
    expect(activity).toMatchObject({end: '2026-12-02', total: 3, maxCount: 1, currentStreak: 3, bestStreak: 3});
    const sao = await loadPostingActivity(workspace.id, {...base, timeZone: 'America/Sao_Paulo'});
    expect(sao.days.at(-1)!.count).toBe(0);
    expect(sao.days.at(-2)).toMatchObject({date: '2026-12-01', count: 2});
  });

  it('counts weeks in a row with a post, this week or last while this one has none, in the viewer week', () => {
    expect(weekOf(new Date('2026-12-02T12:00:00Z'), 'UTC', 0)).toBe('2026-11-29');
    expect(weekOf(new Date('2026-12-02T12:00:00Z'), 'UTC', 1)).toBe('2026-11-30');
    expect(weekOf(new Date('2026-11-29T01:00:00Z'), 'America/Sao_Paulo', 0)).toBe('2026-11-22');
    expect(weekStreak(new Set(['2026-11-29', '2026-11-22', '2026-11-15', '2026-11-01']), '2026-11-29')).toBe(3);
    expect(weekStreak(new Set(['2026-11-22', '2026-11-15']), '2026-11-29')).toBe(2);
    expect(weekStreak(new Set(['2026-11-15']), '2026-11-29')).toBe(0);
  });

  it('reads the streak from the publications and from Telegram posts Plunk published', async () => {
    const {workspace, accounts} = await workspaceWith();
    await seed(accounts[0]!, [{remoteId: 'a', at: '2026-11-25T10:00:00Z'}]);
    const telegram = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TELEGRAM', platformUserId: 'tg'}});
    await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: telegram.id, platform: 'TELEGRAM', publishStatus: 'published', publishedAt: new Date('2026-11-18T10:00:00Z')}});
    expect(await loadPostingStreak(workspace.id, {now: NOW, timeZone: 'UTC'})).toEqual({weeks: 2, postedThisWeek: false});
    await seed(accounts[0]!, [{remoteId: 'b', at: '2026-12-01T10:00:00Z'}]);
    expect(await loadPostingStreak(workspace.id, {now: NOW, timeZone: 'UTC'})).toEqual({weeks: 3, postedThisWeek: true});
  });
});

describe('a post\'s own metrics', () => {
  it('reads the latest snapshot with the engagement rate; pending without one; unavailable for Telegram and for a deleted post', async () => {
    const {workspace, accounts} = await workspaceWith();
    const [row, empty, gone] = await seed(accounts[0]!, [
      {remoteId: 'a', at: '2026-11-20T10:00:00Z', snapshots: snap({reactions: count(5), reach: count(50), engagements: count(10)})},
      {remoteId: 'e', at: '2026-11-21T10:00:00Z'},
      {remoteId: 'g', at: '2026-11-22T10:00:00Z', snapshots: snap({reactions: count(1)})},
    ]);
    const read = await loadPublicationAnalytics(workspace.id, {publicationId: row!.id});
    expect(read!.status).toBe('available');
    expect(read!.metrics.find(m => m.key === 'engagement_rate')).toMatchObject({value: 20, unit: 'percent'});
    expect(read!.metrics.find(m => m.key === 'reactions')!.value).toBe(5);
    expect(await loadPublicationAnalytics(workspace.id, {publicationId: empty!.id})).toMatchObject({status: 'pending', reason: 'not_collected_yet'});
    await prisma.analyticsPublication.update({where: {id: gone!.id}, data: {availability: 'deleted'}});
    expect(await loadPublicationAnalytics(workspace.id, {publicationId: gone!.id})).toMatchObject({status: 'unavailable', reason: 'publication_deleted'});
    const telegram = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TELEGRAM', platformUserId: 'tg'}});
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: telegram.id, platform: 'TELEGRAM', publishStatus: 'published'}});
    expect(await loadPublicationAnalytics(workspace.id, {postId: post.id})).toMatchObject({status: 'unavailable', reason: 'platform_not_supported'});
    expect(await loadPublicationAnalytics(workspace.id, {publicationId: '00000000-0000-4000-8000-000000000000'})).toBeNull();
    const other = await workspaceWith();
    expect(await loadPublicationAnalytics(other.workspace.id, {publicationId: row!.id})).toBeNull();
  });
});

describe('exports', () => {
  it('neutralizes formulas in text cells only and escapes CSV and Markdown', () => {
    expect(neutralize('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(neutralize('+1')).toBe("'+1");
    expect(neutralize('-x')).toBe("'-x");
    expect(neutralize('@a')).toBe("'@a");
    expect(neutralize('\tx')).toBe("'\tx");
    expect(neutralize(-5)).toBe(-5);
    expect(neutralize('plain')).toBe('plain');
    const section = {title: 'T', header: ['a', 'b'], rows: [['x,"y"', null], ['=cmd', 3]]};
    expect(sectionToText('csv', section)).toBe('T\na,b\n"x,""y""",\n\'=cmd,3\n\n');
    expect(sectionToText('md', {title: 'T', header: ['a', 'b'], rows: [['x|y', null]]})).toContain('| x\\|y | — |');
  });

  it('exports the title, metadata and four sections as CSV with a BOM and a dated filename in the viewer zone', async () => {
    const {workspace, accounts} = await workspaceWith();
    await seed(accounts[0]!, [{remoteId: '=HYPERLINK("x")', at: '2026-12-01T10:00:00Z', snapshots: snap({reactions: count(5), reach: count(50), engagements: count(10), reposts: count(2)})}, {remoteId: 'a', at: '2026-11-20T10:00:00Z', snapshots: snap({reactions: count(1)})}]);
    const built = await buildExport({workspaceId: workspace.id, format: 'csv', options: {timeZone: 'America/Sao_Paulo', range: '7d'}}, new Date('2026-12-03T01:00:00Z'));
    expect(built.text.startsWith(BOM)).toBe(true);
    expect(built.filename).toBe('plunk-insights-2026-12-02.csv');
    expect(built.contentType).toBe('text/csv; charset=UTF-8');
    for (const title of ['Plunk insights', 'Period', 'Compared with', 'Generated at', 'Summary', 'Performance by channel', 'Followers', 'Posts']) expect(built.text).toContain(title);
    expect(built.text).toContain("'=HYPERLINK");
    const lines = built.text.split('\n');
    const header = lines.findIndex(line => line.startsWith('published at,'));
    expect(lines[header + 1]).toContain('2026-12-01T10:00:00.000Z');
    expect(lines[header + 1]).toContain(',5,');
    // Only the post of the last seven days, then the end of the section.
    expect(lines[header + 2]).toBe('');
  });

  it('exports Markdown with tables, the summary keeping only metrics with data (plus the defaults) and the filter applied to the posts too', async () => {
    const {workspace, accounts} = await workspaceWith();
    const label = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'L', color: '#000000'}});
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: accounts[0]!.id, platform: 'INSTAGRAM', publishStatus: 'published'}});
    await prisma.postLabel.create({data: {postId: post.id, labelId: label.id}});
    await seed(accounts[0]!, [{remoteId: 'tagged', at: '2026-12-01T10:00:00Z', postId: post.id}, {remoteId: 'plain', at: '2026-12-01T09:00:00Z'}]);
    const built = await buildExport({workspaceId: workspace.id, format: 'md', options: {timeZone: 'UTC', now: NOW, labels: [label.id]}}, NOW);
    expect(built.contentType).toBe('text/markdown; charset=UTF-8');
    expect(built.filename).toBe('plunk-insights-2026-12-02.md');
    expect(built.text).toContain('## Posts');
    expect(built.text).toContain('tagged');
    expect(built.text).not.toContain('| plain |');
    const summary = built.text.slice(built.text.indexOf('## Summary'), built.text.indexOf('## Performance'));
    expect(summary).not.toContain('| views |');
    expect(summary).toContain('| engagement rate |');
  });

  it('builds a large export in a job and stores it for download, scoped to the workspace', async () => {
    const {workspace, accounts} = await workspaceWith();
    await seed(accounts[0]!, [{remoteId: 'a', at: '2026-12-01T10:00:00Z', snapshots: snap({reactions: count(5)})}]);
    const queued = await queueExport({workspaceId: workspace.id, format: 'csv', options: {timeZone: 'UTC', range: '7d'}}, NOW);
    expect(queued).toMatchObject({status: 'queued', url: null, filename: 'plunk-insights-2026-12-02.csv'});
    expect((await exportStatus(workspace.id, queued.id))!.status).toBe('queued');
    const done = await runExport(queued.id, NOW);
    expect(done!.status).toBe('ready');
    expect(done!.url).toBeTruthy();
    const content = await exportContent(workspace.id, queued.id);
    if (content) expect(content.text).toContain('Posts');
    const other = await workspaceWith();
    expect(await exportStatus(other.workspace.id, queued.id)).toBeNull();
    expect(await runExport('missing')).toBeNull();
  });
});
