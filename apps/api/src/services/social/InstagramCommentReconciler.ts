import {Prisma, type InstagramCommentScanMedia, type InstagramCommentSweep} from '@plunk/db';
import {InstagramWorkflowSchemas} from '@plunk/shared';

import {loadInstagramConfig} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';

import {type InstagramAdapter, InstagramAdapterError, instagramAdapterForAccount} from './InstagramAdapter.js';
import {getInstagramAutomationOwner} from './InstagramAutomationOwnership.js';
import {enterInstagramWorkflows} from './InstagramDeliveryService.js';
import type {InstagramReconciliationScope} from './InstagramNextReelService.js';
import {instagramAccountAliases} from './InstagramWebhookService.js';
import {decryptSocialToken} from './socialTokenCrypto.js';

export const INSTAGRAM_RECONCILIATION_EVERY_MS = 5 * 60_000;
const LOOKBACK_MS = 72 * 60 * 60_000;
const ROUND_LIMIT = 30;
const PAGE_SIZE = 50;
const RECENT_MEDIA_LIMIT = 10;
const MAX_DISCOVERY_PAGES = 20;
const MAX_CANDIDATES_PER_RUN = 200;

type Owner = NonNullable<Awaited<ReturnType<typeof getInstagramAutomationOwner>>>;
type Media = {mediaId: string; originalMediaId?: string | null};
type Transport = {adapter: InstagramAdapter; token: string; aliases: string[]; since: Date};

async function commitPage(
  scope: InstagramReconciliationScope,
  sweep: InstagramCommentSweep,
  update: (tx: Prisma.TransactionClient, owner: Owner) => Promise<Prisma.InstagramCommentSweepUpdateInput>,
) {
  return prisma.$transaction(async tx => {
    const owner = await getInstagramAutomationOwner(tx, scope, 'match');
    if (!owner) return null;
    const current = await tx.instagramCommentSweep.findUnique({where: {socialAccountId: scope.socialAccountId}});
    if (!current || current.epoch !== sweep.epoch || current.revision !== sweep.revision) return null;
    return tx.instagramCommentSweep.update({
      where: {socialAccountId: scope.socialAccountId},
      data: {...await update(tx, owner), revision: {increment: 1}},
    });
  }, {timeout: 15_000});
}

async function addMedia(tx: Prisma.TransactionClient, socialAccountId: string, media: Media[]) {
  if (!media.length) return;
  await tx.instagramCommentScanMedia.createMany({data: media.map(item => ({...item, socialAccountId})), skipDuplicates: true});
}

async function discoverScopes(scope: InstagramReconciliationScope, sweep: InstagramCommentSweep) {
  const versions = await prisma.workflowVersion.findMany({
    where: {
      publishedFor: {is: {workspaceId: scope.workspaceId, enabled: true, triggerType: 'INSTAGRAM'}},
      entryConfig: {path: ['triggerConfig', 'socialAccountId'], equals: scope.socialAccountId},
      ...(sweep.discoveryCursor ? {id: {gt: sweep.discoveryCursor}} : {}),
    },
    orderBy: {id: 'asc'},
    take: PAGE_SIZE,
    select: {id: true, entryConfig: true, nextReelBinding: {select: {mediaId: true}}},
  });
  let scanRecentMedia = sweep.scanRecentMedia;
  const media: Media[] = [];
  for (const version of versions) {
    const parsed = InstagramWorkflowSchemas.trigger.safeParse(
      (version.entryConfig as {triggerConfig?: unknown} | null)?.triggerConfig,
    );
    if (!parsed.success || !parsed.data.commentScope) continue;
    const commentScope = parsed.data.commentScope;
    if (commentScope.type === 'ANY') scanRecentMedia = true;
    const mediaId = commentScope.type === 'POST' ? commentScope.mediaId : version.nextReelBinding?.mediaId;
    if (mediaId) media.push({mediaId});
  }
  return commitPage(scope, sweep, async tx => {
    await addMedia(tx, scope.socialAccountId, media);
    return versions.length === PAGE_SIZE
      ? {scanRecentMedia, discoveryCursor: versions[versions.length - 1]!.id}
      : {scanRecentMedia, discoveryCursor: null, phase: scanRecentMedia ? 'RECENT_MEDIA' : 'ADS'};
  });
}

async function discoverRecentMedia(scope: InstagramReconciliationScope, sweep: InstagramCommentSweep, transport: Transport) {
  const page = await transport.adapter.listMedia(transport.token, scope.platformUserId, {limit: RECENT_MEDIA_LIMIT});
  return commitPage(scope, sweep, async tx => {
    await addMedia(tx, scope.socialAccountId, page.data.map(media => ({mediaId: media.id})));
    return {phase: 'ADS'};
  });
}

async function discoverAds(scope: InstagramReconciliationScope, sweep: InstagramCommentSweep) {
  const ads = await prisma.$queryRaw<Array<{adId: string; mediaId: string; originalMediaId: string | null}>>`
    SELECT a."adId", COALESCE(a."commentMediaId", a."adId") AS "mediaId",
      NULLIF(a."mediaId", COALESCE(a."commentMediaId", a."adId")) AS "originalMediaId"
    FROM "instagram_ad_media_mappings" a
    WHERE a."socialAccountId" = ${scope.socialAccountId}
      AND a."adId" > ${sweep.discoveryCursor ?? ''}
      AND (${sweep.scanRecentMedia} OR EXISTS (
        SELECT 1 FROM "instagram_comment_scan_media" m
        WHERE m."socialAccountId" = a."socialAccountId" AND m."mediaId" = a."mediaId" AND m."originalMediaId" IS NULL
      ))
    ORDER BY a."adId" ASC
    LIMIT ${PAGE_SIZE}
  `;
  return commitPage(scope, sweep, async tx => {
    const originals = new Map<string, string | null>();
    for (const ad of ads) {
      originals.set(ad.mediaId, ad.originalMediaId ?? originals.get(ad.mediaId) ?? null);
    }
    if (originals.size) {
      const rows = [...originals].map(([mediaId, originalMediaId]) =>
        Prisma.sql`(${scope.socialAccountId}, ${mediaId}, ${originalMediaId})`);
      await tx.$executeRaw`
        INSERT INTO "instagram_comment_scan_media" ("socialAccountId", "mediaId", "originalMediaId")
        VALUES ${Prisma.join(rows)}
        ON CONFLICT ("socialAccountId", "mediaId")
        DO UPDATE SET "originalMediaId" = COALESCE(EXCLUDED."originalMediaId", "instagram_comment_scan_media"."originalMediaId")
      `;
    }
    return ads.length === PAGE_SIZE
      ? {discoveryCursor: ads[ads.length - 1]!.adId}
      : {discoveryCursor: null, phase: 'COMMENTS'};
  });
}

async function fetchComments(
  scope: InstagramReconciliationScope,
  sweep: InstagramCommentSweep,
  media: InstagramCommentScanMedia,
  transport: Transport,
) {
  const {adapter, token, aliases, since} = transport;
  const page = await adapter.listComments(token, media.mediaId, {after: media.cursor ?? undefined, limit: PAGE_SIZE})
    .catch((error: unknown) => {
      // A removed post or an inaccessible ad cannot hold up scanning every other post.
      if (error instanceof InstagramAdapterError && error.code === 'REQUEST_REJECTED' && error.metaCode === 100) return null;
      throw error;
    });
  const candidates: Prisma.InstagramCommentCandidateCreateManyInput[] = [];
  let lastTimestamp: number | undefined;
  for (const comment of page?.data ?? []) {
    const time = Date.parse(comment.timestamp ?? '');
    if (!Number.isFinite(time)) continue;
    lastTimestamp = time;
    if (time < since.getTime()) continue;
    if (time > sweep.startedAt.getTime() || !comment.from?.id || aliases.includes(comment.from.id)) continue;
    candidates.push({
      socialAccountId: scope.socialAccountId,
      commentId: comment.id,
      mediaId: media.mediaId,
      originalMediaId: media.originalMediaId,
      authorId: comment.from.id,
      authorUsername: comment.from.username,
      text: comment.text?.trim() ?? '',
      occurredAt: new Date(time),
      ownerReplied: (comment.replies?.data ?? []).some(reply => !!reply.from && aliases.includes(reply.from.id)),
    });
  }
  return commitPage(scope, sweep, async (tx, owner) => {
    if (candidates.length) {
      await tx.instagramCommentCandidate.createMany({data: candidates, skipDuplicates: true});
      const replied = candidates.filter(candidate => candidate.ownerReplied);
      if (replied.length) {
        await tx.instagramCommentCandidate.updateMany({
          where: {socialAccountId: scope.socialAccountId, commentId: {in: replied.map(candidate => candidate.commentId)}},
          data: {ownerReplied: true},
        });
        // A send may already be queued by a webhook. Record the observation as soon as this page commits.
        if (owner.channel.mode === 'ACTIVE') {
          const observedAt = new Date();
          await tx.instagramObservedCommentReply.createMany({
            data: replied.map(({commentId}) => ({socialAccountId: scope.socialAccountId, commentId, observedAt})),
            skipDuplicates: true,
          });
          await tx.dmLog.updateMany({
            where: {
              socialAccountId: scope.socialAccountId,
              commentId: {in: replied.map(candidate => candidate.commentId)},
              publicReplySentAt: null,
              publicReplyDeliveryUnconfirmed: false,
            },
            data: {publicReplySentAt: observedAt},
          });
        }
      }
    }
    const reachedCutoff = lastTimestamp !== undefined && lastTimestamp < since.getTime();
    const cursor = reachedCutoff ? null : page?.nextCursor ?? null;
    await tx.instagramCommentScanMedia.update({
      where: {socialAccountId_mediaId: {socialAccountId: scope.socialAccountId, mediaId: media.mediaId}},
      // A rejected saved cursor is reopened at the head. A rejected first page is skipped.
      data: {cursor, complete: !cursor && (page !== null || !media.cursor)},
    });
    return {};
  });
}

async function admitPage(
  scope: InstagramReconciliationScope,
  sweep: InstagramCommentSweep,
  now: Date,
  limit: number,
  admittedInWindow: number,
) {
  let admitted = 0;
  let examined = 0;
  const next = await commitPage(scope, sweep, async (tx, owner) => {
    const candidates = await tx.instagramCommentCandidate.findMany({
      where: {socialAccountId: scope.socialAccountId},
      orderBy: [{occurredAt: 'asc'}, {commentId: 'asc'}],
      take: limit,
    });
    for (const candidate of candidates) {
      if (!owner.channel.activatedAt || candidate.occurredAt < owner.channel.activatedAt ||
          now.getTime() - candidate.occurredAt.getTime() > LOOKBACK_MS) continue;
      const result = await enterInstagramWorkflows(tx, owner, {
        source: 'COMMENT',
        sourceEventKey: `comment:${candidate.commentId}`,
        occurredAt: candidate.occurredAt,
        networkUserId: candidate.authorId,
        networkUsername: candidate.authorUsername ?? undefined,
        mediaId: candidate.mediaId,
        originalMediaId: candidate.originalMediaId ?? undefined,
        text: candidate.text,
      }, now, candidate.ownerReplied);
      if (result.entered) admitted++;
    }
    examined = candidates.length;
    await tx.instagramCommentCandidate.deleteMany({
      where: {socialAccountId: scope.socialAccountId, commentId: {in: candidates.map(candidate => candidate.commentId)}},
    });
    if (examined < limit) {
      await tx.instagramCommentScanMedia.deleteMany({where: {socialAccountId: scope.socialAccountId}});
    }
    return {
      ...(examined < limit ? {completedAt: now} : {}),
      ...(admitted ? {
        admitted: admittedInWindow + admitted,
        admissionAt: admittedInWindow > 0 ? sweep.admissionAt : now,
      } : {}),
    };
  });
  return {next, admitted, examined};
}

/** Persist each page before asking Meta for the next one; admit across all media oldest first. */
export async function reconcileInstagramComments(scope: InstagramReconciliationScope, now = new Date()): Promise<number> {
  const config = loadInstagramConfig();
  if (!config) return 0;
  const initial = await prisma.$transaction(async tx => {
    const owner = await getInstagramAutomationOwner(tx, scope, 'match');
    if (!owner?.account.accessToken || !owner.channel.activatedAt) return null;
    const current = await tx.instagramCommentSweep.findUnique({where: {socialAccountId: scope.socialAccountId}});
    if (current?.epoch === scope.ownerEpoch) {
      if (!current.completedAt) return {owner, sweep: current};
      if (now.getTime() - current.startedAt.getTime() < INSTAGRAM_RECONCILIATION_EVERY_MS) return null;
      const sweep = await tx.instagramCommentSweep.update({
        where: {socialAccountId: scope.socialAccountId},
        data: {
          revision: {increment: 1}, startedAt: now, completedAt: null, phase: 'SCOPES',
          discoveryCursor: null, scanRecentMedia: false,
        },
      });
      return {owner, sweep};
    }
    if (current) await tx.instagramCommentSweep.delete({where: {socialAccountId: scope.socialAccountId}});
    const sweep = await tx.instagramCommentSweep.create({
      data: {socialAccountId: scope.socialAccountId, epoch: scope.ownerEpoch, startedAt: now},
    });
    return {owner, sweep};
  });
  if (!initial) return 0;
  const {owner} = initial;
  const adapter = instagramAdapterForAccount(config, owner.account);
  if (!adapter) return 0;
  const transport = {
    adapter,
    token: decryptSocialToken(owner.account.accessToken!, config.tokenEncryptionKey),
    aliases: instagramAccountAliases(owner.account),
    since: new Date(Math.max(initial.sweep.startedAt.getTime() - LOOKBACK_MS, owner.channel.activatedAt!.getTime())),
  };

  let sweep: InstagramCommentSweep | null = initial.sweep;
  for (let i = 0; sweep && sweep.phase !== 'ADMIT' && i < MAX_DISCOVERY_PAGES; i++) {
    switch (sweep.phase) {
      case 'SCOPES':
        sweep = await discoverScopes(scope, sweep);
        break;
      case 'RECENT_MEDIA':
        sweep = await discoverRecentMedia(scope, sweep, transport);
        break;
      case 'ADS':
        sweep = await discoverAds(scope, sweep);
        break;
      case 'COMMENTS': {
        const media = await prisma.instagramCommentScanMedia.findFirst({
          where: {socialAccountId: scope.socialAccountId, complete: false}, orderBy: {mediaId: 'asc'},
        });
        sweep = media ? await fetchComments(scope, sweep, media, transport)
          : await commitPage(scope, sweep, async () => ({phase: 'ADMIT'}));
        break;
      }
      default:
        throw new Error('Invalid Instagram comment sweep phase');
    }
  }

  let admitted = 0;
  let examined = 0;
  while (sweep?.phase === 'ADMIT' && !sweep.completedAt && examined < MAX_CANDIDATES_PER_RUN) {
    const activeWindow = sweep.admissionAt && now.getTime() - sweep.admissionAt.getTime() < INSTAGRAM_RECONCILIATION_EVERY_MS;
    const admittedInWindow = activeWindow ? sweep.admitted : 0;
    const limit = Math.min(ROUND_LIMIT - admittedInWindow, MAX_CANDIDATES_PER_RUN - examined);
    if (limit <= 0) break;
    const page = await admitPage(scope, sweep, now, limit, admittedInWindow);
    sweep = page.next;
    admitted += page.admitted;
    examined += page.examined;
  }
  // Public observations live beyond the poll scan so scheduled sends can still see them.
  await prisma.$executeRaw`
    DELETE FROM "instagram_observed_comment_replies" WHERE ("socialAccountId", "commentId") IN (
      SELECT "socialAccountId", "commentId" FROM "instagram_observed_comment_replies"
      WHERE "socialAccountId" = ${scope.socialAccountId} AND "observedAt" < ${new Date(now.getTime() - 8 * 24 * 60 * 60_000)}
      ORDER BY "observedAt" LIMIT ${PAGE_SIZE}
    )
  `;
  return admitted;
}
