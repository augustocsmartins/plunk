/**
 * Where results are written (TryPost `UpsertAnalyticsPublication`, `WritePublicationDailySnapshot`, `WriteAccountDailySnapshot`,
 * `ResolveAnalyticsAccountKey`; `INV-M §4`). One row per remote post, one snapshot per post per day, one follower snapshot per
 * account per day. Same-day readings merge field by field and a measured value is never erased.
 */
import {Prisma} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import type {DiscoveredPublication, MetricsReading} from './collectors/types.js';
import {mergeMetrics, type MetricMap, type MetricPrecision, projectColumns, withEngagements} from './metrics.js';

export interface AccountIdentity {
  id: string;
  workspaceId: string;
  platform: string;
  platformUserId: string;
  metaLogin?: string | null;
  username?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
}

export const networkOf = (platform: string): string => platform.toLowerCase();
/** `instagram` (Instagram Login) and `instagram-facebook` (Facebook Login) are the same network. */
export const variantOf = (account: Pick<AccountIdentity, 'platform' | 'metaLogin'>): string => (account.platform === 'INSTAGRAM' && account.metaLogin === 'UNIFIED' ? 'instagram-facebook' : networkOf(account.platform));
export const toDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

/** The stable identity of the account: the key of its latest snapshot or publication, else its id, so history survives a reconnect. */
export async function resolveAccountKey(account: Pick<AccountIdentity, 'id' | 'workspaceId' | 'platform' | 'platformUserId'>): Promise<string> {
  const where = {workspaceId: account.workspaceId, network: networkOf(account.platform), platformUserId: account.platformUserId};
  const snapshot = await prisma.analyticsAccountDailySnapshot.findFirst({where, orderBy: {date: 'desc'}, select: {socialAccountKey: true}});
  if (snapshot) return snapshot.socialAccountKey;
  const publication = await prisma.analyticsPublication.findFirst({where, orderBy: {providerPublishedAt: 'desc'}, select: {socialAccountKey: true}});
  return publication?.socialAccountKey ?? account.id;
}

const json = (value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull => (value === null || value === undefined ? Prisma.JsonNull : (value as Prisma.InputJsonValue));
const objectOf = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export interface UpsertPublicationInput {
  account: AccountIdentity;
  accountKey: string;
  discovered: DiscoveredPublication;
  origin: 'plunk' | 'external';
  postId?: string | null;
  now?: Date;
}

/** Creates or refreshes the publication of a remote post; a post of ours keeps its origin and its link. */
export async function upsertPublication(input: UpsertPublicationInput) {
  const {account, accountKey, discovered, origin} = input;
  const now = input.now ?? new Date();
  const where = {socialAccountKey_remoteId: {socialAccountKey: accountKey, remoteId: discovered.remoteId}};
  const existing = await prisma.analyticsPublication.findUnique({where});
  const identity = {accountDisplayName: account.displayName ?? null, accountUsername: account.username ?? null, accountAvatarUrl: account.avatarUrl ?? null};
  // A network that does not report the type (TikTok, YouTube) leaves the type of a post of ours as published (a Short stays a Short).
  const keepType = existing?.origin === 'plunk' && discovered.contentTypeReported === false;
  const fields = {
    contentType: keepType ? existing!.contentType : discovered.contentType,
    providerContentType: discovered.providerContentType ?? null,
    permalink: discovered.permalink ?? null,
    excerpt: discovered.excerpt ?? null,
    previewMetadata: json(discovered.previewMetadata),
  };
  if (!existing) {
    return prisma.analyticsPublication.create({
      data: {
        workspaceId: account.workspaceId,
        socialAccountId: account.id,
        socialAccountKey: accountKey,
        postId: input.postId ?? null,
        network: networkOf(account.platform),
        platformUserId: account.platformUserId,
        platform: variantOf(account),
        remoteId: discovered.remoteId,
        providerPublishedAt: discovered.publishedAt ?? now,
        origin,
        availability: 'available',
        firstSeenAt: now,
        lastSeenAt: now,
        providerSyncedAt: now,
        providerMetadata: json(discovered.providerMetadata),
        ...identity,
        ...fields,
      },
    });
  }
  const mergedMetadata = {...objectOf(existing.providerMetadata), ...objectOf(discovered.providerMetadata)};
  return prisma.analyticsPublication.update({
    where: {id: existing.id},
    data: {
      socialAccountId: account.id,
      lastSeenAt: now,
      providerSyncedAt: now,
      // A post of ours is never demoted to external, and the link to the Plunk post is kept once made.
      origin: existing.origin === 'plunk' ? 'plunk' : origin,
      ...(input.postId && !existing.postId ? {postId: input.postId} : {}),
      providerMetadata: Object.keys(mergedMetadata).length === 0 ? Prisma.JsonNull : (mergedMetadata as Prisma.InputJsonValue),
      ...identity,
      ...fields,
    },
  });
}

/** Merges provider data (a poll's result) into the publication's metadata. */
export async function mergePublicationMetadata(publicationId: string, patch: Record<string, unknown>): Promise<void> {
  const row = await prisma.analyticsPublication.findUnique({where: {id: publicationId}, select: {providerMetadata: true}});
  if (!row) return;
  await prisma.analyticsPublication.update({where: {id: publicationId}, data: {providerMetadata: {...objectOf(row.providerMetadata), ...patch} as Prisma.InputJsonValue}});
}

export interface SnapshotResult {
  date: string;
  merged: MetricMap;
}

/**
 * The publication's snapshot of one day: a unique `[publicationId, date]` upsert in a transaction that retries when a concurrent
 * write wins the insert. Provider metadata of the reading is merged into the publication in the same step.
 */
export async function writePublicationSnapshot(publicationId: string, date: string, reading: MetricsReading, now = new Date()): Promise<SnapshotResult> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async tx => {
        const existing = await tx.analyticsPublicationDailySnapshot.findUnique({where: {publicationId_date: {publicationId, date: toDate(date)}}});
        // The engagement is always derived from what the day now holds, so a stale derived value never outlives a fuller reading.
        const {engagements: _stale, ...before} = (existing?.metrics as MetricMap | null) ?? {};
        const merged = withEngagements(mergeMetrics(before, reading.metrics));
        const columns = projectColumns(merged);
        const data = {metrics: merged as unknown as Prisma.InputJsonValue, collectedAt: now, providerObservedAt: reading.providerObservedAt ?? existing?.providerObservedAt ?? null, ...columns};
        if (existing) await tx.analyticsPublicationDailySnapshot.update({where: {id: existing.id}, data});
        else await tx.analyticsPublicationDailySnapshot.create({data: {publicationId, date: toDate(date), ...data}});
        if (reading.providerMetadata) {
          const row = await tx.analyticsPublication.findUnique({where: {id: publicationId}, select: {providerMetadata: true}});
          await tx.analyticsPublication.update({where: {id: publicationId}, data: {providerMetadata: {...objectOf(row?.providerMetadata), ...reading.providerMetadata} as Prisma.InputJsonValue}});
        }
        return {date, merged};
      });
    } catch (error) {
      if (attempt < 2 && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
      throw error;
    }
  }
}

export interface AccountSnapshotInput {
  account: AccountIdentity;
  accountKey: string;
  date: string;
  followers: number | null;
  provenance: 'actual' | 'carried_forward';
  precision: MetricPrecision;
  providerObservedAt?: Date | null;
  now?: Date;
}

/** An `actual` observation is never replaced by a `carried_forward` one; a carried one gives way to the actual of the day. */
export async function writeAccountSnapshot(input: AccountSnapshotInput) {
  const {account, accountKey, date} = input;
  const where = {socialAccountKey_date: {socialAccountKey: accountKey, date: toDate(date)}};
  const existing = await prisma.analyticsAccountDailySnapshot.findUnique({where});
  if (existing?.provenance === 'actual' && input.provenance === 'carried_forward') return existing;
  const data = {
    workspaceId: account.workspaceId,
    socialAccountId: account.id,
    network: networkOf(account.platform),
    platformUserId: account.platformUserId,
    platform: variantOf(account),
    accountDisplayName: account.displayName ?? null,
    accountUsername: account.username ?? null,
    accountAvatarUrl: account.avatarUrl ?? null,
    followersCount: input.followers === null ? null : BigInt(input.followers),
    provenance: input.provenance,
    precision: input.precision,
    providerObservedAt: input.providerObservedAt ?? null,
    collectedAt: input.now ?? new Date(),
  };
  return prisma.analyticsAccountDailySnapshot.upsert({where, create: {socialAccountKey: accountKey, date: toDate(date), ...data}, update: data});
}

/** The measured follower count last known for the account before (or on) a day. */
export async function lastKnownFollowers(accountKey: string, until: string) {
  return prisma.analyticsAccountDailySnapshot.findFirst({where: {socialAccountKey: accountKey, date: {lte: toDate(until)}, followersCount: {not: null}}, orderBy: {date: 'desc'}});
}
