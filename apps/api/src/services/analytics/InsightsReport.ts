/**
 * The results the screens, the API and the exports read (TryPost `BuildWorkspaceAnalyticsReport`, `BuildChannelInsights`,
 * `BuildChannelMetricSeries`, `BuildFollowerAnalyticsReport`, `ListAvailableChannelMetrics`, `ListChannelPublicationPerformance`,
 * `BuildPostingActivity`, `BuildPostingStreak`, `ReadPublicationAnalytics`; `INV-M 5, 6`). Aggregations run in the database, reports
 * are cached in Redis for `ANALYTICS_REPORT_CACHE_SECONDS`, and lists are bounded (50 ranked posts, a 365-day activity grid).
 */
import {
  type ChannelInsights,
  type ChannelMetric,
  type ChannelPublicationsPage,
  type ChannelSeriesPoint,
  type InsightsFigure,
  type InsightsPerformanceRow,
  type InsightsPostRow,
  type InsightsRangeDto,
  type InsightsSyncStatus,
  PERFORMANCE_METRICS,
  type PostingActivityDto,
  type PublicationAnalytics,
  type WorkspaceInsightsReport,
} from '@plunk/types';
import {Prisma} from '@plunk/db';

import {ANALYTICS_REPORT_CACHE_SECONDS} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {redis} from '../../database/redis.js';
import {ChannelPermissions} from '../social/ChannelPermissions.js';
import {resolveAccountKey} from './AnalyticsStorage.js';
import {isIncludedInAnalytics} from './CollectorRegistry.js';
import {addDays, bucketIndex, bucketsFor, channelResolution, DateRange, installationTimeZone, isDateString, localDate, type RangeInput, resolutionOf, resolveRange, startOfLocalDay} from './InsightsRange.js';
import {
  type AccountTotalsRow,
  channelDaySums,
  finalizeTotals,
  type PublicationFilter,
  type PublicationRow,
  postsByDay,
  RANK_SORTS,
  type RankSort,
  rankedPublications,
  recentAvailability,
  sumTotals,
  topPublications,
  totalsByAccount,
} from './InsightsQueries.js';
import {METRICS_WINDOW_DAYS} from './SyncCadence.js';
import {engagementRate, metricChange} from './metrics.js';

export interface ReportOptions extends RangeInput {
  /** Channel (social account) ids; empty or unset means every channel with results. */
  channels?: string[];
  labels?: string[];
  untagged?: boolean;
  contentTypes?: string[];
  /** The viewer's zone (browser); else the workspace's; else UTC. */
  timeZone?: string | null;
  /** 0 Sunday .. 6 Saturday: weekly buckets end the day before. */
  weekStartsOn?: number;
  now?: Date;
  fresh?: boolean;
}

const ANALYTICS_PLATFORMS = ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST'];
const figure = (current: number | null, previous: number | null): InsightsFigure => ({current, previous, change: metricChange(current, previous)});
const absolute = (current: number | null, previous: number | null): InsightsFigure => ({current, previous, change: current === null || previous === null ? null : current - previous});

async function cached<T>(key: string, fresh: boolean | undefined, compute: () => Promise<T>): Promise<T> {
  if (ANALYTICS_REPORT_CACHE_SECONDS > 0 && !fresh) {
    const hit = await redis.get(key).catch(() => null);
    if (hit) return JSON.parse(hit) as T;
  }
  const value = await compute();
  if (ANALYTICS_REPORT_CACHE_SECONDS > 0) await redis.set(key, JSON.stringify(value), 'EX', ANALYTICS_REPORT_CACHE_SECONDS).catch(() => undefined);
  return value;
}

const cacheKey = (kind: string, workspaceId: string, parts: unknown) => `insights:${kind}:${workspaceId}:${JSON.stringify(parts)}`;

export async function dataBounds(workspaceId: string): Promise<{first: string | null; last: string | null}> {
  const [snapshots, publications] = await Promise.all([
    prisma.analyticsAccountDailySnapshot.aggregate({where: {workspaceId}, _min: {date: true}, _max: {date: true}}),
    prisma.analyticsPublication.aggregate({where: {workspaceId}, _min: {providerPublishedAt: true}, _max: {providerPublishedAt: true}}),
  ]);
  const dates = [snapshots._min.date, publications._min.providerPublishedAt].filter((d): d is Date => d !== null).map(d => d.toISOString().slice(0, 10));
  const lasts = [snapshots._max.date, publications._max.providerPublishedAt].filter((d): d is Date => d !== null).map(d => d.toISOString().slice(0, 10));
  return {first: dates.length ? dates.sort()[0]! : null, last: lasts.length ? lasts.sort().at(-1)! : null};
}

interface Scope {
  workspaceId: string;
  timeZone: string;
  now: Date;
  preset: InsightsRangeDto['preset'];
  range: DateRange;
  previous: DateRange;
  filter: PublicationFilter;
  weekStartsOn: number;
  /** The selected channels (all when none was asked for), connected or not. */
  accounts: Array<{id: string; key: string; platform: string; platformUserId: string; username: string | null; displayName: string | null; avatarUrl: string | null; status: string; scopes: unknown; metaLogin: string; createdAt: Date}>;
  selected: boolean;
}

async function scopeOf(workspaceId: string, options: ReportOptions): Promise<Scope> {
  const timeZone = options.timeZone ?? installationTimeZone();
  const now = options.now ?? new Date();
  const {preset, range} = resolveRange(options, timeZone, now, options.range === 'custom' ? await dataBounds(workspaceId) : undefined);
  const rows = await prisma.socialAccount.findMany({
    where: {workspaceId, platform: {in: ANALYTICS_PLATFORMS}, ...(options.channels && options.channels.length > 0 ? {id: {in: options.channels}} : {})},
    orderBy: [{platform: 'asc'}, {username: 'asc'}, {id: 'asc'}],
  });
  const accounts = await Promise.all(rows.map(async row => ({id: row.id, key: await resolveAccountKey(row), platform: row.platform, platformUserId: row.platformUserId, username: row.username, displayName: row.displayName, avatarUrl: row.avatarUrl, status: row.status, scopes: row.scopes, metaLogin: row.metaLogin, createdAt: row.createdAt})));
  const selected = !!options.channels && options.channels.length > 0;
  return {
    workspaceId, timeZone, now, preset, range, previous: range.previous(), weekStartsOn: Math.min(6, Math.max(0, options.weekStartsOn ?? 0)), accounts, selected,
    filter: {accountKeys: selected ? accounts.map(a => a.key) : null, labelIds: options.labels, untagged: options.untagged, contentTypes: options.contentTypes},
  };
}

const rangeDto = (scope: Scope): InsightsRangeDto => ({preset: scope.preset, start: scope.range.start, end: scope.range.end, previousStart: scope.previous.start, previousEnd: scope.previous.end, timeZone: scope.timeZone});

async function syncStatus(workspaceId: string, accountIds?: string[]): Promise<InsightsSyncStatus> {
  const states = await prisma.analyticsSyncState.findMany({where: {workspaceId, ...(accountIds ? {socialAccountId: {in: accountIds}} : {})}, select: {collector: true, status: true, lastSuccessAt: true}});
  const backfilling = states.filter(s => s.collector === 'publication_backfill' && (s.status === 'pending' || s.status === 'running'));
  const times = states.map(s => s.lastSuccessAt).filter((t): t is Date => t !== null);
  return {
    status: backfilling.some(s => s.status === 'running') ? 'running' : backfilling.length > 0 ? 'pending' : 'idle',
    lastSuccessAt: times.length ? new Date(Math.max(...times.map(t => t.getTime()))).toISOString() : null,
    metricsDays: METRICS_WINDOW_DAYS,
  };
}

// Followers ------------------------------------------------------------------------------------------------------------------------

interface FollowerPoint {
  key: string;
  date: string;
  followers: number;
}

async function snapshotPoints(workspaceId: string, keys: string[] | null, from: string | null, through: string, order: 'first' | 'last'): Promise<FollowerPoint[]> {
  const filter = keys ? Prisma.sql`AND "socialAccountKey" = ANY(${keys}::text[])` : Prisma.empty;
  const lower = from ? Prisma.sql`AND date >= ${new Date(`${from}T00:00:00Z`)}` : Prisma.empty;
  const rows = await prisma.$queryRaw<Array<{key: string; d: string; f: number}>>(Prisma.sql`
    SELECT DISTINCT ON ("socialAccountKey") "socialAccountKey" AS key, to_char(date, 'YYYY-MM-DD') AS d, "followersCount"::float8 AS f
    FROM analytics_account_daily_snapshots
    WHERE "workspaceId" = ${workspaceId} AND date <= ${new Date(`${through}T00:00:00Z`)} AND "followersCount" IS NOT NULL ${lower} ${filter}
    ORDER BY "socialAccountKey", date ${order === 'first' ? Prisma.raw('ASC') : Prisma.raw('DESC')}`);
  return rows.map(row => ({key: row.key, date: row.d, followers: row.f}));
}

/** Net follower change of each account: the last value in the period minus the last before it (or the first in it); one observation has none. */
function nets(last: FollowerPoint[], before: FollowerPoint[], first: FollowerPoint[]): Map<string, number> {
  const out = new Map<string, number>();
  const beforeBy = new Map(before.map(p => [p.key, p]));
  const firstBy = new Map(first.map(p => [p.key, p]));
  for (const point of last) {
    const base = beforeBy.get(point.key) ?? firstBy.get(point.key);
    if (!base || (base.key === point.key && base.date === point.date && !beforeBy.has(point.key))) continue;
    out.set(point.key, point.followers - base.followers);
  }
  return out;
}

export async function followerFigures(scope: Scope) {
  const keys = scope.filter.accountKeys ?? null;
  const read = async (range: DateRange) => {
    const through = range.observedThrough;
    const [last, first, before] = await Promise.all([
      snapshotPoints(scope.workspaceId, keys, range.start, through, 'last'),
      snapshotPoints(scope.workspaceId, keys, range.start, through, 'first'),
      snapshotPoints(scope.workspaceId, keys, null, addDays(range.start, -1), 'last'),
    ]);
    const connected = scope.accounts.filter(a => a.status === 'CONNECTED' && isIncludedInAnalytics(a.platform) && a.createdAt <= new Date(`${through}T23:59:59Z`));
    const seen = new Set(last.map(p => p.key));
    // The total is null when a connected account of the selection has no reading in the period.
    const total = last.length === 0 || connected.some(account => !seen.has(account.key)) ? null : last.reduce((sum, p) => sum + p.followers, 0);
    const netBy = nets(last, before, first);
    return {last, first, total, nets: netBy, net: netBy.size === 0 ? null : [...netBy.values()].reduce((a, b) => a + b, 0)};
  };
  const [current, previous] = await Promise.all([read(scope.range), read(scope.previous)]);
  return {current, previous};
}

/** Monthly growth of the follower total over 12 months including this one: `(close - previous close) / previous close`, null without a base. */
export async function followerGrowthRate(scope: Scope): Promise<Array<{month: string; rate: number | null}>> {
  const months: string[] = [];
  const endMonth = scope.range.end.slice(0, 7);
  let cursor = endMonth;
  for (let i = 0; i < 13; i++) {
    months.unshift(cursor);
    const [year, month] = cursor.split('-').map(Number) as [number, number];
    cursor = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
  }
  const keys = scope.filter.accountKeys ?? null;
  const filter = keys ? Prisma.sql`AND "socialAccountKey" = ANY(${keys}::text[])` : Prisma.empty;
  const rows = await prisma.$queryRaw<Array<{key: string; m: string; f: number}>>(Prisma.sql`
    SELECT DISTINCT ON ("socialAccountKey", to_char(date, 'YYYY-MM')) "socialAccountKey" AS key, to_char(date, 'YYYY-MM') AS m, "followersCount"::float8 AS f
    FROM analytics_account_daily_snapshots
    WHERE "workspaceId" = ${scope.workspaceId} AND date >= ${new Date(`${months[0]}-01T00:00:00Z`)} AND date <= ${new Date(`${scope.range.observedThrough}T00:00:00Z`)} AND "followersCount" IS NOT NULL ${filter}
    ORDER BY "socialAccountKey", to_char(date, 'YYYY-MM'), date DESC`);
  // The close of a month is the last known value of every account up to it.
  const closes = months.map((_, index) => {
    const latest = new Map<string, number>();
    for (const row of rows.filter(r => r.m <= months[index]!).sort((a, b) => a.m.localeCompare(b.m))) latest.set(row.key, row.f);
    return latest.size === 0 ? null : [...latest.values()].reduce((a, b) => a + b, 0);
  });
  return months.slice(1).map((month, i) => {
    const base = closes[i];
    const close = closes[i + 1];
    return {month, rate: base === null || base === undefined || close === null || close === undefined || base === 0 ? null : Math.round(((close - base) / base) * 10000) / 100};
  });
}

// Workspace report ------------------------------------------------------------------------------------------------------------------

const refOf = (key: string, row: {platform: string; name: string | null; username: string | null; avatarUrl: string | null}) => ({key, platform: row.platform, name: row.name, username: row.username, avatarUrl: row.avatarUrl});

const thumbnail = (preview: unknown): string | null => {
  const meta = preview !== null && typeof preview === 'object' ? (preview as Record<string, unknown>) : {};
  const value = meta.thumbnail_url ?? meta.media_url;
  return typeof value === 'string' ? value : null;
};

export const postRowOf = (row: PublicationRow): InsightsPostRow => ({
  id: row.id,
  postId: row.postId,
  accountKey: row.socialAccountKey,
  platform: row.platform,
  name: row.accountDisplayName,
  username: row.accountUsername,
  avatarUrl: row.accountAvatarUrl,
  origin: row.origin,
  contentType: row.contentType,
  availability: row.availability,
  publishedAt: new Date(row.providerPublishedAt).toISOString(),
  // A deleted post keeps no link; the rows read here never are deleted.
  permalink: row.permalink,
  excerpt: row.excerpt,
  thumbnailUrl: thumbnail(row.previewMetadata),
  reactions: row.reactionsCount,
  comments: row.commentsCount,
  views: row.viewsCount,
  impressions: row.impressionsCount,
  reach: row.reachCount,
  shares: row.sharesCount,
  saves: row.savesCount,
  engagementRate: engagementRate(row.engagementCount, row.exposureCount),
  collectedAt: row.collectedAt ? new Date(row.collectedAt).toISOString() : null,
});

function performanceRows(rows: AccountTotalsRow[]): InsightsPerformanceRow[] {
  const previous = new Map(rows.filter(r => !r.current).map(r => [r.key, finalizeTotals(r.totals)]));
  const empty = finalizeTotals(sumTotals([]));
  return rows
    .filter(r => r.current)
    .map(row => {
      const totals = finalizeTotals(row.totals);
      const prior = previous.get(row.key) ?? empty;
      return {...refOf(row.key, row), metrics: Object.fromEntries(PERFORMANCE_METRICS.map(metric => [metric, figure(totals[metric], prior[metric])])) as InsightsPerformanceRow['metrics']};
    })
    .sort((a, b) => `${a.platform}|${a.username ?? ''}|${a.key}`.localeCompare(`${b.platform}|${b.username ?? ''}|${b.key}`));
}

export async function loadWorkspaceReport(workspaceId: string, options: ReportOptions = {}): Promise<WorkspaceInsightsReport> {
  const scope = await scopeOf(workspaceId, options);
  const keyParts = {range: scope.range.toJSON(), tz: scope.timeZone, today: localDate(scope.now, scope.timeZone), channels: options.channels ?? [], labels: options.labels ?? [], untagged: !!options.untagged, types: options.contentTypes ?? [], week: scope.weekStartsOn};
  return cached(cacheKey('workspace', workspaceId, keyParts), options.fresh, async () => {
    const currentStart = scope.range.startsAt;
    const currentEnd = scope.range.endsBefore;
    const rows = await totalsByAccount(workspaceId, scope.previous.startsAt, currentStart, currentEnd, scope.filter);
    const currentTotals = sumTotals(rows.filter(r => r.current).map(r => r.totals));
    const previousTotals = sumTotals(rows.filter(r => !r.current).map(r => r.totals));
    const now = finalizeTotals(currentTotals);
    const before = finalizeTotals(previousTotals);
    const followers = await followerFigures(scope);

    const buckets = bucketsFor(scope.range, scope.weekStartsOn);
    const index = bucketIndex(buckets);
    const accounts = rows.filter(r => r.current);
    const counts = await postsByDay(workspaceId, currentStart, currentEnd, scope.timeZone, scope.filter);
    const postBuckets = buckets.map(bucket => ({start: bucket.start, end: bucket.end, total: 0, accounts: Object.fromEntries(accounts.map(a => [a.key, 0])) as Record<string, number>}));
    for (const entry of counts) {
      const target = postBuckets[index.get(entry.date) ?? -1];
      if (!target) continue;
      target.accounts[entry.key] = (target.accounts[entry.key] ?? 0) + entry.count;
      target.total += entry.count;
    }

    const [topReactions, topComments, growthRate, sync] = await Promise.all([
      topPublications(workspaceId, currentStart, currentEnd, 'reactionsCount', scope.filter),
      topPublications(workspaceId, currentStart, currentEnd, 'commentsCount', scope.filter),
      followerGrowthRate(scope),
      syncStatus(workspaceId),
    ]);

    const followerRows = scope.accounts.filter(a => followers.current.last.some(p => p.key === a.key) || a.status === 'CONNECTED').map(account => {
      const last = followers.current.last.find(p => p.key === account.key);
      const first = followers.current.first.find(p => p.key === account.key);
      return {key: account.key, platform: account.platform, name: account.displayName, username: account.username, avatarUrl: account.avatarUrl, followers: last?.followers ?? null, growth: last && first ? last.followers - first.followers : null, net: followers.current.nets.get(account.key) ?? null};
    });

    return {
      range: rangeDto(scope),
      summary: [
        {key: 'posts', figure: figure(now.posts, before.posts)},
        {key: 'followers', figure: absolute(followers.current.total, followers.previous.total)},
        {key: 'reactions', figure: figure(now.reactions, before.reactions)},
        {key: 'comments', figure: figure(now.comments, before.comments)},
        {key: 'engagement_rate', figure: figure(now.engagement_rate, before.engagement_rate)},
      ],
      followers: {currentTotal: followers.current.total, previousTotal: followers.previous.total, currentNet: followers.current.net, previousNet: followers.previous.net, accounts: followerRows, growthRate},
      posts: {resolution: resolutionOf(scope.range), total: currentTotals.posts, accounts: accounts.map(a => ({...refOf(a.key, a), count: a.totals.posts})), buckets: postBuckets},
      topPosts: {reactions: topReactions.map(postRowOf), comments: topComments.map(postRowOf)},
      performance: performanceRows(rows),
      channels: scope.accounts.map(a => ({id: a.id, key: a.key, platform: a.platform, name: a.displayName, username: a.username, avatarUrl: a.avatarUrl, status: a.status, supported: isIncludedInAnalytics(a.platform)})),
      labels: (await prisma.workspaceLabel.findMany({where: {workspaceId, deletedAt: null}, orderBy: {name: 'asc'}, select: {id: true, name: true, color: true}})),
      sync,
    };
  });
}

// Channel insights -----------------------------------------------------------------------------------------------------------------

const MISSING_COPY: Record<'followers' | 'post_insights' | 'post_history', {message: string; memberMessage: string}> = {
  followers: {message: "To show this channel's followers, reconnect it and allow Plunk to read them on {network}.", memberMessage: "To show this channel's followers, a workspace admin needs to reconnect it."},
  post_insights: {message: "To show this channel's insights, reconnect it and allow Plunk to read insights on {network}.", memberMessage: "To show this channel's insights, a workspace admin needs to reconnect it."},
  post_history: {message: "To import this channel's posts, reconnect it and allow Plunk to read its post history on {network}.", memberMessage: "To import this channel's posts, a workspace admin needs to reconnect it."},
};

async function channelScope(workspaceId: string, accountId: string, options: ReportOptions): Promise<Scope | null> {
  const scope = await scopeOf(workspaceId, {...options, channels: [accountId]});
  return scope.accounts.length === 1 ? scope : null;
}

/** The metrics offered for one channel: the ones some post has a value for (`ListAvailableChannelMetrics`). */
export async function availableMetrics(scope: Scope, account: Scope['accounts'][number], totals: ReturnType<typeof finalizeTotals>, followerCount: number): Promise<ChannelMetric[]> {
  const optional = await recentAvailability(scope.workspaceId, account.key);
  const out: ChannelMetric[] = ['posts'];
  if (followerCount >= 1) out.push('followers');
  if (followerCount >= 2) out.push('net_followers');
  for (const metric of ['reactions', 'comments', 'engagement_rate', 'impressions', 'views', 'shares', 'saves', 'reach', 'watch_time_minutes', 'average_watch_time_seconds'] as const) if (totals[metric] !== null) out.push(metric);
  if (optional.clicks) out.push('clicks');
  if (optional.reposts) out.push('reposts');
  if (optional.quotes) out.push('quotes');
  if (optional.follows && account.platform === 'INSTAGRAM') out.push('follows_gained');
  if (optional.profile_visits) out.push('profile_visits');
  return out;
}

export async function loadChannelInsights(workspaceId: string, accountId: string, options: ReportOptions = {}): Promise<ChannelInsights | null> {
  const scope = await channelScope(workspaceId, accountId, options);
  if (!scope) return null;
  const account = scope.accounts[0]!;
  const ref = {key: account.key, platform: account.platform, name: account.displayName, username: account.username, avatarUrl: account.avatarUrl, id: account.id, status: account.status};
  const supported = isIncludedInAnalytics(account.platform);
  const empty = {range: rangeDto(scope), channel: ref, supported, missingPermissions: {}, available: [] as ChannelMetric[], summary: [], contentTypes: [] as string[], sync: {status: 'idle', lastSuccessAt: null, metricsDays: METRICS_WINDOW_DAYS} as InsightsSyncStatus};
  // Telegram has no collector: the screen says "not supported" instead of an empty chart.
  if (!supported) return empty;
  const keyParts = {range: scope.range.toJSON(), tz: scope.timeZone, today: localDate(scope.now, scope.timeZone), labels: options.labels ?? [], untagged: !!options.untagged, types: options.contentTypes ?? []};
  return cached(cacheKey(`channel:${accountId}`, workspaceId, keyParts), options.fresh, async () => {
    const rows = await totalsByAccount(workspaceId, scope.previous.startsAt, scope.range.startsAt, scope.range.endsBefore, scope.filter);
    const currentRaw = sumTotals(rows.filter(r => r.current).map(r => r.totals));
    const previousRaw = sumTotals(rows.filter(r => !r.current).map(r => r.totals));
    const current = finalizeTotals(currentRaw);
    const previous = finalizeTotals(previousRaw);
    const followers = await followerFigures(scope);
    const observed = await prisma.analyticsAccountDailySnapshot.findMany({where: {workspaceId, socialAccountKey: account.key, followersCount: {not: null}}, select: {id: true}, take: 2});
    const count = observed.length;
    const visits = async (range: DateRange) => {
      const sums = await channelDaySums(workspaceId, range.startsAt, range.endsBefore, scope.timeZone, scope.filter);
      const present = sums.filter(row => row.visits_n > 0);
      return present.length === 0 ? null : present.reduce((sum, row) => sum + Number(row.visits), 0);
    };
    const available = await availableMetrics(scope, account, current, Math.min(2, count));
    const figures: Record<ChannelMetric, InsightsFigure> = {
      posts: figure(current.posts, previous.posts),
      followers: absolute(followers.current.total, followers.previous.total),
      net_followers: absolute(followers.current.net, followers.previous.net),
      reactions: figure(current.reactions, previous.reactions), comments: figure(current.comments, previous.comments),
      engagement_rate: figure(current.engagement_rate, previous.engagement_rate), reposts: figure(current.reposts, previous.reposts),
      quotes: figure(currentRaw.quotes, previousRaw.quotes),
      impressions: figure(current.impressions, previous.impressions), clicks: figure(current.clicks, previous.clicks), views: figure(current.views, previous.views),
      shares: figure(current.shares, previous.shares), saves: figure(current.saves, previous.saves), follows_gained: figure(current.follows_gained, previous.follows_gained),
      profile_visits: figure(await visits(scope.range), await visits(scope.previous)), reach: figure(current.reach, previous.reach), watch_time_minutes: figure(current.watch_time_minutes, previous.watch_time_minutes),
      average_watch_time_seconds: figure(current.average_watch_time_seconds, previous.average_watch_time_seconds),
    };
    const variant = ChannelPermissions.variantOf({platform: account.platform, metaLogin: account.metaLogin, scopes: account.scopes});
    const missing: ChannelInsights['missingPermissions'] = {};
    for (const feature of ['followers', 'post_insights', 'post_history'] as const) {
      if (variant && ChannelPermissions.enabled(variant, feature) && ChannelPermissions.lacks({platform: account.platform, metaLogin: account.metaLogin, scopes: account.scopes}, feature)) missing[feature] = MISSING_COPY[feature];
    }
    const types = await prisma.analyticsPublication.findMany({where: {workspaceId, socialAccountKey: account.key}, distinct: ['contentType'], select: {contentType: true}});
    return {...empty, missingPermissions: missing, available, summary: available.map(key => ({key, figure: figures[key]})), contentTypes: types.map(t => t.contentType).sort(), sync: await syncStatus(workspaceId, [account.id])};
  });
}

/** The 50 best posts of the channel by a column (nulls last), at most `limit` (`ListChannelPublicationPerformance`). */
export async function loadChannelPublications(workspaceId: string, accountId: string, options: ReportOptions & {sort?: string; limit?: number} = {}): Promise<ChannelPublicationsPage | null> {
  const scope = await channelScope(workspaceId, accountId, options);
  if (!scope) return null;
  const sort = (options.sort && options.sort in RANK_SORTS ? options.sort : 'reactions') as RankSort;
  const rows = await rankedPublications(workspaceId, scope.range.startsAt, scope.range.endsBefore, sort, scope.filter, Math.min(50, Math.max(1, options.limit ?? 50)));
  return {sort, posts: rows.map(postRowOf)};
}

/** The series of the channel chart: posts and reach/views/impressions/visits of the posts published in each bucket, followers carried forward. */
export async function loadChannelSeries(workspaceId: string, accountId: string, options: ReportOptions = {}): Promise<{resolution: 'daily' | 'weekly'; points: ChannelSeriesPoint[]} | null> {
  const scope = await channelScope(workspaceId, accountId, options);
  if (!scope) return null;
  const account = scope.accounts[0]!;
  const resolution = channelResolution(scope.range);
  const buckets = bucketsFor(scope.range, scope.weekStartsOn, resolution);
  const index = bucketIndex(buckets);
  const sums = await channelDaySums(workspaceId, scope.range.startsAt, scope.range.endsBefore, scope.timeZone, scope.filter);
  const points: ChannelSeriesPoint[] = buckets.map(bucket => ({start: bucket.start, end: bucket.end, values: {posts: 0}}));
  const add = (i: number, key: ChannelMetric, value: number | null, n: number) => {
    if (n === 0 || value === null) return;
    const values = points[i]!.values;
    values[key] = (values[key] ?? 0) + value;
  };
  for (const row of sums) {
    const i = index.get(row.d);
    if (i === undefined) continue;
    points[i]!.values.posts = (points[i]!.values.posts ?? 0) + row.posts;
    add(i, 'reach', row.reach, row.reach_n);
    add(i, 'views', row.views, row.views_n);
    add(i, 'impressions', row.impressions, row.impressions_n);
    add(i, 'profile_visits', row.visits, row.visits_n);
  }
  const snapshots = await prisma.analyticsAccountDailySnapshot.findMany({where: {workspaceId, socialAccountKey: account.key, followersCount: {not: null}, date: {lte: new Date(`${scope.range.observedThrough}T00:00:00Z`)}}, orderBy: {date: 'asc'}, select: {date: true, followersCount: true}});
  const before = snapshots.filter(s => s.date.toISOString().slice(0, 10) < scope.range.start).at(-1);
  const baseline = before ? Number(before.followersCount) : snapshots.length > 0 ? Number(snapshots.find(s => s.date.toISOString().slice(0, 10) >= scope.range.start)?.followersCount ?? null) : null;
  let last: number | null = before ? Number(before.followersCount) : null;
  for (const [i, bucket] of buckets.entries()) {
    for (const s of snapshots) {
      const day = s.date.toISOString().slice(0, 10);
      if (day >= bucket.start && day <= (i === buckets.length - 1 ? scope.range.observedThrough : bucket.end)) last = Number(s.followersCount);
    }
    if (last !== null) {
      points[i]!.values.followers = last;
      if (baseline !== null && snapshots.length >= 2) points[i]!.values.net_followers = last - baseline;
    }
  }
  return {resolution, points};
}

/** The total of a series over the period: the last bucket for the level metrics (followers), the sum for the others. */
export const seriesTotal = (points: ChannelSeriesPoint[], key: ChannelMetric): number | null => {
  const values = points.map(p => p.values[key]).filter((v): v is number => v !== undefined && v !== null);
  if (values.length === 0) return null;
  return key === 'followers' || key === 'net_followers' ? values.at(-1)! : values.reduce((a, b) => a + b, 0);
};

// Posting activity and streak -------------------------------------------------------------------------------------------------------

export const ACTIVITY_DAYS = 365;
export const STREAK_WEEKS = 104;

/** Runs of days with a post; the current run ends on the last day, or the day before when the last has none yet. */
export function streaks(days: Array<{date: string; count: number}>): {current: number; best: number} {
  let best = 0;
  let run = 0;
  for (const day of days) {
    run = day.count > 0 ? run + 1 : 0;
    best = Math.max(best, run);
  }
  const list = days.at(-1)?.count === 0 ? days.slice(0, -1) : days;
  let current = 0;
  for (const day of [...list].reverse()) {
    if (day.count <= 0) break;
    current += 1;
  }
  return {current, best};
}

export async function loadPostingActivity(workspaceId: string, options: ReportOptions = {}): Promise<PostingActivityDto> {
  const scope = await scopeOf(workspaceId, {...options, range: '30d'});
  const today = localDate(scope.now, scope.timeZone);
  const range = new DateRange(addDays(today, -(ACTIVITY_DAYS - 1)), today, scope.timeZone);
  return cached(cacheKey('activity', workspaceId, {tz: scope.timeZone, today, filter: scope.filter}), options.fresh, async () => {
    const counts = await postsByDay(workspaceId, range.startsAt, range.endsBefore, scope.timeZone, scope.filter);
    const byDate = new Map<string, number>();
    for (const entry of counts) byDate.set(entry.date, (byDate.get(entry.date) ?? 0) + entry.count);
    const days: Array<{date: string; count: number}> = [];
    for (let date = range.start; date <= range.end; date = addDays(date, 1)) days.push({date, count: byDate.get(date) ?? 0});
    const run = streaks(days);
    return {start: range.start, end: range.end, days, total: days.reduce((s, d) => s + d.count, 0), maxCount: Math.max(0, ...days.map(d => d.count)), currentStreak: run.current, bestStreak: run.best};
  });
}

/** The first day of the week an instant falls in, in the viewer's zone and week start. */
export function weekOf(instant: Date, timeZone: string, weekStartsOn: number): string {
  const day = localDate(instant, timeZone);
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((weekday - weekStartsOn + 7) % 7));
}

/** Weeks in a row with a post, ending this week or last week while this one has none yet. */
export function weekStreak(weeks: ReadonlySet<string>, thisWeek: string): number {
  let week = weeks.has(thisWeek) ? thisWeek : addDays(thisWeek, -7);
  let streak = 0;
  while (weeks.has(week)) {
    streak += 1;
    week = addDays(week, -7);
  }
  return streak;
}

/**
 * Weeks in a row the workspace posted: every publication Insights reads, plus what Plunk published on a network Insights does not read
 * (Telegram), each Plunk post on an Insights network being one of the publications.
 */
export async function loadPostingStreak(workspaceId: string, options: Pick<ReportOptions, 'timeZone' | 'weekStartsOn' | 'now'> = {}): Promise<{weeks: number; postedThisWeek: boolean}> {
  const timeZone = options.timeZone ?? installationTimeZone();
  const weekStartsOn = options.weekStartsOn ?? 0;
  const now = options.now ?? new Date();
  const thisWeek = weekOf(now, timeZone, weekStartsOn);
  const since = startOfLocalDay(addDays(thisWeek, -7 * (STREAK_WEEKS - 1)), timeZone);
  const rows = await prisma.$queryRaw<Array<{w: string}>>(Prisma.sql`
    SELECT DISTINCT to_char((at AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS w FROM (
      SELECT "providerPublishedAt" AS at FROM analytics_publications WHERE "workspaceId" = ${workspaceId} AND "providerPublishedAt" >= ${since} AND availability <> 'deleted'
      UNION ALL
      SELECT "publishedAt" AS at FROM posts WHERE "workspaceId" = ${workspaceId} AND "publishedAt" >= ${since} AND "publishStatus" IN ('published', 'deleted') AND platform = ANY(${['TELEGRAM']}::text[])
    ) all_posts`);
  const weeks = new Set(rows.map(row => weekOf(new Date(`${row.w}T12:00:00Z`), 'UTC', weekStartsOn)));
  return {weeks: weekStreak(weeks, thisWeek), postedThisWeek: weeks.has(thisWeek)};
}

// A publication's own metrics --------------------------------------------------------------------------------------------------------

/** What the post band and the detail read (`ReadPublicationAnalytics`): `unavailable` with a reason for Telegram and for a deleted post. */
export async function loadPublicationAnalytics(workspaceId: string, ref: {publicationId?: string; postId?: string}): Promise<PublicationAnalytics | null> {
  const publication = await prisma.analyticsPublication.findFirst({
    where: {workspaceId, ...(ref.publicationId ? {id: ref.publicationId} : {postId: ref.postId ?? '-'})},
    include: {snapshots: {orderBy: {date: 'desc'}, take: 1}},
  });
  if (!publication) {
    if (!ref.postId) return null;
    const post = await prisma.post.findFirst({where: {id: ref.postId, workspaceId}, select: {platform: true}});
    if (!post) return null;
    if (post.platform && !isIncludedInAnalytics(post.platform)) return {status: 'unavailable', reason: 'platform_not_supported', publicationId: null, collectedAt: null, metrics: []};
    return {status: 'pending', reason: 'not_collected_yet', publicationId: null, collectedAt: null, metrics: []};
  }
  if (!isIncludedInAnalytics(publication.network)) return {status: 'unavailable', reason: 'platform_not_supported', publicationId: publication.id, collectedAt: null, metrics: []};
  if (publication.availability === 'deleted') return {status: 'unavailable', reason: 'publication_deleted', publicationId: publication.id, collectedAt: null, metrics: []};
  const snapshot = publication.snapshots[0];
  if (!snapshot) return {status: publication.availability === 'unavailable' ? 'unavailable' : 'pending', reason: 'not_collected_yet', publicationId: publication.id, collectedAt: null, metrics: []};
  const stored = (snapshot.metrics ?? {}) as Record<string, {value: number | null; unit: 'count' | 'milliseconds' | 'percent'; availability: string}>;
  const metrics = Object.entries(stored).map(([key, m]) => ({key, value: m.value, unit: m.unit, availability: m.availability}));
  const rate = engagementRate(snapshot.engagementCount === null ? null : Number(snapshot.engagementCount), snapshot.exposureCount === null ? null : Number(snapshot.exposureCount));
  if (rate !== null) metrics.push({key: 'engagement_rate', value: rate, unit: 'percent', availability: 'available'});
  return {status: 'available', reason: null, publicationId: publication.id, collectedAt: snapshot.collectedAt.toISOString(), metrics};
}

export {isDateString};
