/**
 * Statistics of the Instagram automations (OpenReply `lib/tracking/analytics.ts`, `app/api/dashboard/stats`, `app/api/logs`
 * and `lib/reports/data.ts`), over `DmLog` and `LinkClick`.
 *
 * Differences from OpenReply, all for scale (CLAUDE.md) or the workspace zone (decision D7):
 * - unique clicks are counted in SQL (`COUNT(DISTINCT ...)`), never by loading click rows into memory;
 * - day, week and month windows and the 7-day series use the workspace (or requested) time zone, not the server's;
 * - totals are cached in Redis for `ANALYTICS_REPORT_CACHE_SECONDS`;
 * - the log list pages by cursor and has no exact total (no `COUNT(*)` over `dm_logs`).
 */
import {Prisma} from '@plunk/db';
import {canonicalTimeZone, localTimeToUtc} from '@plunk/shared';

import {ANALYTICS_REPORT_CACHE_SECONDS} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {redis} from '../../database/redis.js';

const SKIPPED_PREFIX = 'SKIPPED_';

export interface StatusCountRow {
  status: string;
  _count: number | {_all?: number};
}
export interface KeywordCountRow {
  matchedKeyword: string | null;
  _count: number | {_all?: number};
}
export interface ClickRow {
  id: string;
  workflowId: string;
  recipientHash: string | null;
  ipHash: string | null;
}

const countOf = (value: StatusCountRow['_count']): number => (typeof value === 'number' ? value : (value._all ?? 0));

/** `min(100, round1(clicks / sent * 100))`, 0 without sends (clicks from old links or forwards can exceed sends). */
export function calculateCtr(clicks: number, sent: number): number {
  if (sent <= 0) return 0;
  return Math.min(100, Number(((clicks / sent) * 100).toFixed(1)));
}

/** Who a click belongs to: the recipient token, else the IP hash, else the click itself; once per automation. */
function visitorKey(row: ClickRow): string {
  const visitor = row.recipientHash ? `r:${row.recipientHash}` : row.ipHash ? `ip:${row.ipHash}` : `click:${row.id}`;
  return `${row.workflowId}:${visitor}`;
}

export const countUniqueClicks = (rows: ClickRow[]): number => new Set(rows.map(visitorKey)).size;

export function countUniqueClicksBy<T extends ClickRow>(rows: T[], groupOf: (row: T) => string): Map<string, number> {
  const groups = new Map<string, Set<string>>();
  for (const row of rows) {
    const group = groupOf(row);
    const visitors = groups.get(group) ?? new Set<string>();
    visitors.add(visitorKey(row));
    groups.set(group, visitors);
  }
  return new Map([...groups].map(([group, visitors]) => [group, visitors.size]));
}

/** `sent` = SENT, `failed` = FAILED, `skipped` = any SKIPPED_*; PENDING counts as none. */
export function summarizeDmStatuses(rows: StatusCountRow[]): {sent: number; skipped: number; failed: number} {
  const summary = {sent: 0, skipped: 0, failed: 0};
  for (const row of rows) {
    const count = countOf(row._count);
    if (row.status === 'SENT') summary.sent += count;
    if (row.status === 'FAILED') summary.failed += count;
    if (row.status.startsWith(SKIPPED_PREFIX)) summary.skipped += count;
  }
  return summary;
}

export function normalizeTopKeywords(rows: KeywordCountRow[], limit = 5): Array<{keyword: string; count: number}> {
  return rows
    .filter(row => row.matchedKeyword)
    .map(row => ({keyword: row.matchedKeyword as string, count: countOf(row._count)}))
    .sort((a, b) => b.count - a.count || a.keyword.localeCompare(b.keyword))
    .slice(0, limit);
}

// ---- time zone windows -------------------------------------------------------------------------------------------------

/** A valid requested zone, else the workspace's, else UTC. */
export function resolveTimeZone(requested: string | null | undefined, workspaceZone: string | null | undefined): string {
  return canonicalTimeZone(requested) ?? canonicalTimeZone(workspaceZone) ?? 'UTC';
}

function localDate(now: Date, timeZone: string): {year: number; month: number; day: number} {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: 'numeric', day: 'numeric'}).formatToParts(now);
  const get = (type: string) => Number(parts.find(part => part.type === type)!.value);
  return {year: get('year'), month: get('month'), day: get('day')};
}

/** Start of today, of the day seven days earlier (OpenReply's "last 7 days") and of the month, at local midnight. */
export function zonedWindows(now: Date, timeZone: string): {todayStart: Date; weekStart: Date; monthStart: Date} {
  const {year, month, day} = localDate(now, timeZone);
  const at = (y: number, m: number, d: number) => new Date(localTimeToUtc(y, m, d, 0, 0, timeZone));
  return {todayStart: at(year, month, day), weekStart: at(year, month, day - 7), monthStart: at(year, month, 1)};
}

/** The last `days` local days, oldest first, each with its UTC bounds and its `YYYY-MM-DD` label. */
export function dayWindows(now: Date, timeZone: string, days = 7): Array<{label: string; start: Date; end: Date}> {
  const {year, month, day} = localDate(now, timeZone);
  return Array.from({length: days}, (_, index) => {
    const offset = days - 1 - index;
    return {
      label: new Date(Date.UTC(year, month - 1, day - offset)).toISOString().slice(0, 10),
      start: new Date(localTimeToUtc(year, month, day - offset, 0, 0, timeZone)),
      end: new Date(localTimeToUtc(year, month, day - offset + 1, 0, 0, timeZone)),
    };
  });
}

// ---- queries -----------------------------------------------------------------------------------------------------------

export interface StatsScope {
  workspaceId: string;
  workflowId?: string;
  socialAccountId?: string;
}

const scopeWhere = (scope: StatsScope) => ({
  workspaceId: scope.workspaceId,
  ...(scope.workflowId ? {workflowId: scope.workflowId} : {}),
  ...(scope.socialAccountId ? {socialAccountId: scope.socialAccountId} : {}),
});

const clickFilter = (scope: StatsScope, since?: Date, until?: Date): Prisma.Sql =>
  Prisma.sql`"workspaceId" = ${scope.workspaceId}
    ${scope.workflowId ? Prisma.sql`AND "workflowId" = ${scope.workflowId}` : Prisma.empty}
    ${scope.socialAccountId ? Prisma.sql`AND "socialAccountId" = ${scope.socialAccountId}` : Prisma.empty}
    ${since ? Prisma.sql`AND "createdAt" >= ${since}` : Prisma.empty}
    ${until ? Prisma.sql`AND "createdAt" < ${until}` : Prisma.empty}`;

const VISITOR = Prisma.sql`COALESCE('r:' || "recipientHash", 'ip:' || "ipHash", 'click:' || "id")`;

/** Unique visitors per automation, summed (a person counts once per automation). */
async function uniqueClicks(scope: StatsScope, since?: Date, until?: Date): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{count: number}>>`
    SELECT COUNT(*)::int AS count FROM (
      SELECT DISTINCT "workflowId", ${VISITOR} AS visitor FROM link_clicks WHERE ${clickFilter(scope, since, until)}
    ) visitors`;
  return rows[0]?.count ?? 0;
}

async function uniqueClicksByLink(scope: StatsScope): Promise<Record<string, number>> {
  const rows = await prisma.$queryRaw<Array<{trackedLinkId: string; count: number}>>`
    SELECT "trackedLinkId", COUNT(DISTINCT ${VISITOR})::int AS count FROM link_clicks WHERE ${clickFilter(scope)} GROUP BY "trackedLinkId"`;
  return Object.fromEntries(rows.map(row => [row.trackedLinkId, row.count]));
}

async function statusCounts(scope: StatsScope, since?: Date) {
  const rows = await prisma.dmLog.groupBy({by: ['status'], where: {...scopeWhere(scope), ...(since ? {createdAt: {gte: since}} : {})}, _count: {_all: true}});
  return summarizeDmStatuses(rows);
}

const sentSince = (scope: StatsScope, since?: Date) => prisma.dmLog.count({where: {...scopeWhere(scope), status: 'SENT', ...(since ? {createdAt: {gte: since}} : {})}});

async function topKeywords(scope: StatsScope) {
  const rows = await prisma.dmLog.groupBy({by: ['matchedKeyword'], where: {...scopeWhere(scope), matchedKeyword: {not: null}}, _count: {_all: true}});
  return normalizeTopKeywords(rows);
}

/** SENT per local day and unique clicks per local day, in two grouped queries (not one per day). */
async function dailySeries(scope: StatsScope, now: Date, timeZone: string, withClicks: boolean) {
  const days = dayWindows(now, timeZone, 7);
  const since = days[0]!.start;
  const until = days[6]!.end;
  const sentRows = await prisma.$queryRaw<Array<{day: string; count: number}>>`
    SELECT to_char((("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS day, COUNT(*)::int AS count
    FROM dm_logs
    WHERE "workspaceId" = ${scope.workspaceId} AND "status" = 'SENT' AND "createdAt" >= ${since} AND "createdAt" < ${until}
      ${scope.workflowId ? Prisma.sql`AND "workflowId" = ${scope.workflowId}` : Prisma.empty}
      ${scope.socialAccountId ? Prisma.sql`AND "socialAccountId" = ${scope.socialAccountId}` : Prisma.empty}
    GROUP BY 1`;
  const clickRows = withClicks
    ? await prisma.$queryRaw<Array<{day: string; count: number}>>`
        SELECT day, COUNT(*)::int AS count FROM (
          SELECT DISTINCT to_char((("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS day, "workflowId", ${VISITOR} AS visitor
          FROM link_clicks WHERE ${clickFilter(scope, since, until)}
        ) v GROUP BY day`
    : [];
  const sent = new Map(sentRows.map(row => [row.day, row.count]));
  const clicks = new Map(clickRows.map(row => [row.day, row.count]));
  return days.map(({label}) => ({date: label, sent: sent.get(label) ?? 0, clicks: clicks.get(label) ?? 0}));
}

async function cached<T>(key: string, fresh: boolean | undefined, compute: () => Promise<T>): Promise<T> {
  if (ANALYTICS_REPORT_CACHE_SECONDS === 0) return compute();
  if (!fresh) {
    const hit = await redis.get(key).catch(() => null);
    if (hit) return JSON.parse(hit) as T;
  }
  const value = await compute();
  await redis.set(key, JSON.stringify(value), 'EX', ANALYTICS_REPORT_CACHE_SECONDS).catch(() => undefined);
  return value;
}

const statsKey = (kind: string, scope: StatsScope, timeZone: string, day: Date) =>
  `analytics:automation:${kind}:${scope.workspaceId}:${scope.workflowId ?? '-'}:${scope.socialAccountId ?? '-'}:${timeZone}:${day.toISOString().slice(0, 10)}`;

export interface StatsOptions {
  now?: Date;
  /** The requested zone; null/undefined falls back to the workspace's. */
  timeZone?: string | null;
  /** Skips the cache read (the result is still stored). */
  fresh?: boolean;
}

async function zoneFor(workspaceId: string, requested: string | null | undefined): Promise<string> {
  if (canonicalTimeZone(requested)) return canonicalTimeZone(requested)!;
  const workspace = await prisma.workspace.findUnique({where: {id: workspaceId}, select: {timezone: true}});
  return resolveTimeZone(null, workspace?.timezone);
}

/** The dashboard numbers of OpenReply `GET /api/dashboard/stats`, for a workspace, optionally for one channel or automation. */
export async function loadDashboardStats(scope: StatsScope, options: StatsOptions = {}) {
  const now = options.now ?? new Date();
  const timeZone = await zoneFor(scope.workspaceId, options.timeZone);
  const {todayStart, weekStart, monthStart} = zonedWindows(now, timeZone);
  return cached(statsKey('dashboard', scope, timeZone, todayStart), options.fresh, async () => {
    const automationWhere: Prisma.WorkflowWhereInput = {
      workspaceId: scope.workspaceId,
      triggerType: 'INSTAGRAM',
      ...(scope.workflowId ? {id: scope.workflowId} : {}),
      ...(scope.socialAccountId ? {triggerConfig: {path: ['socialAccountId'], equals: scope.socialAccountId}} : {}),
    };
    const [totalAutomations, activeAutomations, dmsSentToday, dmsSentWeek, dmsSentMonth, totalDMs, month, clicksThisMonth, totalClicks, keywords, recentLogs, contacts, series] = await Promise.all([
      prisma.workflow.count({where: automationWhere}),
      prisma.workflow.count({where: {...automationWhere, enabled: true}}),
      sentSince(scope, todayStart),
      sentSince(scope, weekStart),
      sentSince(scope, monthStart),
      sentSince(scope),
      statusCounts(scope, monthStart),
      uniqueClicks(scope, monthStart),
      uniqueClicks(scope),
      topKeywords(scope),
      latestLogs(scope, 10),
      prisma.dmLog.findMany({where: scopeWhere(scope), distinct: ['commenterId'], select: {commenterId: true}}).then(rows => rows.length),
      dailySeries(scope, now, timeZone, false),
    ]);
    return {
      timeZone,
      contactsCount: contacts,
      totalAutomations,
      activeAutomations,
      dmsSentToday,
      dmsSentWeek,
      dmsSentMonth,
      dmsSkippedMonth: month.skipped,
      dmsFailedMonth: month.failed,
      totalDMs,
      clicksThisMonth,
      totalClicks,
      ctrThisMonth: calculateCtr(clicksThisMonth, dmsSentMonth),
      topKeywords: keywords,
      dailyDMs: series.map(({date, sent}) => ({date, count: sent})),
      recentLogs,
    };
  });
}

export const MAX_LOG_PAGE = 50;
export const DEFAULT_LOG_PAGE = 20;

const LOG_SELECT = {
  id: true,
  commenterId: true,
  commenterName: true,
  commentText: true,
  matchedKeyword: true,
  status: true,
  errorMessage: true,
  createdAt: true,
  workflow: {select: {id: true, name: true}},
  socialAccount: {select: {id: true, username: true}},
} satisfies Prisma.DmLogSelect;

const latestLogs = (scope: StatsScope, take: number) => prisma.dmLog.findMany({where: scopeWhere(scope), orderBy: [{createdAt: 'desc'}, {id: 'desc'}], take, select: LOG_SELECT});

const encodeCursor = (row: {createdAt: Date; id: string}) => Buffer.from(JSON.stringify({t: row.createdAt.toISOString(), id: row.id})).toString('base64url');

function decodeCursor(cursor: string | null | undefined): {createdAt: Date; id: string} | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {t?: unknown; id?: unknown};
    const createdAt = new Date(String(parsed.t));
    return typeof parsed.id === 'string' && !Number.isNaN(createdAt.getTime()) ? {createdAt, id: parsed.id} : null;
  } catch {
    return null;
  }
}

const DM_STATUSES = ['PENDING', 'SENT', 'FAILED', 'SKIPPED_DEDUP', 'SKIPPED_RATE_LIMIT', 'SKIPPED_PLAN_LIMIT', 'SKIPPED_NO_MATCH'] as const;
export const isDmStatus = (value: unknown): value is (typeof DM_STATUSES)[number] => typeof value === 'string' && (DM_STATUSES as readonly string[]).includes(value);

/** Logs newest first by `(createdAt, id)`, 20 per page by default and 50 at most; no total (a `COUNT(*)` does not scale). */
export async function listDmLogs(scope: StatsScope, options: {status?: string | null; limit?: number; cursor?: string | null} = {}) {
  const limit = Math.min(MAX_LOG_PAGE, Math.max(1, Math.trunc(options.limit ?? DEFAULT_LOG_PAGE) || DEFAULT_LOG_PAGE));
  const after = decodeCursor(options.cursor);
  const rows = await prisma.dmLog.findMany({
    where: {
      ...scopeWhere(scope),
      ...(isDmStatus(options.status) ? {status: options.status} : {}),
      ...(after ? {OR: [{createdAt: {lt: after.createdAt}}, {createdAt: after.createdAt, id: {lt: after.id}}]} : {}),
    },
    orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
    take: limit + 1,
    select: LOG_SELECT,
  });
  const logs = rows.slice(0, limit);
  return {logs, nextCursor: rows.length > limit ? encodeCursor(logs[logs.length - 1]!) : null};
}

/** The numbers of one automation: totals, unique clicks per link, keywords and the 7-day series (OpenReply `getCampaignReportBySlug`). */
export async function loadWorkflowReportStats(scope: StatsScope & {workflowId: string}, options: StatsOptions = {}) {
  const now = options.now ?? new Date();
  const timeZone = await zoneFor(scope.workspaceId, options.timeZone);
  return cached(statsKey('report', scope, timeZone, zonedWindows(now, timeZone).todayStart), options.fresh, async () => {
    const [status, clicks, clicksByLink, keywords, latest, daily] = await Promise.all([
      statusCounts(scope),
      uniqueClicks(scope),
      uniqueClicksByLink(scope),
      topKeywords(scope),
      prisma.dmLog.findFirst({
        where: {...scopeWhere(scope), status: 'SENT'},
        orderBy: [{dmSentAt: {sort: 'desc', nulls: 'last'}}, {createdAt: 'desc'}],
        select: {dmSentAt: true, createdAt: true},
      }),
      dailySeries(scope, now, timeZone, true),
    ]);
    return {
      timeZone,
      metrics: {sent: status.sent, skipped: status.skipped, failed: status.failed, clicks, ctr: calculateCtr(clicks, status.sent), latestSentAt: latest ? (latest.dmSentAt ?? latest.createdAt) : null},
      topKeywords: keywords,
      clicksByLink,
      daily,
    };
  }).then(report => ({...report, metrics: {...report.metrics, latestSentAt: report.metrics.latestSentAt ? new Date(report.metrics.latestSentAt) : null}}));
}
