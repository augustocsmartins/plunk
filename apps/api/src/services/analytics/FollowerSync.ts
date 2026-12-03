/**
 * Follower totals (TryPost `CollectAccountDailySnapshot`, `FinalizeAccountDailySnapshot`; OpenReply `follower-history`; `INV-M 1.6, 8.8`).
 * One snapshot per account per UTC day: read once a day, carried forward at 23:30 (and recovered at 00:30) when the day has no
 * observation, never inventing history. A first read on Instagram rebuilds the last 30 days from the network's daily deltas.
 */
import type {SocialAccount} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import {asCollectionError} from './AnalyticsErrors.js';
import {type ContextResolver, resolveCollectorContext} from './AnalyticsCredentials.js';
import {type AccountIdentity, lastKnownFollowers, resolveAccountKey, toDate, writeAccountSnapshot} from './AnalyticsStorage.js';
import {type CollectorAccount, collectorFor, isIncludedInAnalytics} from './CollectorRegistry.js';
import {day, list, record, text} from './collectors/common.js';
import {registerCollectors} from './collectors/register.js';
import type {CollectorContext, FollowerCollector} from './collectors/types.js';
import {endOfUtcDay, nextReadWindow} from './SyncCadence.js';

export const MAX_FOLLOWER_ATTEMPTS = 6;
export const FOLLOWER_BACKFILL_DAYS = 30;
const DAY = 86_400_000;

export const collectorAccountOf = (account: SocialAccount): CollectorAccount => ({
  id: account.id,
  workspaceId: account.workspaceId,
  platform: account.platform,
  platformUserId: account.platformUserId,
  scopes: Array.isArray(account.scopes) ? (account.scopes as string[]) : [],
  metaLogin: account.metaLogin,
  meta: account.meta,
});

export const identityOf = (account: SocialAccount): AccountIdentity => ({
  id: account.id,
  workspaceId: account.workspaceId,
  platform: account.platform,
  platformUserId: account.platformUserId,
  metaLogin: account.metaLogin,
  username: account.username,
  displayName: account.displayName,
  avatarUrl: account.avatarUrl,
});

export type FollowerOutcome =
  | {status: 'written'; backfilled: number}
  | {status: 'skipped'; reason: 'not-eligible' | 'already-observed' | 'not-connected' | 'no-collector'}
  | {status: 'retry'; retryAt: Date; category: string}
  | {status: 'failed'; category: string};

export interface FollowerDeps {
  now: () => Date;
  context: ContextResolver;
  log: {warn: (message: string, data?: unknown) => void};
}

export const defaultFollowerDeps = (): FollowerDeps => ({now: () => new Date(), context: account => resolveCollectorContext(account), log: {warn: (message, data) => console.warn(message, data)}});

/**
 * Rebuilds the totals of the days before the first observation from the network's daily follower deltas, walking back from the
 * current total (`total[d-1] = total[d] - delta[d]`) and stopping when the count would go negative (OpenReply `follower-history`).
 */
export function reconstructFromDeltas(currentTotal: number, today: string, deltas: ReadonlyArray<{date: string; value: number}>): Array<{date: string; followers: number}> {
  const byDate = new Map(deltas.map(entry => [entry.date, entry.value]));
  const rows: Array<{date: string; followers: number}> = [];
  let total = currentTotal;
  for (let at = toDate(today).getTime(); at > toDate(today).getTime() - FOLLOWER_BACKFILL_DAYS * DAY; at -= DAY) {
    const date = new Date(at).toISOString().slice(0, 10);
    const delta = byDate.get(date);
    if (delta === undefined) break;
    total -= delta;
    if (total < 0) break;
    rows.push({date: new Date(at - DAY).toISOString().slice(0, 10), followers: total});
  }
  return rows;
}

/** Instagram's `follower_count` insight: one delta per day, at most 30 days (the metric is absent under 100 followers). */
async function instagramDeltas(context: CollectorContext, account: CollectorAccount, now: Date): Promise<Array<{date: string; value: number}> | null> {
  const until = Math.floor(now.getTime() / 1000);
  const since = until - FOLLOWER_BACKFILL_DAYS * 86_400;
  const response = await context.client.get(`${context.baseUrl}/${account.platformUserId}/insights`, {metric: 'follower_count', period: 'day', since: String(since), until: String(until)});
  if (response.failed) return null;
  const row = record(list(record(response.json()).data)[0]);
  const values = list(row.values).map(record);
  const out = values.map(entry => ({date: text(entry.end_time)?.slice(0, 10) ?? '', value: Number(entry.value)})).filter(entry => entry.date !== '' && Number.isFinite(entry.value));
  // The delta stamped with `end_time` D belongs to the day that ended there: the day before, so it is keyed by D.
  return out.length === 0 ? null : out;
}

/** Writes the rebuilt days without touching a day that was observed. Only the first read of an Instagram account does it. */
async function backfillInstagram(context: CollectorContext, account: SocialAccount, accountKey: string, followers: number, now: Date): Promise<number> {
  const deltas = await instagramDeltas(context, collectorAccountOf(account), now).catch(() => null);
  if (!deltas) return 0;
  let written = 0;
  for (const row of reconstructFromDeltas(followers, day(now), deltas)) {
    const taken = await prisma.analyticsAccountDailySnapshot.findUnique({where: {socialAccountKey_date: {socialAccountKey: accountKey, date: toDate(row.date)}}, select: {id: true}});
    if (taken) continue;
    await writeAccountSnapshot({account: identityOf(account), accountKey, date: row.date, followers: row.followers, provenance: 'actual', precision: 'estimated', now});
    written += 1;
  }
  return written;
}

/** The daily follower read of one account (`CollectAccountDailySnapshot`). */
export async function collectAccountDaily(accountId: string, attempt = 0, deps: FollowerDeps = defaultFollowerDeps()): Promise<FollowerOutcome> {
  registerCollectors();
  const account = await prisma.socialAccount.findUnique({where: {id: accountId}});
  if (!account || account.status !== 'CONNECTED') return {status: 'skipped', reason: 'not-connected'};
  if (!isIncludedInAnalytics(account.platform)) return {status: 'skipped', reason: 'not-eligible'};
  const collector = collectorFor<FollowerCollector>('followers', collectorAccountOf(account));
  if (!collector) return {status: 'skipped', reason: 'no-collector'};

  const now = deps.now();
  const today = day(now);
  const accountKey = await resolveAccountKey(account);
  // The identity (not the channel row) carries the day: reconnecting keeps today's snapshot without another read.
  const taken = await prisma.analyticsAccountDailySnapshot.findUnique({where: {socialAccountKey_date: {socialAccountKey: accountKey, date: toDate(today)}}, select: {provenance: true}});
  if (taken?.provenance === 'actual') return {status: 'skipped', reason: 'already-observed'};

  try {
    const context = await deps.context(account);
    const reading = await collector.collect(context);
    const firstRead = (await prisma.analyticsAccountDailySnapshot.count({where: {socialAccountKey: accountKey}})) === 0;
    await writeAccountSnapshot({account: identityOf(account), accountKey, date: today, followers: reading.followers, provenance: 'actual', precision: reading.precision, providerObservedAt: now, now});
    const backfilled = firstRead && account.platform === 'INSTAGRAM' && reading.followers !== null ? await backfillInstagram(context, account, accountKey, reading.followers, now) : 0;
    return {status: 'written', backfilled};
  } catch (caught) {
    const error = asCollectionError(caught);
    if (!error) throw caught;
    // A refused credential or permission is logged only: a results read never disconnects an otherwise connected channel.
    if (!error.isTransient && error.category !== 'delayed') {
      deps.log.warn('Follower read failed', {accountId, category: error.category});
      return {status: 'failed', category: error.category};
    }
    if (attempt + 1 >= MAX_FOLLOWER_ATTEMPTS) return {status: 'failed', category: error.category};
    const retryAt = nextReadWindow(now, now, {retryAt: error.retryAt});
    if (!retryAt || retryAt > endOfUtcDay(now)) return {status: 'failed', category: error.category};
    return {status: 'retry', retryAt, category: error.category};
  }
}

/** `FinalizeAccountDailySnapshot`: copies the last known total over a day without an actual one; no history, no row. */
export async function finalizeAccountDay(accountId: string, date: string, now = new Date()): Promise<'carried' | 'skipped'> {
  const account = await prisma.socialAccount.findUnique({where: {id: accountId}});
  if (!account || account.status !== 'CONNECTED' || !isIncludedInAnalytics(account.platform)) return 'skipped';
  const accountKey = await resolveAccountKey(account);
  const existing = await prisma.analyticsAccountDailySnapshot.findUnique({where: {socialAccountKey_date: {socialAccountKey: accountKey, date: toDate(date)}}, select: {provenance: true}});
  if (existing?.provenance === 'actual') return 'skipped';
  const previous = await lastKnownFollowers(accountKey, new Date(toDate(date).getTime() - DAY).toISOString().slice(0, 10));
  if (!previous || previous.followersCount === null) return 'skipped';
  await writeAccountSnapshot({
    account: identityOf(account),
    accountKey,
    date,
    followers: Number(previous.followersCount),
    provenance: 'carried_forward',
    precision: previous.precision as 'exact',
    providerObservedAt: previous.providerObservedAt,
    now,
  });
  return 'carried';
}

export const ELIGIBLE_BATCH = 200;

/** Visits every connected account of a network that has results, `ELIGIBLE_BATCH` at a time by id cursor. */
export async function forEachEligibleAccount(visit: (account: {id: string; platform: string}) => Promise<void>, batch = ELIGIBLE_BATCH): Promise<number> {
  let cursor: string | undefined;
  let visited = 0;
  for (;;) {
    const accounts = await prisma.socialAccount.findMany({
      where: {status: 'CONNECTED', platform: {in: ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST']}},
      select: {id: true, platform: true},
      orderBy: {id: 'asc'},
      take: batch,
      ...(cursor ? {cursor: {id: cursor}, skip: 1} : {}),
    });
    if (accounts.length === 0) return visited;
    for (const account of accounts) await visit(account);
    visited += accounts.length;
    cursor = accounts.at(-1)!.id;
    if (accounts.length < batch) return visited;
  }
}
