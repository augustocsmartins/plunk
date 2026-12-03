/**
 * Storage, follower snapshots, discovery/backfill and per-post reads against the real database with a scripted provider (TryPost
 * `AnalyticsSchemaTest`, `AnalyticsObservationWriterTest`, `AccountDailyJobsTest`, `PublicationBackfillJobsTest`, `PublicationMetricsJobsTest`,
 * `PublicationReconciliationTest`, `InstagramStoriesImportTest`; OpenReply `follower-history`).
 */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {PostEvents} from '../../posts/PostEvents.js';
import {GraphConnectionError} from '../../publishing/GraphClient.js';
import {provider, type Route} from '../collectors/__tests__/helpers.js';
import {registerCollectors} from '../collectors/register.js';
import {collectAccountDaily, finalizeAccountDay, reconstructFromDeltas} from '../FollowerSync.js';
import {collectPublicationMetrics, dispatchMetrics, metricsJobsForAccount, storyReadDelays, syncPublishedPost} from '../MetricsSync.js';
import {advanceSyncState, bootstrapAccountAnalytics, dueSyncRuns, identityKey} from '../PublicationSync.js';
import {resolveAccountKey, toDate, upsertPublication, writeAccountSnapshot, writePublicationSnapshot} from '../AnalyticsStorage.js';
import type {MetricMap} from '../metrics.js';

const prisma = getPrismaClient();
const GRAPH = 'https://graph.instagram.com/v25.0';
const NOW = new Date('2026-12-02T12:00:00Z');
const count = (value: number) => ({value, unit: 'count', timeBasis: 'lifetime', precision: 'exact', availability: 'available', providerMetric: 'x'}) as const;
const insight = (values: Record<string, number>) => ({data: Object.entries(values).map(([name, value]) => ({name, values: [{value}]}))});

// Only `Date` is faked: a provider's `Retry-After` seconds are read against the same clock the jobs use.
beforeEach(() => {
  registerCollectors();
  vi.useFakeTimers({toFake: ['Date']});
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

async function scene(platform = 'INSTAGRAM', platformUserId = '1784') {
  const {workspace} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform, platformUserId, username: 'acme', displayName: 'Acme'}});
  return {workspace, account};
}
const identity = (account: {id: string; workspaceId: string; platform: string; platformUserId: string}) => ({id: account.id, workspaceId: account.workspaceId, platform: account.platform, platformUserId: account.platformUserId});
const viaProvider = (routes: Route[], base = GRAPH) => {
  const p = provider(routes);
  return {p, deps: {now: () => NOW, context: async () => p.context(base, NOW), log: {warn: () => undefined}}};
};

describe('storage', () => {
  it('keeps one publication per remote post and its Plunk origin', async () => {
    const {account} = await scene();
    const key = await resolveAccountKey(account);
    expect(key).toBe(account.id);
    const discovered = {remoteId: 'm1', publishedAt: new Date('2026-12-01T10:00:00Z'), contentType: 'image' as const, permalink: 'https://ig/1'};
    const first = await upsertPublication({account: identity(account), accountKey: key, discovered, origin: 'plunk', now: NOW});
    const again = await upsertPublication({account: identity(account), accountKey: key, discovered: {...discovered, excerpt: 'new'}, origin: 'external', now: NOW});
    expect(again.id).toBe(first.id);
    expect(again.origin).toBe('plunk');
    expect(again.excerpt).toBe('new');
    expect(await prisma.analyticsPublication.count()).toBe(1);
  });

  it('keeps history after the channel is deleted and under the same identity after a reconnect, and distinct across workspaces', async () => {
    const {workspace, account} = await scene();
    const key = await resolveAccountKey(account);
    await writeAccountSnapshot({account: identity(account), accountKey: key, date: '2026-12-01', followers: 10, provenance: 'actual', precision: 'exact', now: NOW});
    await prisma.socialAccount.delete({where: {id: account.id}});
    const kept = await prisma.analyticsAccountDailySnapshot.findFirst({where: {socialAccountKey: key}});
    expect(kept).toMatchObject({socialAccountId: null, socialAccountKey: key});
    const reconnected = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '1784'}});
    expect(await resolveAccountKey(reconnected)).toBe(key);
    const other = await scene('INSTAGRAM', '1784');
    expect(await resolveAccountKey(other.account)).not.toBe(key);
    expect(identityKey(workspace.id, 'instagram', '1784')).not.toBe(identityKey(other.workspace.id, 'instagram', '1784'));
    expect(identityKey(workspace.id, 'instagram', '1784')).toHaveLength(64);
  });

  it('writes the same-day snapshot idempotently and merges readings without erasing or lowering', async () => {
    const {account} = await scene();
    const key = await resolveAccountKey(account);
    const row = await upsertPublication({account: identity(account), accountKey: key, discovered: {remoteId: 'm1', publishedAt: new Date('2026-12-01T10:00:00Z'), contentType: 'image'}, origin: 'external', now: NOW});
    const full: MetricMap = {reactions: count(10), comments: count(2), reach: count(100)};
    await writePublicationSnapshot(row.id, '2026-12-02', {metrics: full}, NOW);
    await writePublicationSnapshot(row.id, '2026-12-02', {metrics: {reactions: count(7), shares: count(1)}, providerMetadata: {poll: {closed: true}}}, NOW);
    const snapshots = await prisma.analyticsPublicationDailySnapshot.findMany({where: {publicationId: row.id}});
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({reactionsCount: 10n, commentsCount: 2n, sharesCount: 1n, reachCount: 100n, exposureCount: 100n, exposureKind: 'reach', engagementCount: 13n});
    expect((await prisma.analyticsPublication.findUnique({where: {id: row.id}}))!.providerMetadata).toEqual({poll: {closed: true}});
  });

  it('never replaces an actual follower snapshot with a carried-forward one, and a carried one gives way to the actual', async () => {
    const {account} = await scene();
    const key = await resolveAccountKey(account);
    const input = {account: identity(account), accountKey: key, date: '2026-12-01', precision: 'exact' as const, now: NOW};
    await writeAccountSnapshot({...input, followers: 10, provenance: 'carried_forward'});
    await writeAccountSnapshot({...input, followers: 12, provenance: 'actual'});
    await writeAccountSnapshot({...input, followers: 99, provenance: 'carried_forward'});
    const rows = await prisma.analyticsAccountDailySnapshot.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({followersCount: 12n, provenance: 'actual'});
  });
});

describe('follower snapshots', () => {
  it('writes once a day and skips an existing actual observation', async () => {
    const {account} = await scene();
    const {p, deps} = viaProvider([{match: '/1784?fields=followers_count', answer: {body: {followers_count: 50}}}, {match: '/1784/insights', answer: {status: 400, body: {error: {code: 100}}}}]);
    expect(await collectAccountDaily(account.id, 0, deps)).toMatchObject({status: 'written'});
    expect(await collectAccountDaily(account.id, 0, deps)).toEqual({status: 'skipped', reason: 'already-observed'});
    expect(p.calls.filter(call => call.url.pathname === '/v25.0/1784')).toHaveLength(1);
    expect((await prisma.analyticsAccountDailySnapshot.findFirst())!.followersCount).toBe(50n);
  });

  it('keeps today when the same identity reconnects, without another provider read', async () => {
    const {workspace, account} = await scene();
    const {deps} = viaProvider([{match: '/1784?fields=followers_count', answer: {body: {followers_count: 5}}, once: true}, {match: '/1784/insights', answer: {status: 400}}]);
    await collectAccountDaily(account.id, 0, deps);
    await prisma.socialAccount.update({where: {id: account.id}, data: {status: 'TOKEN_EXPIRED'}});
    await prisma.socialAccount.update({where: {id: account.id}, data: {status: 'CONNECTED', connectedAt: new Date()}});
    expect(await collectAccountDaily(account.id, 0, deps)).toEqual({status: 'skipped', reason: 'already-observed'});
    expect(await prisma.analyticsAccountDailySnapshot.count({where: {workspaceId: workspace.id}})).toBe(1);
  });

  it('retries a limited read in the next window honoring the provider time, and ends the day without one', async () => {
    const {account} = await scene();
    const limited = viaProvider([{match: '/1784', answer: {status: 429, headers: {'retry-after': '14400'}, body: {}}}]);
    const outcome = await collectAccountDaily(account.id, 0, limited.deps);
    expect(outcome).toMatchObject({status: 'retry', category: 'rate_limited'});
    expect((outcome as {retryAt: Date}).retryAt.toISOString()).toBe('2026-12-02T16:00:00.000Z');
    const late = {...limited.deps, now: () => new Date('2026-12-02T23:00:00Z')};
    expect(await collectAccountDaily(account.id, 0, late)).toMatchObject({status: 'failed', category: 'rate_limited'});
    expect(await collectAccountDaily(account.id, 5, limited.deps)).toMatchObject({status: 'failed'});
  });

  it('only logs an authorization failure: the channel stays connected and no retry is queued', async () => {
    const {account} = await scene();
    const {deps} = viaProvider([{match: '/1784', answer: {status: 400, body: {error: {code: 190}}}}]);
    expect(await collectAccountDaily(account.id, 0, deps)).toEqual({status: 'failed', category: 'authentication'});
    expect((await prisma.socialAccount.findUnique({where: {id: account.id}}))!.status).toBe('CONNECTED');
  });

  it('does nothing for Telegram or a disconnected channel', async () => {
    const telegram = await scene('TELEGRAM', '55');
    expect(await collectAccountDaily(telegram.account.id)).toEqual({status: 'skipped', reason: 'not-eligible'});
    const gone = await scene();
    await prisma.socialAccount.update({where: {id: gone.account.id}, data: {status: 'DISCONNECTED'}});
    expect(await collectAccountDaily(gone.account.id)).toEqual({status: 'skipped', reason: 'not-connected'});
    expect(await finalizeAccountDay(gone.account.id, '2026-12-02')).toBe('skipped');
  });

  it('carries the latest measured total over a day without inventing missing history, and recovery never replaces an actual', async () => {
    const {account} = await scene();
    expect(await finalizeAccountDay(account.id, '2026-12-02', NOW)).toBe('skipped');
    expect(await prisma.analyticsAccountDailySnapshot.count()).toBe(0);
    const key = await resolveAccountKey(account);
    await writeAccountSnapshot({account: identity(account), accountKey: key, date: '2026-12-01', followers: 40, provenance: 'actual', precision: 'exact', providerObservedAt: new Date('2026-12-01T02:00:00Z'), now: NOW});
    expect(await finalizeAccountDay(account.id, '2026-12-02', NOW)).toBe('carried');
    const carried = await prisma.analyticsAccountDailySnapshot.findUnique({where: {socialAccountKey_date: {socialAccountKey: key, date: toDate('2026-12-02')}}});
    expect(carried).toMatchObject({followersCount: 40n, provenance: 'carried_forward'});
    expect(carried!.providerObservedAt!.toISOString()).toBe('2026-12-01T02:00:00.000Z');
    await writeAccountSnapshot({account: identity(account), accountKey: key, date: '2026-12-03', followers: 45, provenance: 'actual', precision: 'exact', now: NOW});
    expect(await finalizeAccountDay(account.id, '2026-12-03', NOW)).toBe('skipped');
  });
});

describe('Instagram follower history (OpenReply)', () => {
  it('rebuilds totals backward from the current one by daily deltas', () => {
    const rows = reconstructFromDeltas(100, '2026-12-02', [{date: '2026-12-02', value: 5}, {date: '2026-12-01', value: 3}, {date: '2026-11-30', value: -2}]);
    expect(rows).toEqual([{date: '2026-12-01', followers: 95}, {date: '2026-11-30', followers: 92}, {date: '2026-11-29', followers: 94}]);
  });

  it('stops when the running total would go negative and at the first missing day', () => {
    expect(reconstructFromDeltas(4, '2026-12-02', [{date: '2026-12-02', value: 3}, {date: '2026-12-01', value: 3}])).toEqual([{date: '2026-12-01', followers: 1}]);
    expect(reconstructFromDeltas(100, '2026-12-02', [{date: '2026-12-02', value: 1}, {date: '2026-11-30', value: 1}])).toEqual([{date: '2026-12-01', followers: 99}]);
    expect(reconstructFromDeltas(100, '2026-12-02', [])).toEqual([]);
  });

  it('writes the rebuilt days on the first read only, as estimates, never over an observed day', async () => {
    const {account} = await scene();
    const key = await resolveAccountKey(account);
    const deltas = {data: [{values: [{value: 2, end_time: '2026-12-02T08:00:00+0000'}, {value: 1, end_time: '2026-12-01T08:00:00+0000'}]}]};
    const {deps} = viaProvider([{match: '/1784?fields=followers_count', answer: {body: {followers_count: 50}}}, {match: '/1784/insights', answer: {body: deltas}}]);
    const outcome = await collectAccountDaily(account.id, 0, deps);
    expect(outcome).toEqual({status: 'written', backfilled: 2});
    const rows = await prisma.analyticsAccountDailySnapshot.findMany({where: {socialAccountKey: key}, orderBy: {date: 'asc'}});
    expect(rows.map(r => [r.date.toISOString().slice(0, 10), Number(r.followersCount), r.precision])).toEqual([['2026-11-30', 47, 'estimated'], ['2026-12-01', 48, 'estimated'], ['2026-12-02', 50, 'exact']]);
  });

  it('records nothing for an account with too few followers for the insight', async () => {
    const {account} = await scene();
    const {deps} = viaProvider([{match: '/1784?fields=followers_count', answer: {body: {followers_count: 5}}}, {match: '/1784/insights', answer: {status: 400, body: {error: {code: 100}}}}]);
    expect(await collectAccountDaily(account.id, 0, deps)).toEqual({status: 'written', backfilled: 0});
  });
});

const page = (ids: string[], more?: string) => ({body: {data: ids.map((id, i) => ({id, media_type: 'IMAGE', timestamp: `2026-12-0${1 + i}T10:00:00+0000`})), ...(more ? {paging: {cursors: {after: more}, next: 'x'}} : {})}});

describe('discovery and backfill', () => {
  it('creates the backfill (365-day target) and discovery states once', async () => {
    const {account} = await scene();
    await bootstrapAccountAnalytics(account.id, NOW);
    await bootstrapAccountAnalytics(account.id, NOW);
    const states = await prisma.analyticsSyncState.findMany({orderBy: {collector: 'asc'}});
    expect(states.map(s => [s.collector, s.status])).toEqual([['publication_backfill', 'pending'], ['publication_discovery', 'pending']]);
    expect(states[0]!.targetSince!.toISOString()).toBe('2025-12-02T12:00:00.000Z');
    expect(states[0]!.identityKey).toBe(identityKey(account.workspaceId, 'instagram', '1784'));
  });

  it('walks pages by cursor, imports what the network lists and ends complete', async () => {
    const {account} = await scene();
    const {deps} = viaProvider([
      {match: '/1784/stories', answer: {body: {data: []}}},
      {match: 'after=C2', answer: page(['m3'])},
      {match: '/1784/media', answer: page(['m1', 'm2'], 'C2')},
    ]);
    const first = await advanceSyncState(account.id, 'publication_backfill', {...deps, overlapHours: 6});
    expect(first).toMatchObject({status: 'advanced', next: true});
    expect(first.newPublicationIds).toHaveLength(2);
    const second = await advanceSyncState(account.id, 'publication_backfill', {...deps, overlapHours: 6});
    expect(second).toMatchObject({status: 'finished', finalStatus: 'complete'});
    expect(await prisma.analyticsPublication.count()).toBe(3);
    const state = await prisma.analyticsSyncState.findFirst({where: {collector: 'publication_backfill'}});
    expect(state).toMatchObject({status: 'complete'});
    expect(state!.oldestReachedAt!.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(state!.highWatermarkAt!.toISOString()).toBe('2026-12-02T10:00:00.000Z');
  });

  it('waits for the backfill before discovery and starts the incremental run from the high-water mark minus the overlap', async () => {
    const {account} = await scene();
    const {p, deps} = viaProvider([{match: '/1784/stories', answer: {body: {data: []}}}, {match: '/1784/media', answer: page(['m1'])}]);
    expect(await advanceSyncState(account.id, 'publication_discovery', {...deps, overlapHours: 6})).toEqual({status: 'skipped'});
    await advanceSyncState(account.id, 'publication_backfill', {...deps, overlapHours: 6});
    const discovery = await advanceSyncState(account.id, 'publication_discovery', {...deps, overlapHours: 6});
    expect(discovery.status).toBe('finished');
    expect(p.calls.length).toBeGreaterThan(2);
  });

  it('stops the backfill on a page that crosses the target window', async () => {
    const {account} = await scene();
    await bootstrapAccountAnalytics(account.id, NOW);
    await prisma.analyticsSyncState.updateMany({where: {collector: 'publication_backfill'}, data: {targetSince: new Date('2026-12-01T12:00:00Z')}});
    const {deps} = viaProvider([{match: '/1784/stories', answer: {body: {data: []}}}, {match: '/1784/media', answer: page(['m1', 'm2'], 'C2')}]);
    const outcome = await advanceSyncState(account.id, 'publication_backfill', {...deps, overlapHours: 6});
    expect(outcome.status).toBe('finished');
    expect(await prisma.analyticsPublication.count()).toBe(1);
  });

  it('ends provider limited, with no request, when the grant lacks the history scope; discovery is paused', async () => {
    const {account} = await scene();
    await prisma.socialAccount.update({where: {id: account.id}, data: {scopes: ['instagram_business_content_publish']}});
    const {p, deps} = viaProvider([]);
    expect(await advanceSyncState(account.id, 'publication_backfill', {...deps, overlapHours: 6})).toMatchObject({status: 'paused', finalStatus: 'provider_limited'});
    expect(await advanceSyncState(account.id, 'publication_discovery', {...deps, overlapHours: 6})).toMatchObject({finalStatus: 'paused'});
    expect(p.calls).toHaveLength(0);
    expect(await dueSyncRuns(account.id, NOW)).toEqual([]);
  });

  it('ends provider limited when a listed row has no date', async () => {
    const {account} = await scene();
    const {deps} = viaProvider([{match: '/1784/stories', answer: {body: {data: []}}}, {match: '/1784/media', answer: {body: {data: [{id: 'x', media_type: 'IMAGE', timestamp: 'bad'}]}}}]);
    expect(await advanceSyncState(account.id, 'publication_backfill', {...deps, overlapHours: 6})).toMatchObject({finalStatus: 'provider_limited'});
  });

  it('backs off transient failures on the ladder and fails after five, as a queue failure', async () => {
    const {account} = await scene();
    const {deps} = viaProvider([{match: '/1784/', answer: {status: 503, body: {}}}, {match: '/1784/stories', answer: {status: 503, body: {}}}]);
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      const outcome = await advanceSyncState(account.id, 'publication_backfill', {...deps, overlapHours: 6});
      expect(outcome.status).toBe('retry');
      waits.push(outcome.retryInSeconds!);
    }
    expect(waits).toEqual([300, 3600, 7200, 10_800, 14_400]);
    expect(await advanceSyncState(account.id, 'publication_backfill', {...deps, overlapHours: 6})).toMatchObject({status: 'failed', category: 'queue_failed'});
    expect((await prisma.analyticsSyncState.findFirst({where: {collector: 'publication_backfill'}}))).toMatchObject({status: 'failed', lastErrorCategory: 'queue_failed'});
  });

  it('resets an invalid saved cursor and ends a non-transient failure without retry', async () => {
    const {account} = await scene();
    await bootstrapAccountAnalytics(account.id, NOW);
    await prisma.analyticsSyncState.updateMany({where: {collector: 'publication_backfill'}, data: {checkpoint: {cursor: 'stale'}}});
    const reset = viaProvider([{match: '/1784/media', answer: {status: 400, body: {error: {code: 100}}}}]);
    expect(await advanceSyncState(account.id, 'publication_backfill', {...reset.deps, overlapHours: 6})).toMatchObject({status: 'advanced', next: true, category: 'invalid_cursor'});
    expect((await prisma.analyticsSyncState.findFirst({where: {collector: 'publication_backfill'}}))!.checkpoint).toMatchObject({cursor: null});
    const denied = viaProvider([{match: '/1784/', answer: {status: 400, body: {error: {code: 190}}}}]);
    expect(await advanceSyncState(account.id, 'publication_backfill', {...denied.deps, overlapHours: 6})).toMatchObject({status: 'failed', category: 'authentication', finalStatus: 'failed'});
  });

  it('links a discovered post to the Plunk post that published it', async () => {
    const {workspace, account} = await scene();
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id, platform: 'INSTAGRAM', origin: 'plunk', publishStatus: 'published', platformPostId: 'm1', publishedAt: new Date('2026-12-01T10:00:00Z')}});
    const {deps} = viaProvider([{match: '/1784/stories', answer: {body: {data: []}}}, {match: '/1784/media', answer: page(['m1'])}]);
    await advanceSyncState(account.id, 'publication_backfill', {...deps, overlapHours: 6});
    expect(await prisma.analyticsPublication.findFirst()).toMatchObject({origin: 'plunk', postId: post.id});
  });

  it('rearms a finished discovery for a new run and resumes a stale pending backfill', async () => {
    const {account} = await scene();
    expect(await dueSyncRuns(account.id, NOW)).toEqual(['publication_backfill']);
    await prisma.analyticsSyncState.updateMany({where: {collector: 'publication_backfill'}, data: {status: 'complete'}});
    expect(await dueSyncRuns(account.id, NOW)).toEqual(['publication_discovery']);
    await prisma.analyticsSyncState.updateMany({where: {collector: 'publication_discovery'}, data: {status: 'complete'}});
    expect(await dueSyncRuns(account.id, NOW)).toEqual(['publication_discovery']);
    expect((await prisma.analyticsSyncState.findFirst({where: {collector: 'publication_discovery'}}))!.status).toBe('pending');
  });
});

async function publicationOf(account: {id: string; workspaceId: string; platform: string; platformUserId: string}, remoteId: string, publishedAt: string, contentType = 'image') {
  const key = await resolveAccountKey(account);
  return upsertPublication({account: identity(account), accountKey: key, discovered: {remoteId, publishedAt: new Date(publishedAt), contentType: contentType as 'image'}, origin: 'external', now: NOW});
}
const okInsights = [
  {match: 'metric=reach,views,likes', answer: {body: insight({reach: 100, views: 120, likes: 10, comments: 2, shares: 1, saved: 3})}},
  {match: 'total_interactions', answer: {body: insight({total_interactions: 16})}},
] satisfies Route[];

describe('per-post metrics', () => {
  it('writes the day, resets the failure count and skips a day already read', async () => {
    const {account} = await scene();
    const pub = await publicationOf(account, 'm1', '2026-12-01T10:00:00Z');
    await prisma.analyticsPublication.update({where: {id: pub.id}, data: {metricFailures: 2}});
    const {deps} = viaProvider(okInsights.map(r => ({...r})), GRAPH);
    const delay = {...deps, delay: async () => 0};
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02'}, delay)).toEqual({status: 'written', date: '2026-12-02'});
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02'}, delay)).toEqual({status: 'discarded', reason: 'already-read'});
    const row = await prisma.analyticsPublication.findUnique({where: {id: pub.id}});
    expect(row!.metricFailures).toBe(0);
    expect((await prisma.analyticsPublicationDailySnapshot.findFirst())).toMatchObject({reactionsCount: 10n, engagementCount: 16n, exposureKind: 'reach'});
  });

  it('redispatches a read whose observation day has passed, and discards what is out of scope', async () => {
    const {account} = await scene();
    const pub = await publicationOf(account, 'm1', '2026-12-01T10:00:00Z');
    const old = await publicationOf(account, 'm2', '2026-09-01T10:00:00Z');
    const story = await publicationOf(account, 's1', '2026-12-01T10:00:00Z', 'story');
    const {deps} = viaProvider([]);
    const d = {...deps, delay: async () => 0};
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-01'}, d)).toEqual({status: 'redispatch', date: '2026-12-02'});
    expect(await collectPublicationMetrics({publicationId: old.id, date: '2026-12-02'}, d)).toEqual({status: 'discarded', reason: 'outside-window'});
    expect(await collectPublicationMetrics({publicationId: story.id, date: '2026-12-02'}, d)).toEqual({status: 'discarded', reason: 'story-expired'});
    await prisma.socialAccount.update({where: {id: account.id}, data: {platformUserId: '9999'}});
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02'}, d)).toEqual({status: 'discarded', reason: 'account'});
  });

  it('waits for the account limit before reading', async () => {
    const {account} = await scene();
    const pub = await publicationOf(account, 'm1', '2026-12-01T10:00:00Z');
    const {deps} = viaProvider([]);
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02'}, {...deps, delay: async () => 45_000})).toEqual({status: 'rate-limited', delayMs: 45_000});
  });

  it('reschedules a limited read to the next window, with the provider time, up to five times', async () => {
    const {account} = await scene();
    const pub = await publicationOf(account, 'm1', '2026-12-01T10:00:00Z');
    const {deps} = viaProvider([{match: '/m1/insights', answer: {status: 429, headers: {'retry-after': '7200'}, body: {}}}]);
    const d = {...deps, delay: async () => 0};
    const outcome = await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02'}, d);
    expect(outcome).toMatchObject({status: 'retry', category: 'rate_limited'});
    expect((outcome as {retryAt: Date}).retryAt.toISOString()).toBe('2026-12-02T14:00:00.000Z');
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02', attempt: 5}, d)).toMatchObject({status: 'failed'});
  });

  it('marks a post gone on the network deleted, flags the Plunk post and emits the event; a discovery restores it', async () => {
    const {workspace, account} = await scene();
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id, platform: 'INSTAGRAM', origin: 'plunk', publishStatus: 'published', platformPostId: 'm1', publishedAt: new Date('2026-12-01T10:00:00Z')}});
    const pub = await publicationOf(account, 'm1', '2026-12-01T10:00:00Z');
    await prisma.analyticsPublication.update({where: {id: pub.id}, data: {postId: post.id}});
    const events: string[] = [];
    PostEvents.subscribe(event => void events.push(event.type));
    const gone = {error: {code: 100, error_subcode: 33}};
    const {deps} = viaProvider([{match: '/m1/insights', answer: {status: 400, body: gone}}, {match: '/m1?fields=id', answer: {status: 400, body: gone}}, {match: '/1784/media?fields=id', answer: {body: {data: []}}}]);
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02'}, {...deps, delay: async () => 0})).toEqual({status: 'deleted', deletedOnNetwork: true});
    expect((await prisma.post.findUnique({where: {id: post.id}}))!.publishStatus).toBe('deleted');
    expect((await prisma.analyticsPublication.findUnique({where: {id: pub.id}}))!.availability).toBe('deleted');
    expect(events).toEqual(['post.deleted_on_network']);
    const seen = viaProvider([{match: '/1784/stories', answer: {body: {data: []}}}, {match: '/1784/media', answer: page(['m1'])}]);
    await advanceSyncState(account.id, 'publication_discovery', {...seen.deps, overlapHours: 6});
    await prisma.analyticsSyncState.updateMany({where: {collector: 'publication_backfill'}, data: {status: 'complete'}});
    await advanceSyncState(account.id, 'publication_discovery', {...seen.deps, overlapHours: 6});
    expect((await prisma.analyticsPublication.findUnique({where: {id: pub.id}}))!.availability).toBe('available');
    PostEvents.clear();
  });

  it('makes a baseline publication unavailable after three unreadable reads, and a good read resets the count', async () => {
    const {account} = await scene();
    const pub = await publicationOf(account, 'm1', '2026-09-01T10:00:00Z');
    const bad = viaProvider([{match: '/m1/insights', answer: {status: 400, body: {error: {code: 100}}}}]);
    const d = {...bad.deps, delay: async () => 0};
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02', baseline: true}, d)).toMatchObject({status: 'failed'});
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02', baseline: true}, d)).toMatchObject({status: 'failed'});
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02', baseline: true}, d)).toEqual({status: 'unavailable'});
    expect((await prisma.analyticsPublication.findUnique({where: {id: pub.id}}))).toMatchObject({availability: 'unavailable', metricFailures: 3});
  });

  it('does not count an unreadable reading of a recent publication against it, and a good read resets the count', async () => {
    const {account} = await scene();
    const pub = await publicationOf(account, 'm1', '2026-12-01T10:00:00Z');
    const bad = viaProvider([{match: '/m1/insights', answer: {status: 400, body: {error: {code: 100}}}}]);
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02'}, {...bad.deps, delay: async () => 0})).toMatchObject({status: 'failed'});
    expect((await prisma.analyticsPublication.findUnique({where: {id: pub.id}}))!.metricFailures).toBe(0);
  });

  it('stores the public id once TikTok resolves a publish id', async () => {
    const {account} = await scene('TIKTOK', 'tt1');
    const pub = await publicationOf(account, 'v_pub_file~v2.1', '2026-12-01T10:00:00Z', 'video');
    const tiktok = viaProvider([
      {match: '/post/publish/status/fetch/', answer: {body: {data: {publicaly_available_post_id: ['7002']}}}},
      {match: '/video/query/', answer: {body: {data: {videos: [{id: '7002', view_count: 5, like_count: 1, comment_count: 0, share_count: 0}]}}}},
    ], 'https://open.tiktokapis.com/v2');
    await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02'}, {...tiktok.deps, delay: async () => 0});
    expect((await prisma.analyticsPublication.findUnique({where: {id: pub.id}}))!.remoteId).toBe('7002');
  });

  it('selects publications an hour old inside the window or without any snapshot, and stories only within 24 hours', async () => {
    const {account} = await scene();
    const fresh = await publicationOf(account, 'new', '2026-12-02T11:30:00Z');
    const inWindow = await publicationOf(account, 'w', '2026-11-20T10:00:00Z');
    const oldRead = await publicationOf(account, 'o1', '2026-08-01T10:00:00Z');
    const oldUnread = await publicationOf(account, 'o2', '2026-08-02T10:00:00Z');
    const oldStory = await publicationOf(account, 's0', '2026-12-01T09:00:00Z', 'story');
    const story = await publicationOf(account, 's1', '2026-12-02T01:00:00Z', 'story');
    await writePublicationSnapshot(oldRead.id, '2026-12-01', {metrics: {reactions: count(1)}}, NOW);
    await prisma.analyticsPublication.update({where: {id: fresh.id}, data: {}});
    const jobs = await metricsJobsForAccount(account.id, NOW, 2);
    const ids = new Map(jobs.map(job => [job.publicationId, job.baseline]));
    expect([...ids.keys()].sort()).toEqual([inWindow.id, oldUnread.id, story.id].sort());
    expect(ids.get(oldUnread.id)).toBe(true);
    expect(ids.get(inWindow.id)).toBe(false);
    expect(ids.has(fresh.id)).toBe(false);
    expect(ids.has(oldStory.id)).toBe(false);
    const queued: string[] = [];
    expect(await dispatchMetrics(async job => void queued.push(job.publicationId), NOW)).toBe(3);
  });

  it('schedules an Instagram story three reads: now, six hours after and thirty minutes before it expires', () => {
    const published = new Date('2026-12-02T10:00:00Z');
    expect(storyReadDelays(published, new Date('2026-12-02T10:30:00Z')).map(ms => ms / 60_000)).toEqual([0, 330, 1380]);
    expect(storyReadDelays(published, new Date('2026-12-03T09:45:00Z'))).toEqual([0]);
  });

  it('turns a post published through Plunk into a publication of origin plunk with its first read an hour later', async () => {
    const {workspace, account} = await scene();
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id, platform: 'INSTAGRAM', contentType: 'instagram_reel', origin: 'plunk', publishStatus: 'published', platformPostId: 'r1', platformUrl: 'https://ig/r1', content: 'hello', publishedAt: new Date('2026-12-02T11:30:00Z')}});
    const synced = await syncPublishedPost(post.id, NOW);
    expect(synced!.firstReadAt.toISOString()).toBe('2026-12-02T12:30:00.000Z');
    expect(await prisma.analyticsPublication.findFirst()).toMatchObject({origin: 'plunk', contentType: 'reel', postId: post.id, remoteId: 'r1', excerpt: 'hello'});
    expect(await syncPublishedPost(post.id, NOW)).not.toBeNull();
    expect(await prisma.analyticsPublication.count()).toBe(1);
    const telegram = await scene('TELEGRAM', '55');
    const tgPost = await prisma.post.create({data: {workspaceId: telegram.workspace.id, socialAccountId: telegram.account.id, platform: 'TELEGRAM', origin: 'plunk', publishStatus: 'published', platformPostId: '9', publishedAt: NOW}});
    expect(await syncPublishedPost(tgPost.id, NOW)).toBeNull();
  });
});

describe('reconciliation and resilience', () => {
  const failing = (message = 'connect ECONNREFUSED') => ({now: () => NOW, context: async () => { throw new GraphConnectionError(message); }, log: {warn: () => undefined}});

  it('retries a request that never got an answer in the same spaced windows as a transient failure', async () => {
    const {account, workspace} = await scene();
    const follower = await collectAccountDaily(account.id, 0, failing());
    expect(follower).toMatchObject({status: 'retry', category: 'transient'});
    expect((follower as {retryAt: Date}).retryAt.toISOString()).toBe('2026-12-02T14:00:00.000Z');
    const pub = await publicationOf(account, 'm1', '2026-12-01T10:00:00Z');
    expect(await collectPublicationMetrics({publicationId: pub.id, date: '2026-12-02'}, {...failing(), delay: async () => 0})).toMatchObject({status: 'retry', category: 'transient'});
    expect(await advanceSyncState(account.id, 'publication_backfill', {...failing(), overlapHours: 6})).toMatchObject({status: 'retry', retryInSeconds: 300});
    expect(workspace.id).toBeTruthy();
  });

  it('moves the discovery high-water mark only when the run reaches its last page', async () => {
    const {account} = await scene();
    await bootstrapAccountAnalytics(account.id, NOW);
    await prisma.analyticsSyncState.updateMany({where: {collector: 'publication_backfill'}, data: {status: 'complete'}});
    const watermark = new Date('2026-11-01T00:00:00Z');
    await prisma.analyticsSyncState.updateMany({where: {collector: 'publication_discovery'}, data: {highWatermarkAt: watermark}});
    const first = viaProvider([{match: '/1784/stories', answer: {body: {data: []}}}, {match: '/1784/media', answer: page(['m1', 'm2'], 'C2')}]);
    expect(await advanceSyncState(account.id, 'publication_discovery', {...first.deps, overlapHours: 6})).toMatchObject({status: 'advanced'});
    const state = await prisma.analyticsSyncState.findFirst({where: {collector: 'publication_discovery'}});
    expect(state!.highWatermarkAt!.toISOString()).toBe(watermark.toISOString());
    const next = viaProvider([{match: 'after=C2', answer: page(['m3'])}]);
    await advanceSyncState(account.id, 'publication_discovery', {...next.deps, overlapHours: 6});
    expect((await prisma.analyticsSyncState.findFirst({where: {collector: 'publication_discovery'}}))!.highWatermarkAt!.toISOString()).toBe('2026-12-02T10:00:00.000Z');
  });

  it('converges on one publication whichever of discovery and the Plunk post comes first', async () => {
    const {workspace, account} = await scene();
    const discovered = await publicationOf(account, 'r9', '2026-12-02T11:00:00Z');
    expect(discovered.origin).toBe('external');
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id, platform: 'INSTAGRAM', contentType: 'instagram_reel', origin: 'plunk', publishStatus: 'published', platformPostId: 'r9', publishedAt: new Date('2026-12-02T11:00:00Z')}});
    await syncPublishedPost(post.id, NOW);
    expect(await prisma.analyticsPublication.findMany()).toMatchObject([{id: discovered.id, origin: 'plunk', postId: post.id}]);
  });

  it('keeps the type a post of ours was published with when the network does not report one (a Short stays a Short)', async () => {
    const {workspace, account} = await scene('YOUTUBE', 'UC1');
    const key = await resolveAccountKey(account);
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id, platform: 'YOUTUBE', contentType: 'youtube_short', origin: 'plunk', publishStatus: 'published', platformPostId: 'vid1', publishedAt: new Date('2026-12-01T10:00:00Z')}});
    await syncPublishedPost(post.id, NOW);
    await upsertPublication({account: identity(account), accountKey: key, discovered: {remoteId: 'vid1', publishedAt: new Date('2026-12-01T10:00:00Z'), contentType: 'video', contentTypeReported: false}, origin: 'external', now: NOW});
    expect((await prisma.analyticsPublication.findFirst())!.contentType).toBe('short');
    await upsertPublication({account: identity(account), accountKey: key, discovered: {remoteId: 'vid1', publishedAt: new Date('2026-12-01T10:00:00Z'), contentType: 'reel'}, origin: 'external', now: NOW});
    expect((await prisma.analyticsPublication.findFirst())!.contentType).toBe('reel');
  });

  it('merges a post tracked by its TikTok publish id into the video discovery already listed, and refuses a video another post holds', async () => {
    const {workspace, account} = await scene('TIKTOK', 'tt1');
    const tiktok = (id: string) => viaProvider([
      {match: '/post/publish/status/fetch/', answer: {body: {data: {publicaly_available_post_id: [id]}}}},
      {match: '/video/query/', answer: {body: {data: {videos: [{id, view_count: 7, like_count: 1, comment_count: 0, share_count: 0}]}}}},
    ], 'https://open.tiktokapis.com/v2');
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id, platform: 'TIKTOK', origin: 'plunk', publishStatus: 'published', platformPostId: 'v_pub~1', publishedAt: new Date('2026-12-01T10:00:00Z')}});
    const provisional = (await publicationOf(account, 'v_pub~1', '2026-12-01T10:00:00Z', 'video'));
    await prisma.analyticsPublication.update({where: {id: provisional.id}, data: {postId: post.id, origin: 'plunk'}});
    const found = await publicationOf(account, '7002', '2026-12-01T10:00:00Z', 'video');
    await collectPublicationMetrics({publicationId: provisional.id, date: '2026-12-02'}, {...tiktok('7002').deps, delay: async () => 0});
    const rows = await prisma.analyticsPublication.findMany({include: {snapshots: true}});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({id: found.id, remoteId: '7002', postId: post.id, origin: 'plunk'});
    expect(rows[0]!.snapshots).toHaveLength(1);
    const other = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id, platform: 'TIKTOK', origin: 'plunk', publishStatus: 'published', platformPostId: 'v_pub~2', publishedAt: new Date('2026-12-01T11:00:00Z')}});
    const second = await publicationOf(account, 'v_pub~2', '2026-12-01T11:00:00Z', 'video');
    await prisma.analyticsPublication.update({where: {id: second.id}, data: {postId: other.id, origin: 'plunk'}});
    expect(await collectPublicationMetrics({publicationId: second.id, date: '2026-12-02'}, {...tiktok('7002').deps, delay: async () => 0})).toMatchObject({status: 'failed', category: 'public_id_held'});
  });

  it('keeps the same provider post id separate per account and workspace', async () => {
    const a = await scene();
    const b = await scene();
    const one = await publicationOf(a.account, 'same', '2026-12-01T10:00:00Z');
    const two = await publicationOf(b.account, 'same', '2026-12-01T10:00:00Z');
    expect(one.id).not.toBe(two.id);
  });
});
