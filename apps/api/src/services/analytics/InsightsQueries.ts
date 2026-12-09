/**
 * The SQL of the results reports (TryPost `QueryLatestPublicationSnapshots`, `BuildPublicationAnalyticsReport`; `INV-M 5.1, 5.3`).
 * Everything is aggregated by the database over `[workspaceId, providerPublishedAt]`: a period is the latest snapshot of each post
 * published in it, never a delta, and no row set is loaded into memory.
 */
import {Prisma} from '@plunk/db';

import {prisma} from '../../database/prisma.js';

export interface PublicationFilter {
  /** Analytics account keys; null means every account of the workspace. */
  accountKeys?: string[] | null;
  labelIds?: string[];
  untagged?: boolean;
  contentTypes?: string[];
}

const sql = Prisma.sql;

/** Whether a post is tagged with one of the labels, or (with `untagged`) has no label at all; a post without a Plunk post is untagged. */
export function filterSql(filter: PublicationFilter = {}): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (filter.accountKeys) parts.push(sql`AND p."socialAccountKey" = ANY(${filter.accountKeys}::text[])`);
  if (filter.contentTypes && filter.contentTypes.length > 0) parts.push(sql`AND p."contentType" = ANY(${filter.contentTypes}::text[])`);
  const labels = filter.labelIds ?? [];
  // Only live labels of the workspace count: a deleted one, or one of another workspace, matches no post.
  const live = sql`JOIN workspace_labels wl ON wl.id = pl."labelId" AND wl."deletedAt" IS NULL AND wl."workspaceId" = p."workspaceId"`;
  const tagged = labels.length > 0 ? sql`EXISTS (SELECT 1 FROM post_workspace_label pl ${live} WHERE pl."postId" = p."postId" AND pl."labelId" = ANY(${labels}::text[]))` : null;
  const untagged = filter.untagged ? sql`NOT EXISTS (SELECT 1 FROM post_workspace_label pl ${live} WHERE pl."postId" = p."postId")` : null;
  if (tagged && untagged) parts.push(sql`AND (${tagged} OR ${untagged})`);
  else if (tagged) parts.push(sql`AND ${tagged}`);
  else if (untagged) parts.push(sql`AND ${untagged}`);
  return parts.length === 0 ? Prisma.empty : Prisma.join(parts, ' ');
}

/** The latest snapshot of each publication: a backward scan of the unique `[publicationId, date]` index. */
const LATEST = sql`LEFT JOIN LATERAL (SELECT s.* FROM analytics_publication_daily_snapshots s WHERE s."publicationId" = p.id ORDER BY s.date DESC LIMIT 1) l ON TRUE`;

const measured = (key: string) => Prisma.raw(`(CASE WHEN l.metrics->'${key}'->>'availability' = 'available' THEN (l.metrics->'${key}'->>'value')::numeric END)`);
const SUMMED = [
  ['reactions', 'reactionsCount'], ['comments', 'commentsCount'], ['views', 'viewsCount'], ['reach', 'reachCount'],
  ['shares', 'sharesCount'], ['saves', 'savesCount'], ['impressions', 'impressionsCount'], ['watch_time', 'watchTimeMilliseconds'],
] as const;

const aggregates = (): Prisma.Sql => {
  const columns = SUMMED.map(([name, column]) => Prisma.raw(`SUM(l."${column}")::float8 AS ${name}, COUNT(l."${column}")::int AS ${name}_n`));
  const json = (['clicks', 'reposts', 'quotes', 'follows'] as const).map(name => {
    const expression = name === 'clicks' ? `COALESCE(${measured('clicks').sql}, ${measured('link_clicks').sql})` : measured(name).sql;
    return Prisma.raw(`SUM(${expression})::float8 AS ${name}, COUNT(${expression})::int AS ${name}_n`);
  });
  return Prisma.join([
    sql`COUNT(*)::int AS posts`,
    ...columns,
    ...json,
    sql`SUM(l."averageWatchTimeMilliseconds")::float8 AS avg_watch, COUNT(l."averageWatchTimeMilliseconds")::int AS avg_watch_n`,
    sql`SUM(CASE WHEN l."engagementCount" IS NOT NULL AND l."exposureCount" > 0 THEN l."engagementCount" END)::float8 AS engagement`,
    sql`SUM(CASE WHEN l."engagementCount" IS NOT NULL AND l."exposureCount" > 0 THEN l."exposureCount" END)::float8 AS exposure`,
  ], ', ');
};

export interface RawTotals {
  posts: number;
  reactions: number | null;
  comments: number | null;
  views: number | null;
  reach: number | null;
  shares: number | null;
  saves: number | null;
  impressions: number | null;
  watch_time: number | null;
  clicks: number | null;
  reposts: number | null;
  quotes: number | null;
  follows: number | null;
  avg_watch: number | null;
  avg_watch_n: number;
  engagement: number;
  exposure: number;
}

type TotalsRow = Record<string, unknown> & {posts: number; avg_watch_n: number; engagement: number | null; exposure: number | null};

/** A sum is shown only when some post had the value (`has_*`); otherwise null, never a measured zero. */
export function totalsOf(row: TotalsRow | undefined): RawTotals {
  const value = (name: string): number | null => (row && Number(row[`${name}_n`] ?? 0) > 0 ? Number(row[name]) : null);
  return {
    posts: row ? Number(row.posts) : 0,
    reactions: value('reactions'), comments: value('comments'), views: value('views'), reach: value('reach'), shares: value('shares'),
    saves: value('saves'), impressions: value('impressions'), watch_time: value('watch_time'), clicks: value('clicks'),
    reposts: value('reposts'), quotes: value('quotes'), follows: value('follows'),
    avg_watch: row && Number(row.avg_watch_n) > 0 ? Number(row.avg_watch) : null,
    avg_watch_n: row ? Number(row.avg_watch_n) : 0,
    engagement: Number(row?.engagement ?? 0),
    exposure: Number(row?.exposure ?? 0),
  };
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** The 14 figures of the Performance table from a total (`finalizeTotals`). */
export function finalizeTotals(t: RawTotals) {
  return {
    posts: t.posts,
    reactions: t.reactions,
    comments: t.comments,
    engagement_rate: t.exposure === 0 ? null : round2((t.engagement / t.exposure) * 100),
    reposts: t.reposts,
    impressions: t.impressions,
    clicks: t.clicks,
    views: t.views,
    shares: t.shares,
    saves: t.saves,
    follows_gained: t.follows,
    reach: t.reach,
    watch_time_minutes: t.watch_time === null ? null : round2(t.watch_time / 60_000),
    average_watch_time_seconds: t.avg_watch === null || t.avg_watch_n === 0 ? null : round2(t.avg_watch / t.avg_watch_n / 1000),
  };
}
export type FinalTotals = ReturnType<typeof finalizeTotals>;

export interface AccountTotalsRow {
  key: string;
  current: boolean;
  platform: string;
  name: string | null;
  username: string | null;
  avatarUrl: string | null;
  totals: RawTotals;
}

/** Totals per account and period: the previous window and the current one in a single pass over the publications. */
export async function totalsByAccount(workspaceId: string, previousStart: Date, currentStart: Date, currentEnd: Date, filter: PublicationFilter): Promise<AccountTotalsRow[]> {
  const rows = await prisma.$queryRaw<Array<TotalsRow & {key: string; is_current: boolean; platform: string; name: string | null; username: string | null; avatar: string | null}>>(sql`
    SELECT p."socialAccountKey" AS key, (p."providerPublishedAt" >= ${currentStart}) AS is_current,
      (ARRAY_AGG(p.platform ORDER BY p."providerPublishedAt" DESC))[1] AS platform,
      (ARRAY_AGG(p."accountDisplayName" ORDER BY p."providerPublishedAt" DESC))[1] AS name,
      (ARRAY_AGG(p."accountUsername" ORDER BY p."providerPublishedAt" DESC))[1] AS username,
      (ARRAY_AGG(p."accountAvatarUrl" ORDER BY p."providerPublishedAt" DESC))[1] AS avatar,
      ${aggregates()}
    FROM analytics_publications p ${LATEST}
    WHERE p."workspaceId" = ${workspaceId} AND p."providerPublishedAt" >= ${previousStart} AND p."providerPublishedAt" < ${currentEnd}
      AND p.availability <> 'deleted' ${filterSql(filter)}
    GROUP BY 1, 2`);
  return rows.map(row => ({key: row.key, current: row.is_current, platform: row.platform, name: row.name, username: row.username, avatarUrl: row.avatar, totals: totalsOf(row)}));
}

export const sumTotals = (rows: RawTotals[]): RawTotals => {
  const add = (pick: (t: RawTotals) => number | null): number | null => {
    const present = rows.map(pick).filter((v): v is number => v !== null);
    return present.length === 0 ? null : present.reduce((a, b) => a + b, 0);
  };
  return {
    posts: rows.reduce((s, t) => s + t.posts, 0),
    reactions: add(t => t.reactions), comments: add(t => t.comments), views: add(t => t.views), reach: add(t => t.reach), shares: add(t => t.shares),
    saves: add(t => t.saves), impressions: add(t => t.impressions), watch_time: add(t => t.watch_time), clicks: add(t => t.clicks),
    reposts: add(t => t.reposts), quotes: add(t => t.quotes), follows: add(t => t.follows),
    avg_watch: add(t => t.avg_watch), avg_watch_n: rows.reduce((s, t) => s + t.avg_watch_n, 0),
    engagement: rows.reduce((s, t) => s + t.engagement, 0),
    exposure: rows.reduce((s, t) => s + t.exposure, 0),
  };
};

/** Publications counted per local day and account in the current window. */
export async function postsByDay(workspaceId: string, start: Date, end: Date, timeZone: string, filter: PublicationFilter): Promise<Array<{date: string; key: string; count: number}>> {
  const rows = await prisma.$queryRaw<Array<{d: string; key: string; c: number}>>(sql`
    SELECT to_char((p."providerPublishedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS d, p."socialAccountKey" AS key, COUNT(*)::int AS c
    FROM analytics_publications p
    WHERE p."workspaceId" = ${workspaceId} AND p."providerPublishedAt" >= ${start} AND p."providerPublishedAt" < ${end} AND p.availability <> 'deleted' ${filterSql(filter)}
    GROUP BY 1, 2`);
  return rows.map(row => ({date: row.d, key: row.key, count: row.c}));
}

export interface PublicationRow {
  id: string;
  postId: string | null;
  socialAccountKey: string;
  platform: string;
  accountDisplayName: string | null;
  accountUsername: string | null;
  accountAvatarUrl: string | null;
  origin: string;
  contentType: string;
  availability: string;
  providerPublishedAt: Date;
  permalink: string | null;
  excerpt: string | null;
  previewMetadata: unknown;
  reactionsCount: number | null;
  commentsCount: number | null;
  viewsCount: number | null;
  impressionsCount: number | null;
  reachCount: number | null;
  sharesCount: number | null;
  savesCount: number | null;
  engagementCount: number | null;
  exposureCount: number | null;
  collectedAt: Date | null;
}

const PUBLICATION_COLUMNS = sql`p.id, p."postId", p."socialAccountKey", p.platform, p."accountDisplayName", p."accountUsername", p."accountAvatarUrl",
  p.origin, p."contentType", p.availability, p."providerPublishedAt", p.permalink, p.excerpt, p."previewMetadata",
  l."reactionsCount"::float8 AS "reactionsCount", l."commentsCount"::float8 AS "commentsCount", l."viewsCount"::float8 AS "viewsCount",
  l."impressionsCount"::float8 AS "impressionsCount", l."reachCount"::float8 AS "reachCount", l."sharesCount"::float8 AS "sharesCount",
  l."savesCount"::float8 AS "savesCount", l."engagementCount"::float8 AS "engagementCount", l."exposureCount"::float8 AS "exposureCount", l."collectedAt" AS "collectedAt"`;

/** The `limit` best publications of the window by a column (nulls out), ties by most recent then id (`retainTopPublication`). */
export async function topPublications(workspaceId: string, start: Date, end: Date, column: 'reactionsCount' | 'commentsCount', filter: PublicationFilter, limit = 5): Promise<PublicationRow[]> {
  return prisma.$queryRaw<PublicationRow[]>(sql`
    SELECT ${PUBLICATION_COLUMNS}
    FROM analytics_publications p ${LATEST}
    WHERE p."workspaceId" = ${workspaceId} AND p."providerPublishedAt" >= ${start} AND p."providerPublishedAt" < ${end} AND p.availability <> 'deleted'
      AND l.${Prisma.raw(`"${column}"`)} IS NOT NULL ${filterSql(filter)}
    ORDER BY l.${Prisma.raw(`"${column}"`)} DESC, p."providerPublishedAt" DESC, p.id ASC
    LIMIT ${limit}`);
}

/** The sorts a channel's post ranking allows (`ChannelMetrics`): nulls last, then most recent, then id. */
export const RANK_SORTS = {
  reactions: sql`l."reactionsCount"`,
  comments: sql`l."commentsCount"`,
  views: sql`l."viewsCount"`,
  impressions: sql`l."impressionsCount"`,
  shares: sql`l."sharesCount"`,
  saves: sql`l."savesCount"`,
  reach: sql`l."reachCount"`,
  engagement_rate: sql`l."engagementCount"::float8 / NULLIF(l."exposureCount", 0)`,
} as const;
export type RankSort = keyof typeof RANK_SORTS;

export async function rankedPublications(workspaceId: string, start: Date, end: Date, sort: RankSort, filter: PublicationFilter, limit: number): Promise<PublicationRow[]> {
  const column = RANK_SORTS[sort];
  return prisma.$queryRaw<PublicationRow[]>(sql`
    SELECT ${PUBLICATION_COLUMNS}
    FROM analytics_publications p ${LATEST}
    WHERE p."workspaceId" = ${workspaceId} AND p."providerPublishedAt" >= ${start} AND p."providerPublishedAt" < ${end} AND p.availability <> 'deleted' ${filterSql(filter)}
    ORDER BY ${column} DESC NULLS LAST, p."providerPublishedAt" DESC, p.id ASC
    LIMIT ${limit}`);
}

/** Publications of a window in the export order (newest first) after a cursor `(publishedAt, id)`, a page at a time. */
export async function exportPage(workspaceId: string, start: Date, end: Date, filter: PublicationFilter, after: {at: Date; id: string} | null, limit: number): Promise<Array<PublicationRow & {metrics: unknown}>> {
  const cursor = after ? sql`AND (p."providerPublishedAt", p.id) < (${after.at}, ${after.id})` : Prisma.empty;
  return prisma.$queryRaw<Array<PublicationRow & {metrics: unknown}>>(sql`
    SELECT ${PUBLICATION_COLUMNS}, l.metrics AS metrics
    FROM analytics_publications p ${LATEST}
    WHERE p."workspaceId" = ${workspaceId} AND p."providerPublishedAt" >= ${start} AND p."providerPublishedAt" < ${end} AND p.availability <> 'deleted' ${filterSql(filter)} ${cursor}
    ORDER BY p."providerPublishedAt" DESC, p.id DESC
    LIMIT ${limit}`);
}

export async function countPublications(workspaceId: string, start: Date, end: Date, filter: PublicationFilter, cap: number): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{n: number}>>(sql`
    SELECT COUNT(*)::int AS n FROM (SELECT 1 FROM analytics_publications p
      WHERE p."workspaceId" = ${workspaceId} AND p."providerPublishedAt" >= ${start} AND p."providerPublishedAt" < ${end} AND p.availability <> 'deleted' ${filterSql(filter)}
      LIMIT ${cap}) capped`);
  return rows[0]?.n ?? 0;
}

/** Per local day sums of the channel series: publications and the latest values of the posts published that day. */
export async function channelDaySums(workspaceId: string, start: Date, end: Date, timeZone: string, filter: PublicationFilter) {
  const rows = await prisma.$queryRaw<Array<{d: string; posts: number; reach: number | null; reach_n: number; views: number | null; views_n: number; impressions: number | null; impressions_n: number; visits: number | null; visits_n: number}>>(sql`
    SELECT to_char((p."providerPublishedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS d, COUNT(*)::int AS posts,
      SUM(l."reachCount")::float8 AS reach, COUNT(l."reachCount")::int AS reach_n,
      SUM(l."viewsCount")::float8 AS views, COUNT(l."viewsCount")::int AS views_n,
      SUM(l."impressionsCount")::float8 AS impressions, COUNT(l."impressionsCount")::int AS impressions_n,
      SUM(${measured('profile_visits')})::float8 AS visits, COUNT(${measured('profile_visits')})::int AS visits_n
    FROM analytics_publications p ${LATEST}
    WHERE p."workspaceId" = ${workspaceId} AND p."providerPublishedAt" >= ${start} AND p."providerPublishedAt" < ${end} AND p.availability <> 'deleted' ${filterSql(filter)}
    GROUP BY 1`);
  return rows;
}

/** Which metrics have a value in the latest 200 publications (the optional ones are offered only when some post has them). */
export async function recentAvailability(workspaceId: string, accountKey: string): Promise<{clicks: boolean; reposts: boolean; quotes: boolean; follows: boolean; profile_visits: boolean}> {
  const rows = await prisma.$queryRaw<Array<{clicks: number; reposts: number; quotes: number; follows: number; visits: number}>>(sql`
    SELECT COUNT(${measured('clicks')})::int + COUNT(${measured('link_clicks')})::int AS clicks, COUNT(${measured('reposts')})::int AS reposts,
      COUNT(${measured('quotes')})::int AS quotes, COUNT(${measured('follows')})::int AS follows, COUNT(${measured('profile_visits')})::int AS visits
    FROM (SELECT * FROM analytics_publications WHERE "workspaceId" = ${workspaceId} AND "socialAccountKey" = ${accountKey} AND availability <> 'deleted'
          ORDER BY "providerPublishedAt" DESC LIMIT 200) p ${LATEST}`);
  const row = rows[0];
  return {clicks: (row?.clicks ?? 0) > 0, reposts: (row?.reposts ?? 0) > 0, quotes: (row?.quotes ?? 0) > 0, follows: (row?.follows ?? 0) > 0, profile_visits: (row?.visits ?? 0) > 0};
}
