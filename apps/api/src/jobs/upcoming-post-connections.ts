/**
 * Warns the workspace owner before a scheduled post reaches a connection that is already broken (TryPost
 * `social:check-upcoming-connections` and `VerifyUpcomingPostConnections`). Every 15 minutes the sweep finds workspaces with a
 * post scheduled within the hour; one job per workspace (unique for 15 minutes) verifies each distinct channel once, marks a
 * dead token as expired and e-mails the owner one "posts at risk" message for the posts it claimed.
 */
import {Prisma} from '@plunk/db';
import type {Post, SocialAccount} from '@plunk/db';
import {PostAtRiskEmail, postMailText} from '@plunk/email';
import type {Queue} from 'bullmq';
import React from 'react';
import signale from 'signale';

import {DASHBOARD_URI} from '../app/constants.js';
import {loadInstagramConfig} from '../app/instagramConfig.js';
import {prisma} from '../database/prisma.js';
import {wantsEmailFor} from '../services/NotificationPreferences.js';
import {notify} from '../services/notifications/Notifications.js';
import {accountDisplayName, networkLabelOf} from '../services/posts/PostPublication.js';
import {mailPlatformUser} from '../services/publishing/PostNotifications.js';
import {PlatformUnavailableError, TokenExpiredError} from '../services/publishing/PublishErrors.js';
import {markAccountTokenExpired, verifyPublishCredentials} from '../services/publishing/PublishCredentials.js';

export const UPCOMING_SWEEP_JOB = 'check-upcoming';
export const UPCOMING_VERIFY_JOB = 'verify-upcoming';
export const UPCOMING_SWEEP_SCHEDULER_ID = 'post-upcoming-connections';
export const UPCOMING_SWEEP_EVERY_MS = 15 * 60_000;
/** `$timeout` and `$uniqueFor` of the TryPost job, in seconds: the unique window covers the timeout, up to the full cadence. */
export const UPCOMING_JOB_TIMEOUT_SECONDS = 120;
export const UPCOMING_UNIQUE_FOR_SECONDS = 900;

const MINUTE = 60_000;
/** How long to wait before telling about an account already known broken, even when new posts keep entering the window. */
export const RENOTIFY_COOLDOWN_MINUTES = 60;
/** After a break, another process (the maintenance sweep, a token refresh) has probably announced it: stay quiet this long. */
export const RECENTLY_DISCONNECTED_GRACE_MINUTES = 5;
/** How long a successful verification is trusted. */
export const VERIFIED_WITHIN_MINUTES = 40;
/** The nearest post must be this close before an API call is spent on verifying its channel. */
export const VERIFY_LEAD_MINUTES = 30;
const WINDOW_MS = 60 * MINUTE;
const DAY_MS = 24 * 60 * MINUTE;

type AtRiskPost = Pick<Post, 'id' | 'scheduledAt' | 'socialAccountId'>;
export interface AtRiskGroup {
  accountId: string;
  postIds: string[];
}

export interface UpcomingDeps {
  now: () => Date;
  /** `ConnectionVerifier::verify`: throws {@link TokenExpiredError} for a dead token, {@link PlatformUnavailableError} for an outage. */
  verify: (account: SocialAccount) => Promise<void>;
  /** `markAsTokenExpired`: false when another process changed the account first. */
  markExpired: (accountId: string, message: string) => Promise<boolean>;
  loadPosts: (workspaceId: string, now: Date) => Promise<AtRiskPost[]>;
  loadAccount: (accountId: string) => Promise<SocialAccount | null>;
  /** E-mails the owner about the claimed posts (`SendNotification` with `PostAtRisk`). */
  notify: (workspaceId: string, ownerId: string, postIds: string[]) => Promise<void>;
}

/** The posts the job looks at (TryPost `atRiskPosts`): scheduled within the hour, not yet sent, with a channel, and not warned in the last day. */
export const atRiskWhere = (now: Date) => ({
  status: 'scheduled' as const,
  scheduledAt: {gte: now, lte: new Date(now.getTime() + WINDOW_MS)},
  publishStatus: 'pending' as const,
  socialAccountId: {not: null},
  OR: [{connectionWarningSentAt: null}, {connectionWarningSentAt: {lt: new Date(now.getTime() - DAY_MS)}}],
});

export const defaultUpcomingDeps = (): UpcomingDeps => ({
  now: () => new Date(),
  verify: async account => {
    const config = loadInstagramConfig();
    if (config === null) throw new PlatformUnavailableError('Instagram is not configured');
    await verifyPublishCredentials(account, config);
  },
  markExpired: markAccountTokenExpired,
  loadPosts: (workspaceId, now) =>
    prisma.post.findMany({where: {workspaceId, ...atRiskWhere(now)}, select: {id: true, scheduledAt: true, socialAccountId: true}, orderBy: {id: 'asc'}}),
  loadAccount: accountId => prisma.socialAccount.findUnique({where: {id: accountId}}),
  notify: notifyOwnerAtRisk,
});

const clock = (at: Date, timezone: string): string => {
  try {
    return new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timezone}).format(at);
  } catch {
    return new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC'}).format(at);
  }
};

/**
 * The e-mail (TryPost `PostAtRisk`): subject and preview carry the count seen when the posts were claimed; the posts are read
 * again here, grouped by channel, with the times in the channel's zone. A post whose channel is gone is left out. Null when the
 * recipient turned this e-mail off or the workspace or user no longer exists.
 */
export async function buildAtRiskEmail(workspaceId: string, ownerId: string, postIds: string[], count = postIds.length) {
  const [workspace, owner, posts] = await Promise.all([
    prisma.workspace.findUnique({where: {id: workspaceId}, select: {name: true}}),
    prisma.user.findUnique({where: {id: ownerId}, select: {email: true, notificationPreference: true}}),
    prisma.post.findMany({where: {id: {in: postIds}}, include: {socialAccount: true}, orderBy: [{scheduledAt: 'asc'}, {id: 'asc'}]}),
  ]);
  if (!workspace || !owner || !wantsEmailFor(owner.notificationPreference, 'post_at_risk')) return null;
  const byAccount = new Map<string, typeof posts>();
  for (const post of posts) {
    if (!post.socialAccount) continue;
    byAccount.set(post.socialAccount.id, [...(byAccount.get(post.socialAccount.id) ?? []), post]);
  }
  const groups = [...byAccount.values()].map(group => {
    const account = group[0]!.socialAccount!;
    return {
      channelName: accountDisplayName(account, account.platform),
      networkLabel: networkLabelOf(account.platform),
      postCount: group.length,
      times: group.map(post => clock(post.scheduledAt!, account.timezone)).join(', '),
      timezone: account.timezone,
    };
  });
  return {
    to: owner.email,
    subject: postMailText('en', 'post_at_risk.subject', {count, workspace: workspace.name}, count),
    element: React.createElement(PostAtRiskEmail, {workspaceName: workspace.name, groups, url: `${DASHBOARD_URI}/settings?tab=social`}),
  };
}

async function notifyOwnerAtRisk(workspaceId: string, ownerId: string, postIds: string[]): Promise<void> {
  const email = await buildAtRiskEmail(workspaceId, ownerId, postIds);
  if (!email) return;
  await notify({type: 'post_at_risk', userId: ownerId, subjectId: workspaceId, data: {count: postIds.length}});
  await mailPlatformUser(email.to, email.subject, email.element);
}

const recentlyDisconnected = (account: Pick<SocialAccount, 'disconnectedAt'>, now: Date): boolean =>
  account.disconnectedAt !== null && account.disconnectedAt.getTime() > now.getTime() - RECENTLY_DISCONNECTED_GRACE_MINUTES * MINUTE;

const recentlyWarnedAbout = async (accountId: string, now: Date): Promise<boolean> =>
  (await prisma.post.count({where: {socialAccountId: accountId, connectionWarningSentAt: {gte: new Date(now.getTime() - RENOTIFY_COOLDOWN_MINUTES * MINUTE)}}})) > 0;

/** `VerifyUpcomingPostConnections::handle` for one workspace. */
export async function verifyUpcomingPostConnections(workspaceId: string, deps: UpcomingDeps = defaultUpcomingDeps()): Promise<void> {
  const workspace = await prisma.workspace.findUnique({where: {id: workspaceId}, select: {id: true}});
  if (!workspace) return;
  const now = deps.now();
  const posts = await deps.loadPosts(workspaceId, now);
  if (posts.length === 0) return;

  const byAccount = new Map<string, AtRiskPost[]>();
  for (const post of posts) {
    if (post.socialAccountId === null) continue;
    byAccount.set(post.socialAccountId, [...(byAccount.get(post.socialAccountId) ?? []), post]);
  }

  const atRisk: AtRiskGroup[] = [];
  for (const [accountId, group] of byAccount) {
    // The account may have been hard-deleted since the posts were read: nothing left to verify or warn about.
    const account = await deps.loadAccount(accountId);
    if (!account) continue;
    const groupIds = group.map(post => post.id);

    if (account.status === 'TOKEN_EXPIRED' || account.status === 'DISCONNECTED') {
      if ((await recentlyWarnedAbout(account.id, now)) || recentlyDisconnected(account, now)) continue;
      // Already known broken from an earlier run: do not verify again, only warn about the posts that entered the window since.
      atRisk.push({accountId, postIds: groupIds});
      continue;
    }

    if (account.lastVerifiedAt && account.lastVerifiedAt.getTime() > now.getTime() - VERIFIED_WITHIN_MINUTES * MINUTE) continue;
    const nearest = Math.min(...group.map(post => post.scheduledAt!.getTime()));
    if (nearest > now.getTime() + VERIFY_LEAD_MINUTES * MINUTE) continue;

    try {
      await deps.verify(account);
      await prisma.socialAccount.updateMany({where: {id: account.id}, data: {lastVerifiedAt: deps.now()}});
    } catch (error) {
      if (error instanceof PlatformUnavailableError) {
        signale.warn('[UPCOMING-CONNECTIONS] Check skipped: platform unavailable', account.id);
        continue;
      }
      if (error instanceof TokenExpiredError) {
        try {
          const current = await deps.loadAccount(account.id);
          // Another process (the maintenance sweep, a token refresh) already found and announced this break.
          if (!current || (current.status !== 'CONNECTED' && recentlyDisconnected(current, now))) continue;
          const changed = await deps.markExpired(account.id, error.message);
          const after = await deps.loadAccount(account.id);
          // Lost the race for the status: look again on the next run instead of warning.
          if (!changed || !after || after.status !== 'TOKEN_EXPIRED') {
            signale.warn('[UPCOMING-CONNECTIONS] Could not mark the account expired, deferring', account.id);
            continue;
          }
        } catch (markError) {
          signale.error('[UPCOMING-CONNECTIONS] Failed to mark the account expired', account.id, markError instanceof Error ? markError.name : markError);
          continue;
        }
        atRisk.push({accountId, postIds: groupIds});
        continue;
      }
      // Unknown error: do not mark the account as broken, try again next run.
      signale.error('[UPCOMING-CONNECTIONS] Failed to verify the connection', account.id, error instanceof Error ? error.name : error);
    }
  }
  if (atRisk.length === 0) return;

  const owner = await prisma.membership.findFirst({where: {workspaceId, role: 'OWNER'}, orderBy: {createdAt: 'asc'}, select: {userId: true}});
  // No owner to tell: leave the posts unwarned so a later run can pick them up once there is one.
  if (!owner) return;

  const wanted = atRisk.flatMap(group => group.postIds);
  // Conditioned on the same "unwarned" window the main query used, under row locks in id order, so an overlapping run never
  // claims a row twice; only what this run claimed is told.
  const claimed = await prisma.$transaction(async tx => {
    const rows = await tx.$queryRaw<{id: string}[]>`
      SELECT "id" FROM "posts"
      WHERE "id" IN (${Prisma.join(wanted)})
        AND ("connectionWarningSentAt" IS NULL OR "connectionWarningSentAt" < ${new Date(now.getTime() - DAY_MS)})
      ORDER BY "id" FOR UPDATE`;
    if (rows.length === 0) return [] as string[];
    await tx.post.updateMany({where: {id: {in: rows.map(row => row.id)}}, data: {connectionWarningSentAt: deps.now()}});
    return rows.map(row => row.id);
  });
  if (claimed.length === 0) return;
  const claimedSet = new Set(claimed);
  const postIds = [...new Set(atRisk.flatMap(group => group.postIds.filter(id => claimedSet.has(id))))];
  await deps.notify(workspaceId, owner.userId, postIds);
}

/** `social:check-upcoming-connections`: one job per workspace with a post inside the window and not yet warned. */
export async function checkUpcomingPostConnections(enqueue: (workspaceId: string) => Promise<void>, now = new Date()): Promise<number> {
  const rows = await prisma.post.findMany({where: atRiskWhere(now), distinct: ['workspaceId'], select: {workspaceId: true}});
  for (const {workspaceId} of rows) await enqueue(workspaceId);
  return rows.length;
}

export const upcomingJobId = (workspaceId: string): string => `${UPCOMING_VERIFY_JOB}.${workspaceId}`;

/** `ShouldBeUnique` per workspace: the id repeats for a workspace, and the finished job is kept for the unique window. */
export const upcomingJobOptions = (workspaceId: string) => ({
  jobId: upcomingJobId(workspaceId),
  attempts: 1,
  removeOnComplete: {age: UPCOMING_UNIQUE_FOR_SECONDS},
  removeOnFail: {age: UPCOMING_UNIQUE_FOR_SECONDS},
});

export const enqueueUpcomingVerification = (queue: Pick<Queue, 'add'>) => async (workspaceId: string): Promise<void> => {
  await queue.add(UPCOMING_VERIFY_JOB, {workspaceId}, upcomingJobOptions(workspaceId));
};
