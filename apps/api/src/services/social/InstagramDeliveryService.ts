import {Prisma, type WebhookEvent} from '@plunk/db';
import {InstagramWorkflowSchemas} from '@plunk/shared';

import {prisma} from '../../database/prisma.js';
import {WorkflowEntryService} from '../WorkflowEntryService.js';

import {getInstagramAutomationOwner} from './InstagramAutomationOwnership.js';
import {matchInstagramTrigger} from './InstagramTriggerMatcher.js';
import {
  groupInstagramAccountsByWorkspace,
  INSTAGRAM_PLATFORM,
  instagramAccountAliases,
  instagramIdentityFilter,
  parseInstagramDelivery,
  resolveInstagramAccount,
  type InstagramDeliveryEvent,
} from './InstagramWebhookService.js';

const DELIVERY_BATCH_SIZE = 100;

export interface InstagramDeliverySignal {
  eventName: 'instagram.postback' | 'instagram.seen';
  eventKey: string;
  socialAccountId: string;
  networkUserId: string;
  ownerEpoch: number;
  occurredAt: string;
  receivedAt: string;
  messageId?: string;
  payload?: string;
  watermark?: string;
}

type Route = {
  accountId?: string;
  socialAccountId?: string;
  ownerEpoch?: number | null;
  occurredAt?: string;
  receivedAt?: string;
};

function routeOf(row: WebhookEvent): Route {
  const payload = row.payload;
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Route : {};
}

async function finish(
  tx: Prisma.TransactionClient,
  row: WebhookEvent,
  reason: string | null,
  payload: Prisma.InputJsonObject = {},
) {
  const route = routeOf(row);
  await tx.webhookEvent.update({
    where: {id: row.id},
    data: {
      status: 'PROCESSED',
      processedAt: new Date(),
      errorMessage: reason,
      payload: {
        ...(route.occurredAt ? {occurredAt: route.occurredAt} : {}),
        ...(route.receivedAt ? {receivedAt: route.receivedAt} : {}),
        ...payload,
      },
    },
  });
}

async function recordInteraction(
  tx: Prisma.TransactionClient,
  socialAccountId: string,
  event: InstagramDeliveryEvent,
  receivedAt: Date,
) {
  if (event.source === 'COMMENT' || event.source === 'SEEN') return;
  const identity = {socialAccountId, networkUserId: event.networkUserId};
  const lastEventAt = event.occurredAt > receivedAt ? receivedAt : event.occurredAt;
  const interaction = {lastEventAt, kind: event.source};
  const inserted = await tx.instagramLastInteraction.createMany({data: {...identity, ...interaction}, skipDuplicates: true});
  if (inserted.count === 0) {
    await tx.instagramLastInteraction.updateMany({
      where: {...identity, lastEventAt: {lt: lastEventAt}},
      data: interaction,
    });
  }
}

type TriggerEvent = Extract<InstagramDeliveryEvent, {source: 'COMMENT' | 'DM' | 'STORY_REPLY'}>;
type Match = {id: string; publishedVersionId: string; matchedKeyword: string | null; hasPublicReply: boolean; hasAutomatedDm: boolean};

async function* matchWorkflows(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  socialAccountId: string,
  event: TriggerEvent,
): AsyncGenerator<Match> {
  let cursor: {publishedAt: Date; workflowId: string} | undefined;
  for (;;) {
    const published = await tx.workflowVersion.findMany({
      where: {
        publishedFor: {is: {workspaceId, enabled: true, triggerType: 'INSTAGRAM'}},
        entryConfig: {path: ['triggerConfig', 'socialAccountId'], equals: socialAccountId},
        ...(cursor ? {OR: [
          {publishedAt: {gt: cursor.publishedAt}},
          {publishedAt: cursor.publishedAt, workflowId: {gt: cursor.workflowId}},
        ]} : {}),
      },
      orderBy: [{publishedAt: 'asc'}, {workflowId: 'asc'}],
      take: DELIVERY_BATCH_SIZE,
      select: {
        id: true,
        workflowId: true,
        publishedAt: true,
        entryConfig: true,
        nextReelBinding: {select: {mediaId: true}},
        steps: {
          where: {type: {in: ['INSTAGRAM_PUBLIC_REPLY', 'INSTAGRAM_DM', 'INSTAGRAM_FOLLOW_GATE']}},
          select: {type: true},
          distinct: ['type'],
        },
      },
    });
    for (const version of published) {
      const config = InstagramWorkflowSchemas.trigger.safeParse(
        (version.entryConfig as {triggerConfig?: unknown} | null)?.triggerConfig,
      );
      if (!config.success) continue;
      const match = matchInstagramTrigger(config.data, event, version.nextReelBinding?.mediaId);
      if (match.matched) yield {
        id: version.workflowId,
        publishedVersionId: version.id,
        matchedKeyword: match.matchedKeyword,
        hasPublicReply: event.source === 'COMMENT' && version.steps.some(step => step.type === 'INSTAGRAM_PUBLIC_REPLY'),
        hasAutomatedDm: version.steps.some(step => step.type !== 'INSTAGRAM_PUBLIC_REPLY'),
      };
    }
    if (published.length < DELIVERY_BATCH_SIZE) return;
    cursor = published[published.length - 1];
  }
}

/** Shared by webhook and polling. The caller holds the current owner lock for the entry transaction. */
export async function enterInstagramWorkflows(
  tx: Prisma.TransactionClient,
  owner: NonNullable<Awaited<ReturnType<typeof getInstagramAutomationOwner>>>,
  event: TriggerEvent,
  receivedAt: Date,
  publicReplyAlreadySeen = false,
) {
  const socialAccountId = owner.account.id;
  const ownerEpoch = owner.channel.epoch;
  const commentId = event.source === 'COMMENT' ? event.sourceEventKey.slice('comment:'.length) : null;
  const executionIds: string[] = [];
  const matches: Array<{workflowId: string; matchedKeyword: string | null}> = [];
  let matched = false;
  let entered = false;
  let firstMatch: Match | undefined;
  let hasDmWinner = false;

  async function enter(match: Match, allowAutomatedDm: boolean) {
    if (!allowAutomatedDm && !match.hasPublicReply) return;
    if (publicReplyAlreadySeen && commentId) {
      const tracked = await tx.dmLog.findUnique({
        where: {workflowId_commentId: {workflowId: match.id, commentId}},
        select: {socialAccountId: true},
      });
      // Leave manually answered, untracked comments alone, as in OpenReply.
      // Existing runs keep their send state, including any pending private operation.
      if (tracked?.socialAccountId !== socialAccountId) return;
    }
    const result = await WorkflowEntryService.enterSocial(match, {
      socialAccountId,
      networkUserId: event.networkUserId,
      networkUsername: event.networkUsername,
      sourceEventKey: event.sourceEventKey,
      ownerEpoch,
      context: {instagram: {
        socialAccountId,
        eventKey: event.sourceEventKey,
        ownerEpoch,
        receivedAt: receivedAt.toISOString(),
        occurredAt: event.occurredAt.toISOString(),
        source: event.source,
        matchedKeyword: match.matchedKeyword,
        allowAutomatedDm,
        ...(event.source === 'COMMENT' ? {
          commentId,
          mediaId: event.mediaId,
          ...(event.originalMediaId ? {originalMediaId: event.originalMediaId} : {}),
          ...(publicReplyAlreadySeen ? {publicReplyAlreadySeen: true} : {}),
        } : {messageId: event.sourceEventKey.slice('message:'.length)}),
      }},
    }, tx);
    if (result.entered) {
      entered = true;
      if (executionIds.length < DELIVERY_BATCH_SIZE) executionIds.push(result.execution.id);
    }
  }

  for await (const match of matchWorkflows(tx, owner.account.workspaceId, socialAccountId, event)) {
    matched = true;
    if (owner.channel.mode === 'SHADOW') {
      if (matches.length < DELIVERY_BATCH_SIZE) matches.push({workflowId: match.id, matchedKeyword: match.matchedKeyword});
      continue;
    }
    if (!hasDmWinner && match.hasAutomatedDm) {
      if (firstMatch) await enter(firstMatch, false);
      firstMatch = undefined;
      hasDmWinner = true;
      await enter(match, true);
    } else if (!hasDmWinner && !firstMatch) {
      firstMatch = match;
    } else {
      await enter(match, false);
    }
  }
  if (firstMatch) await enter(firstMatch, true);
  return {matched, entered, executionIds, matches};
}

async function processDelivery(
  tx: Prisma.TransactionClient,
  row: WebhookEvent,
  account: {id: string; platformUserId: string; meta: Prisma.JsonValue; connectedAt: Date},
  receivedAt: Date,
) {
  const workspaceId = row.workspaceId!;
  const route = routeOf(row);
  const reception = {receivedAt: receivedAt.toISOString()};
  if (route.ownerEpoch === null || (route.socialAccountId && route.socialAccountId !== account.id) ||
      account.connectedAt > receivedAt) {
    return finish(tx, row, 'NOT_CURRENT_OWNER', reception);
  }

  const parsed = parseInstagramDelivery(row.payload, receivedAt, instagramAccountAliases(account));
  if ('reason' in parsed) return finish(tx, row, parsed.reason, reception);
  const {event} = parsed;
  const timing = {...reception, occurredAt: event.occurredAt.toISOString()};
  const owner = await getInstagramAutomationOwner(tx, {
    platformUserId: account.platformUserId,
    workspaceId,
    socialAccountId: account.id,
    ownerEpoch: route.ownerEpoch,
    occurredAt: event.occurredAt > receivedAt ? receivedAt : event.occurredAt,
  }, 'match');
  if (!owner || owner.account.connectedAt > receivedAt) {
    return finish(tx, row, 'NOT_CURRENT_OWNER', timing);
  }
  const ownerEpoch = owner.channel.epoch;

  // The ownership lock serializes this check across workers, including canonical and app-scoped retries.
  const duplicate = await tx.webhookEvent.findFirst({
    where: {
      workspaceId,
      createdAt: {gte: owner.channel.activatedAt ?? receivedAt},
      kind: 'DELIVERY',
      status: 'PROCESSED',
      AND: [
        {payload: {path: ['socialAccountId'], equals: account.id}},
        {payload: {path: ['eventKey'], equals: event.sourceEventKey}},
      ],
    },
    select: {id: true},
  });
  if (duplicate) return finish(tx, row, 'DUPLICATE_EVENT', timing);

  const receipt = {
    socialAccountId: account.id,
    eventKey: event.sourceEventKey,
    ownerEpoch,
    ...timing,
  };
  const shadow = owner.channel.mode === 'SHADOW';

  if (event.source === 'POSTBACK' || event.source === 'SEEN') {
    if (shadow) return finish(tx, row, 'SHADOW_SIGNAL', receipt);
    await recordInteraction(tx, account.id, event, receivedAt);
    const signal = {
      ...receipt,
      eventName: event.source === 'POSTBACK' ? 'instagram.postback' : 'instagram.seen',
      networkUserId: event.networkUserId,
      ...(event.messageId ? {messageId: event.messageId} : {}),
      ...(event.source === 'POSTBACK' ? {payload: event.payload} : {}),
      ...(event.source === 'SEEN' && event.watermark ? {watermark: event.watermark} : {}),
    } satisfies InstagramDeliverySignal;
    return finish(tx, row, null, {...receipt, signal});
  }

  if (!shadow) {
    await recordInteraction(tx, account.id, event, receivedAt);
    if (event.source === 'COMMENT' && (event.adId || event.originalMediaId)) {
      const where = {socialAccountId: account.id, adId: event.adId ?? event.mediaId};
      const mediaId = event.originalMediaId ?? event.mediaId;
      await tx.instagramAdMediaMapping.upsert({
        where: {socialAccountId_adId: where},
        create: {...where, mediaId, commentMediaId: event.mediaId},
        update: event.originalMediaId ? {mediaId, commentMediaId: event.mediaId} : {commentMediaId: event.mediaId},
      });
    }
  }

  const {matched, entered, matches, executionIds} = await enterInstagramWorkflows(tx, owner, event, receivedAt);
  if (shadow) return finish(tx, row, matched ? 'SHADOW_MATCH' : 'NO_MATCH', {...receipt, matches});
  return finish(tx, row, entered ? null : matched ? 'NO_NEW_ENTRY' : 'NO_MATCH', {...receipt, executionIds});
}

export const InstagramDeliveryService = {
  async drainBatch(limit = DELIVERY_BATCH_SIZE): Promise<number> {
    return prisma.$transaction(async tx => {
      const ids = await tx.$queryRaw<{id: string}[]>`
        SELECT "id" FROM "webhook_events"
        WHERE "kind" = 'DELIVERY' AND "status" = 'PENDING' AND "object" = 'instagram'
        ORDER BY "createdAt", "id"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      `;
      if (!ids.length) return 0;

      const rows = await tx.webhookEvent.findMany({
        where: {id: {in: ids.map(({id}) => id)}},
        orderBy: [{createdAt: 'asc'}, {id: 'asc'}],
      });
      const accountIds = [...new Set(rows.flatMap(row => {
        const {accountId} = routeOf(row);
        return typeof accountId === 'string' ? [accountId] : [];
      }))];
      const workspaceIds = [...new Set(rows.flatMap(row => row.workspaceId ? [row.workspaceId] : []))];
      const accounts = await tx.socialAccount.findMany({
        where: {
          workspaceId: {in: workspaceIds},
          platform: {equals: INSTAGRAM_PLATFORM, mode: 'insensitive'},
          status: 'CONNECTED',
          ...instagramIdentityFilter(accountIds),
        },
        select: {id: true, workspaceId: true, platformUserId: true, meta: true, connectedAt: true},
      });
      const accountsByWorkspace = groupInstagramAccountsByWorkspace(accounts);
      const routed = rows.map(row => ({
        row,
        account: resolveInstagramAccount(accountsByWorkspace.get(row.workspaceId ?? '') ?? [], routeOf(row).accountId ?? ''),
      }));

      // Every worker acquires ownership locks in the same order, regardless of delivery order.
      routed.sort((a, b) => (a.account?.platformUserId ?? '').localeCompare(b.account?.platformUserId ?? ''));
      for (const {row, account} of routed) {
        if (!row.workspaceId || !account) {
          await finish(tx, row, 'NO_ACCOUNT');
          continue;
        }
        // Stage 2 deliveries have a fan-out timestamp. Prefer the original ingress reception.
        const receivedAtText = routeOf(row).receivedAt;
        const ingress = receivedAtText ? null : await tx.webhookEvent.findUnique({
          where: {deliveryKey: row.deliveryKey.slice(0, -(row.workspaceId.length + 1))},
          select: {createdAt: true},
        });
        const receivedAt = receivedAtText ? new Date(receivedAtText) : ingress?.createdAt;
        if (!receivedAt || !Number.isFinite(receivedAt.getTime())) {
          await finish(tx, row, 'UNKNOWN_RECEPTION');
          continue;
        }
        await processDelivery(tx, row, account, receivedAt);
      }
      return rows.length;
    }, {isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30_000});
  },

  async drain(batchSize = DELIVERY_BATCH_SIZE, maxBatches = 500): Promise<number> {
    let total = 0;
    for (let i = 0; i < maxBatches; i++) {
      const handled = await this.drainBatch(batchSize);
      total += handled;
      if (handled < batchSize) break;
    }
    return total;
  },
};
