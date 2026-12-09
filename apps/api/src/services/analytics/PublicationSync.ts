/**
 * Discovery and backfill of a channel's publications (TryPost `BootstrapAccountAnalytics`, `AbstractPublicationSync`,
 * `AdvanceAnalyticsSyncState`; `INV-M 1.4`). Two states per account: `publication_backfill` (target: 365 days) and
 * `publication_discovery` (incremental, starting `PUBLICATION_DISCOVERY_OVERLAP_HOURS` before the high-water mark). One call
 * reads one page; the job queue chains the pages, backing off on transient failures. Importing posts made outside Plunk is the
 * `onPage` hook (task G3).
 */
import {createHash} from 'node:crypto';

import type {AnalyticsSyncState, Prisma, SocialAccount} from '@plunk/db';

import {PUBLICATION_DISCOVERY_OVERLAP_HOURS} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {importExternalPosts} from '../posts/ImportExternalPosts.js';
import {ChannelPermissions} from '../social/ChannelPermissions.js';
import {AnalyticsCollectionError, asCollectionError} from './AnalyticsErrors.js';
import {type ContextResolver, resolveCollectorContext} from './AnalyticsCredentials.js';
import {resolveAccountKey, upsertPublication} from './AnalyticsStorage.js';
import {collectorFor, isIncludedInAnalytics} from './CollectorRegistry.js';
import {registerCollectors} from './collectors/register.js';
import type {DiscoveredPublication, PublicationCollector} from './collectors/types.js';
import {collectorAccountOf, identityOf} from './FollowerSync.js';
import {BACKFILL_DAYS, MAX_SYNC_RESCHEDULES, STUCK_BACKFILL_HOURS, syncBackoff} from './SyncCadence.js';
import {subjectOf} from './collectors/common.js';

export type SyncCollector = 'publication_backfill' | 'publication_discovery';
export const SYNC_STATUSES = ['pending', 'running', 'partial', 'complete', 'provider_limited', 'failed', 'paused'] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];
const TERMINAL: readonly string[] = ['complete', 'partial', 'provider_limited', 'failed'];
const MAX_CURSOR_RESETS = 3;
const HOUR = 3_600_000;

export const isTerminal = (status: string): boolean => TERMINAL.includes(status);

/** The identity of an account on a network, 64 hex characters, stable across reconnects and distinct across workspaces. */
export const identityKey = (workspaceId: string, network: string, platformUserId: string): string => createHash('sha256').update(`${workspaceId}|${network}|${platformUserId}`).digest('hex');

interface Checkpoint {
  cursor?: string | null;
  seenCount?: number;
  undated?: number;
  resets?: number;
  reschedules?: number;
  /** Epoch ms of the newest post the run has seen; becomes the high-water mark when the run ends. */
  newestAt?: number;
}
const checkpointOf = (state: Pick<AnalyticsSyncState, 'checkpoint'>): Checkpoint => (state.checkpoint !== null && typeof state.checkpoint === 'object' ? (state.checkpoint as Checkpoint) : {});

/** Creates the two states of an account (idempotent): the backfill and the incremental discovery. */
export async function bootstrapAccountAnalytics(accountId: string, now = new Date()): Promise<void> {
  const account = await prisma.socialAccount.findUnique({where: {id: accountId}});
  if (!account || !isIncludedInAnalytics(account.platform)) return;
  const network = account.platform.toLowerCase();
  const key = identityKey(account.workspaceId, network, account.platformUserId);
  for (const collector of ['publication_backfill', 'publication_discovery'] as const) {
    const where = {identityKey_collector: {identityKey: key, collector}};
    const existing = await prisma.analyticsSyncState.findUnique({where});
    if (existing) {
      if (existing.socialAccountId !== account.id) await prisma.analyticsSyncState.update({where: {id: existing.id}, data: {socialAccountId: account.id}});
      continue;
    }
    await prisma.analyticsSyncState.create({
      data: {
        socialAccountId: account.id,
        workspaceId: account.workspaceId,
        network,
        platformUserId: account.platformUserId,
        identityKey: key,
        collector,
        status: 'pending',
        targetSince: collector === 'publication_backfill' ? new Date(now.getTime() - BACKFILL_DAYS * 24 * HOUR) : null,
      },
    });
  }
}

export interface PageOutcome {
  status: 'advanced' | 'finished' | 'retry' | 'failed' | 'skipped' | 'paused';
  /** Page of the same state to run next. */
  next?: boolean;
  retryInSeconds?: number;
  /** Publications first seen on the page that have no snapshot yet: their first read is queued. */
  newPublicationIds?: string[];
  category?: string;
  finalStatus?: SyncStatus;
}

export interface SyncDeps {
  now: () => Date;
  context: ContextResolver;
  /** Imports the page's posts made outside Plunk (task G3); unset until then. */
  onPage?: (account: SocialAccount, publications: DiscoveredPublication[]) => Promise<void>;
  overlapHours: number;
}

/** Posts made outside Plunk become posts of the workspace once their page is stored (task G3); a failure here never fails the sync. */
const importPage = async (account: SocialAccount): Promise<void> => {
  try {
    await importExternalPosts(account);
  } catch {
    // The next page or run imports them.
  }
};

export const defaultSyncDeps = (): SyncDeps => ({now: () => new Date(), context: account => resolveCollectorContext(account), overlapHours: PUBLICATION_DISCOVERY_OVERLAP_HOURS, onPage: importPage});

const historyGranted = (account: SocialAccount): boolean => ChannelPermissions.permits(subjectOf(collectorAccountOf(account)), 'post_history');

/** A post of ours already knows its remote id: the discovered row is the same publication, not an import. */
async function postFor(account: SocialAccount, remoteId: string) {
  return prisma.post.findFirst({where: {socialAccountId: account.id, platformPostId: remoteId, origin: 'plunk'}, select: {id: true}});
}

/** One page of a state: read, store, advance the cursor, and decide whether the run is over. */
export async function advanceSyncState(accountId: string, collectorName: SyncCollector, deps: SyncDeps = defaultSyncDeps()): Promise<PageOutcome> {
  registerCollectors();
  const account = await prisma.socialAccount.findUnique({where: {id: accountId}});
  if (!account || account.status !== 'CONNECTED' || !isIncludedInAnalytics(account.platform)) return {status: 'skipped'};
  const collector = collectorFor<PublicationCollector>('publications', collectorAccountOf(account));
  if (!collector) return {status: 'skipped'};
  await bootstrapAccountAnalytics(account.id, deps.now());
  const key = identityKey(account.workspaceId, account.platform.toLowerCase(), account.platformUserId);
  const state = await prisma.analyticsSyncState.findUnique({where: {identityKey_collector: {identityKey: key, collector: collectorName}}});
  if (!state) return {status: 'skipped'};

  // Discovery waits for the backfill to be over.
  if (collectorName === 'publication_discovery') {
    const backfill = await prisma.analyticsSyncState.findUnique({where: {identityKey_collector: {identityKey: key, collector: 'publication_backfill'}}, select: {status: true}});
    if (backfill && !isTerminal(backfill.status)) return {status: 'skipped'};
  }
  // Without the history scope nothing is asked: the state is paused (discovery) or ends provider limited (backfill).
  if (!historyGranted(account)) {
    const status: SyncStatus = collectorName === 'publication_backfill' ? 'provider_limited' : 'paused';
    await prisma.analyticsSyncState.update({where: {id: state.id}, data: {status, lastErrorCategory: 'permission'}});
    return {status: 'paused', finalStatus: status, category: 'permission'};
  }

  const now = deps.now();
  const checkpoint = checkpointOf(state);
  const firstPage = !checkpoint.cursor;
  const cutoff = collectorName === 'publication_backfill' ? state.targetSince : state.highWatermarkAt ? new Date(state.highWatermarkAt.getTime() - deps.overlapHours * HOUR) : state.targetSince ?? new Date(now.getTime() - BACKFILL_DAYS * 24 * HOUR);
  await prisma.analyticsSyncState.update({where: {id: state.id}, data: {status: 'running'}});

  try {
    const context = await deps.context(account);
    const page = await collector.page(context, {cursor: checkpoint.cursor ?? null, cutoff, firstPage});
    const accountKey = await resolveAccountKey(account);
    const fresh: string[] = [];
    for (const discovered of page.publications) {
      if (!discovered.publishedAt) continue;
      const post = await postFor(account, discovered.remoteId);
      const before = await prisma.analyticsPublication.findUnique({where: {socialAccountKey_remoteId: {socialAccountKey: accountKey, remoteId: discovered.remoteId}}, select: {id: true, availability: true, _count: {select: {snapshots: true}}}});
      const row = await upsertPublication({account: identityOf(account), accountKey, discovered, origin: post ? 'plunk' : 'external', postId: post?.id ?? null, now});
      if (!before || before._count.snapshots === 0) fresh.push(row.id);
      // Seen again on the network after being found gone: restored (D5 reconciliation reads this).
      if (before?.availability === 'deleted') await prisma.analyticsPublication.update({where: {id: row.id}, data: {availability: 'available', metricFailures: 0}});
    }
    await deps.onPage?.(account, page.publications);

    const dates = page.publications.map(p => p.publishedAt!.getTime());
    const oldest = dates.length > 0 ? new Date(Math.min(...dates)) : null;
    const newest = dates.length > 0 ? new Date(Math.max(...dates)) : null;
    const seen = (checkpoint.seenCount ?? 0) + page.publications.length;
    const undated = (checkpoint.undated ?? 0) + page.undated;
    const reachedTarget = collector.canStopAtTarget && (page.reachedCutoff || (cutoff !== null && oldest !== null && oldest <= cutoff));
    const over = page.exhausted || page.nextCursor === null || reachedTarget;
    // The watermark only moves when the run reaches its last page: a run that fails on a later page starts over from the old one.
    const newestSeen = Math.max(checkpoint.newestAt ?? 0, newest?.getTime() ?? 0);
    const data: Prisma.AnalyticsSyncStateUpdateInput = {
      oldestReachedAt: oldest && (!state.oldestReachedAt || oldest < state.oldestReachedAt) ? oldest : undefined,
      lastErrorCategory: null,
    };
    if (!over) {
      await prisma.analyticsSyncState.update({where: {id: state.id}, data: {...data, status: 'running', checkpoint: {...checkpoint, cursor: page.nextCursor, seenCount: seen, undated, reschedules: 0, newestAt: newestSeen}}});
      return {status: 'advanced', next: true, newPublicationIds: fresh};
    }
    if (newestSeen > 0 && (!state.highWatermarkAt || newestSeen > state.highWatermarkAt.getTime())) data.highWatermarkAt = new Date(newestSeen);
    // Over: provider limited if a row had no date, else partial if the grant limited the run, else complete.
    const finalStatus: SyncStatus = undated > 0 ? 'provider_limited' : 'complete';
    await prisma.analyticsSyncState.update({where: {id: state.id}, data: {...data, status: finalStatus, lastSuccessAt: now, checkpoint: {seenCount: seen, undated, cursor: null}}});
    return {status: 'finished', finalStatus, newPublicationIds: fresh};
  } catch (caught) {
    const error = asCollectionError(caught);
    if (!error) {
      await prisma.analyticsSyncState.update({where: {id: state.id}, data: {status: 'pending'}});
      throw caught;
    }
    return handleFailure(state, checkpoint, error, now);
  }
}

async function handleFailure(state: AnalyticsSyncState, checkpoint: Checkpoint, error: AnalyticsCollectionError, now: Date): Promise<PageOutcome> {
  if (error.category === 'invalid_cursor') {
    const resets = (checkpoint.resets ?? 0) + 1;
    if (resets <= MAX_CURSOR_RESETS) {
      await prisma.analyticsSyncState.update({where: {id: state.id}, data: {status: 'pending', checkpoint: {...checkpoint, cursor: null, resets}}});
      return {status: 'advanced', next: true, category: 'invalid_cursor'};
    }
  }
  if (error.isTransient) {
    const reschedules = (checkpoint.reschedules ?? 0) + 1;
    if (reschedules <= MAX_SYNC_RESCHEDULES) {
      await prisma.analyticsSyncState.update({where: {id: state.id}, data: {status: 'pending', lastErrorCategory: error.category, checkpoint: {...checkpoint, reschedules}}});
      return {status: 'retry', retryInSeconds: syncBackoff(reschedules - 1, now, error.retryAt), category: error.category};
    }
    await prisma.analyticsSyncState.update({where: {id: state.id}, data: {status: 'failed', lastErrorCategory: 'queue_failed'}});
    return {status: 'failed', category: 'queue_failed', finalStatus: 'failed'};
  }
  // A missing permission ends the run provider limited (the network lets less through); other failures end it failed.
  const finalStatus: SyncStatus = error.category === 'permission' ? 'provider_limited' : 'failed';
  await prisma.analyticsSyncState.update({where: {id: state.id}, data: {status: finalStatus, lastErrorCategory: error.category}});
  return {status: 'failed', category: error.category, finalStatus};
}

/**
 * Rearms a finished discovery for a new run and resumes a backfill left pending too long (`DispatchPublicationDiscovery`).
 * Returns the `{accountId, collector}` pairs to queue.
 */
export async function dueSyncRuns(accountId: string, now = new Date()): Promise<SyncCollector[]> {
  const account = await prisma.socialAccount.findUnique({where: {id: accountId}});
  if (!account || account.status !== 'CONNECTED' || !isIncludedInAnalytics(account.platform)) return [];
  await bootstrapAccountAnalytics(accountId, now);
  const key = identityKey(account.workspaceId, account.platform.toLowerCase(), account.platformUserId);
  const states = await prisma.analyticsSyncState.findMany({where: {identityKey: key}});
  const backfill = states.find(s => s.collector === 'publication_backfill');
  const discovery = states.find(s => s.collector === 'publication_discovery');
  if (backfill && !isTerminal(backfill.status)) {
    const stuck = backfill.status === 'pending' && now.getTime() - backfill.updatedAt.getTime() > STUCK_BACKFILL_HOURS * HOUR;
    // A fresh pending backfill is started once; a running one is left to its own pages unless it was left for hours.
    return backfill.status === 'running' && !stuck ? [] : backfill.status === 'pending' || stuck ? ['publication_backfill'] : [];
  }
  if (!discovery) return [];
  if (!historyGranted(account)) {
    await prisma.analyticsSyncState.update({where: {id: discovery.id}, data: {status: 'paused', lastErrorCategory: 'permission'}});
    return [];
  }
  if (discovery.status === 'running') return [];
  if (discovery.status !== 'pending') await prisma.analyticsSyncState.update({where: {id: discovery.id}, data: {status: 'pending', checkpoint: {cursor: null}}});
  return ['publication_discovery'];
}
