
import type {InstagramSendKind, InstagramSendOperation, Prisma, SocialAccount} from '@plunk/db';
import {InstagramWorkflowSchemas} from '@plunk/shared';
import signale from 'signale';

import {type InstagramConfig, loadInstagramConfig} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {BadRequest} from '../../exceptions/index.js';
import {
  instagramAdapterForAccount,
  INSTAGRAM_REQUEST_TIMEOUT_MS,
  type InstagramMessageContent,
  type InstagramMessageReceipt,
} from './InstagramAdapter.js';
import {getInstagramAutomationOwner, lockInstagramIdentity} from './InstagramAutomationOwnership.js';
import {
  ACCOUNT_BLOCK_PAUSE_MS,
  classifySendError,
  HOUR_MS,
  isMessagingWindowOpen,
  MAX_HOLD_MS,
  MAX_SEND_ATTEMPTS,
  PRE_CALL_RETRY_MS,
  PRIVATE_REPLY_HOURLY_CAP,
  PRIVATE_REPLY_WINDOW_MS,
  privateReplyIntervalMs,
  RATE_LIMIT_PAUSE_JITTER_MS,
  RATE_LIMIT_PAUSE_MS,
  textOnlyContent,
  THREAD_REFUSAL_BURST,
  THREAD_REFUSAL_WINDOW_MS,
} from './InstagramSendPolicy.js';
import {decryptSocialToken} from './socialTokenCrypto.js';

const TX = {isolationLevel: 'ReadCommitted'} as const;
/** SENT, RESERVED and UNCERTAIN count against the cap and the spacing; released or failed ones do not. */
const COUNTED = ['RESERVED', 'SENT', 'UNCERTAIN'] as const;

export const INSTAGRAM_SEND_TERMINAL_STATUSES = ['SENT', 'FAILED', 'UNCERTAIN', 'CANCELLED'] as const;

/** Global, durable key: one private reply per professional account and comment, whatever the Workspace or workflow. */
export function instagramPrivateReplyKey(platformUserId: string, commentId: string): string {
  return `private-reply:${platformUserId}:${commentId}`;
}

export type InstagramSendPayload =
  | {content: InstagramMessageContent; commentAt?: string; textOnly?: true}
  | {message: string};

export interface EnqueueInstagramSendInput {
  kind: InstagramSendKind;
  idempotencyKey: string;
  workspaceId: string;
  socialAccountId: string;
  /** Epoch captured by the caller in the transaction that decided the send. */
  ownerEpoch: number;
  workflowId?: string;
  workflowExecutionId?: string;
  /** DM recipient (IGSID) or the commenter for a private reply. */
  recipientId?: string;
  /** Validated Meta conversation for a manual inbox send. */
  conversationId?: string;
  /** Required for PRIVATE_REPLY and PUBLIC_REPLY. */
  commentId?: string;
  /** PRIVATE_REPLY and DM. Already rendered (`{username}`, `{link}`). */
  content?: InstagramMessageContent;
  /** PUBLIC_REPLY. */
  message?: string;
  /** When the comment was made (private reply window of 7 days). */
  commentAt?: Date;
  scheduledFor?: Date;
  /** Hold budget in ms, never more than 24 h. */
  holdMs?: number;
}

export type EnqueueInstagramSendResult =
  | {status: 'created' | 'existing'; operation: InstagramSendOperation}
  | {status: 'not-owner'};

type Db = Prisma.TransactionClient;

function payloadFor(input: EnqueueInstagramSendInput): InstagramSendPayload {
  if (input.kind === 'PUBLIC_REPLY') {
    if (!input.commentId || !input.message) throw new BadRequest('Public reply needs a comment and a message');
    if (!InstagramWorkflowSchemas.publicReply.safeParse({variations: [input.message]}).success) {
      throw new BadRequest('Invalid public reply');
    }
    return {message: input.message};
  }
  if (!input.content || !InstagramWorkflowSchemas.dm.safeParse({...input.content, button: input.content.button && {label: input.content.button.label}}).success) {
    throw new BadRequest('Invalid direct message');
  }
  if (input.kind === 'PRIVATE_REPLY') {
    if (!input.commentId || !input.recipientId) throw new BadRequest('Private reply needs a comment and its author');
  } else if (!input.recipientId) {
    throw new BadRequest('Direct message needs a recipient');
  }
  return {content: input.content, ...(input.commentAt ? {commentAt: input.commentAt.toISOString()} : {})};
}

/**
 * Persist a send before anything is attempted. The same key always resolves to the same operation (a webhook,
 * the polling sweep and a second workflow race for one private reply and get one row). The ownership check
 * runs in the same transaction, with the professional identity locked.
 */
export async function enqueueInstagramSend(
  input: EnqueueInstagramSendInput,
  options: {now?: Date; db?: Db} = {},
): Promise<EnqueueInstagramSendResult> {
  const payload = payloadFor(input);
  const now = options.now ?? new Date();
  const holdMs = Math.min(Math.max(input.holdMs ?? MAX_HOLD_MS, 0), MAX_HOLD_MS);

  const run = async (tx: Db): Promise<EnqueueInstagramSendResult> => {
    const account = await tx.socialAccount.findFirst({
      where: {id: input.socialAccountId, workspaceId: input.workspaceId, platform: 'INSTAGRAM'},
      select: {platformUserId: true},
    });
    if (!account) return {status: 'not-owner'};

    const owner = await getInstagramAutomationOwner(
      tx,
      {
        platformUserId: account.platformUserId,
        workspaceId: input.workspaceId,
        socialAccountId: input.socialAccountId,
        ownerEpoch: input.ownerEpoch,
      },
      'send',
    );
    // The identity lock is held from here: concurrent enqueues of one key are serialized.
    const existing = await tx.instagramSendOperation.findUnique({where: {idempotencyKey: input.idempotencyKey}});
    if (existing) return {status: 'existing', operation: existing};
    if (!owner) return {status: 'not-owner'};

    const operation = await tx.instagramSendOperation.create({
      data: {
        idempotencyKey: input.idempotencyKey,
        kind: input.kind,
        status: 'SCHEDULED',
        workspaceId: input.workspaceId,
        socialAccountId: input.socialAccountId,
        workflowId: input.workflowId ?? null,
        workflowExecutionId: input.workflowExecutionId ?? null,
        platformUserId: account.platformUserId,
        commentId: input.commentId ?? null,
        recipientId: input.recipientId ?? null,
        conversationId: input.conversationId ?? null,
        scheduledFor: input.scheduledFor ?? now,
        holdUntil: new Date(now.getTime() + holdMs),
        ownerEpoch: input.ownerEpoch,
        payload: payload as Prisma.InputJsonValue,
      },
    });
    return {status: 'created', operation};
  };

  if (options.db) return run(options.db);
  return prisma.$transaction(run, TX);
}

// ---------------------------------------------------------------------------------------------------------------

export interface InstagramSendTransport {
  sendPrivateReply(token: string, platformUserId: string, commentId: string, content: InstagramMessageContent): Promise<InstagramMessageReceipt>;
  sendDirectMessage(token: string, platformUserId: string, recipientId: string, content: InstagramMessageContent): Promise<InstagramMessageReceipt>;
  sendCommentReply(token: string, commentId: string, message: string): Promise<{id: string}>;
}

export interface InstagramSendDeps {
  /** Called once when reserving and once more just before the call (deadline arithmetic). */
  now?: () => Date;
  config?: InstagramConfig | null;
  /** Receives the encrypted token owner and the time left until the absolute deadline. */
  transport?: (account: SocialAccount, timeoutMs: number) => InstagramSendTransport;
  /** Optional pacing in private replies per hour (INSTAGRAM_PRIVATE_REPLY_MAX_PER_HOUR). */
  privateRepliesPerHour?: number;
  random?: () => number;
}

export type InstagramSendResult =
  | {status: 'sent'; operation: InstagramSendOperation}
  | {status: 'rescheduled'; operation: InstagramSendOperation; nextAttemptAt: Date}
  | {status: 'failed' | 'uncertain' | 'cancelled'; operation: InstagramSendOperation; reason: string}
  | {status: 'skipped'; reason: 'missing' | 'not-due' | 'not-scheduled'};

type Reserved = {kind: 'reserved'; operation: InstagramSendOperation; account: SocialAccount; reservedAt: Date};
type Settled = {kind: 'done'; result: InstagramSendResult};

function configuredPerHour(deps: InstagramSendDeps): number | undefined {
  if (deps.privateRepliesPerHour !== undefined) return deps.privateRepliesPerHour;
  const value = Number(process.env.INSTAGRAM_PRIVATE_REPLY_MAX_PER_HOUR ?? '');
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

type PauseState = {rateLimitedUntil?: string; blockedUntil?: string};

function pauseUntil(state: unknown, kind: InstagramSendKind): number {
  const pause = (state && typeof state === 'object' ? state : {}) as PauseState;
  const rate = pause.rateLimitedUntil ? Date.parse(pause.rateLimitedUntil) : 0;
  // The account block stops new conversations (private replies), not DMs inside an open window.
  const block = kind === 'PRIVATE_REPLY' && pause.blockedUntil ? Date.parse(pause.blockedUntil) : 0;
  return Math.max(Number.isFinite(rate) ? rate : 0, Number.isFinite(block) ? block : 0);
}

/** A pause never shortens one already running (OpenReply EXTEND_PAUSE_SCRIPT). */
async function extendPause(tx: Db, platformUserId: string, field: keyof PauseState, until: Date): Promise<void> {
  const channel = await tx.instagramAutomationChannel.findUnique({where: {platformUserId}});
  if (!channel) return;
  const state = ((channel.pauseState && typeof channel.pauseState === 'object' ? channel.pauseState : {}) as PauseState);
  const current = state[field] ? Date.parse(state[field]!) : 0;
  if (current >= until.getTime()) return;
  await tx.instagramAutomationChannel.update({
    where: {id: channel.id},
    data: {pauseState: {...state, [field]: until.toISOString()}},
  });
}

type LogFlags = {leg: 'dm' | 'public'; workflowId: string; commentId: string} | null;

function logFlags(op: InstagramSendOperation): LogFlags {
  if (!op.workflowId || !op.commentId) return null;
  if (op.kind === 'PRIVATE_REPLY') return {leg: 'dm', workflowId: op.workflowId, commentId: op.commentId};
  if (op.kind === 'PUBLIC_REPLY') return {leg: 'public', workflowId: op.workflowId, commentId: op.commentId};
  return null;
}

/** OpenReply claimCommentDelivery: a durable claim precedes the call, so an uncertain send is never repeated. */
async function claimLog(tx: Db, op: InstagramSendOperation): Promise<'claimed' | 'none' | 'blocked'> {
  const flags = logFlags(op);
  if (!flags) return 'none';
  const where = {workflowId: flags.workflowId, commentId: flags.commentId};
  const result =
    flags.leg === 'dm'
      ? await tx.dmLog.updateMany({
          where: {...where, status: {not: 'SENT'}, dmSentAt: null, dmDeliveryUnconfirmed: false, attempts: {lt: MAX_SEND_ATTEMPTS}},
          data: {dmDeliveryUnconfirmed: true, attempts: {increment: 1}, status: 'PENDING', errorMessage: null},
        })
      : await tx.dmLog.updateMany({
          where: {...where, publicReplySentAt: null, publicReplyDeliveryUnconfirmed: false},
          data: {publicReplyDeliveryUnconfirmed: true},
        });
  if (result.count === 1) return 'claimed';
  return (await tx.dmLog.count({where})) > 0 ? 'blocked' : 'none';
}

async function settleLog(
  tx: Db,
  op: InstagramSendOperation,
  outcome: 'sent' | 'failed' | 'released' | 'uncertain',
  reason: string | null,
  now: Date,
): Promise<void> {
  const flags = logFlags(op);
  if (!flags) return;
  const where = {workflowId: flags.workflowId, commentId: flags.commentId};
  if (flags.leg === 'dm') {
    if (outcome === 'sent') {
      await tx.dmLog.updateMany({where, data: {status: 'SENT', dmSentAt: now, dmDeliveryUnconfirmed: false, errorMessage: null}});
    } else if (outcome === 'failed') {
      await tx.dmLog.updateMany({where, data: {status: 'FAILED', dmDeliveryUnconfirmed: false, errorMessage: reason}});
    } else if (outcome === 'released') {
      await tx.dmLog.updateMany({where, data: {dmDeliveryUnconfirmed: false, errorMessage: reason}});
    } else {
      await tx.dmLog.updateMany({where, data: {errorMessage: reason}});
    }
  } else if (outcome === 'sent') {
    await tx.dmLog.updateMany({where, data: {publicReplySentAt: now, publicReplyDeliveryUnconfirmed: false, publicReplyError: null}});
  } else if (outcome === 'uncertain') {
    await tx.dmLog.updateMany({where, data: {publicReplyError: reason}});
  } else {
    await tx.dmLog.updateMany({where, data: {publicReplyDeliveryUnconfirmed: false, publicReplyError: reason}});
  }
}

/** Terminal result decided before any claim: the send never left, so a still-pending log is closed (never a sent one). */
async function finish(tx: Db, op: InstagramSendOperation, status: 'FAILED' | 'CANCELLED', reason: string): Promise<Settled> {
  const operation = await tx.instagramSendOperation.update({where: {id: op.id}, data: {status, reason}});
  const flags = logFlags(op);
  if (flags && status === 'FAILED' && reason !== 'DELIVERY_ALREADY_CLAIMED') {
    const where = {workflowId: flags.workflowId, commentId: flags.commentId};
    if (flags.leg === 'dm') {
      await tx.dmLog.updateMany({
        where: {...where, status: 'PENDING', dmSentAt: null, dmDeliveryUnconfirmed: false},
        data: {status: 'FAILED', errorMessage: reason},
      });
    } else {
      await tx.dmLog.updateMany({
        where: {...where, publicReplySentAt: null, publicReplyDeliveryUnconfirmed: false},
        data: {publicReplyError: reason},
      });
    }
  }
  return {kind: 'done', result: {status: status === 'FAILED' ? 'failed' : 'cancelled', operation, reason}};
}

async function hold(tx: Db, op: InstagramSendOperation, until: Date, reason: string): Promise<Settled> {
  if (op.holdUntil && until >= op.holdUntil) return finish(tx, op, 'FAILED', 'HOLD_EXPIRED');
  const operation = await tx.instagramSendOperation.update({where: {id: op.id}, data: {scheduledFor: until, reason}});
  return {kind: 'done', result: {status: 'rescheduled', operation, nextAttemptAt: until}};
}

/**
 * Everything that can stop a send, and the reservation itself, in one transaction under the professional
 * identity lock. Lock order everywhere is identity lock, then row lock.
 */
async function reserve(operationId: string, deps: InstagramSendDeps): Promise<Reserved | Settled> {
  const now = (deps.now ?? (() => new Date()))();
  const random = deps.random ?? Math.random;

  return prisma.$transaction(async (tx): Promise<Reserved | Settled> => {
    const first = await tx.instagramSendOperation.findUnique({where: {id: operationId}});
    if (!first) return {kind: 'done', result: {status: 'skipped', reason: 'missing'}};
    if (first.status !== 'SCHEDULED') return {kind: 'done', result: {status: 'skipped', reason: 'not-scheduled'}};

    const owner = await getInstagramAutomationOwner(
      tx,
      {
        platformUserId: first.platformUserId,
        workspaceId: first.workspaceId ?? '',
        socialAccountId: first.socialAccountId ?? '',
        ownerEpoch: first.ownerEpoch ?? undefined,
      },
      'send',
    );
    await tx.$queryRaw`SELECT id FROM instagram_send_operations WHERE id = ${operationId} FOR UPDATE`;
    const op = await tx.instagramSendOperation.findUniqueOrThrow({where: {id: operationId}});
    if (op.status !== 'SCHEDULED') return {kind: 'done', result: {status: 'skipped', reason: 'not-scheduled'}};
    if (op.scheduledFor > now) return {kind: 'done', result: {status: 'skipped', reason: 'not-due'}};

    if (!owner) return finish(tx, op, 'CANCELLED', 'OWNERSHIP_LOST');
    if (op.kind === 'PUBLIC_REPLY' && op.socialAccountId && op.commentId) {
      const observed = await tx.instagramObservedCommentReply.findUnique({
        where: {socialAccountId_commentId: {socialAccountId: op.socialAccountId, commentId: op.commentId}},
        select: {commentId: true},
      });
      if (observed) return finish(tx, op, 'CANCELLED', 'PUBLIC_REPLY_ALREADY_OBSERVED');
    }
    if (op.workflowExecutionId) {
      const execution = await tx.workflowExecution.findUnique({where: {id: op.workflowExecutionId}, select: {status: true}});
      if (execution?.status === 'CANCELLED') return finish(tx, op, 'CANCELLED', 'EXECUTION_CANCELLED');
    }
    if (op.holdUntil && op.holdUntil <= now) return finish(tx, op, 'FAILED', 'HOLD_EXPIRED');
    if (op.attempts >= MAX_SEND_ATTEMPTS) return finish(tx, op, 'FAILED', 'ATTEMPTS_EXHAUSTED');

    const payload = (op.payload ?? {}) as {commentAt?: string};
    if (op.kind === 'PRIVATE_REPLY') {
      const commentAt = payload.commentAt ? Date.parse(payload.commentAt) : NaN;
      if (Number.isFinite(commentAt) && now.getTime() - commentAt >= PRIVATE_REPLY_WINDOW_MS) {
        return finish(tx, op, 'FAILED', 'WINDOW_EXPIRED');
      }
    } else if (op.kind === 'DM') {
      const interaction =
        op.socialAccountId && op.recipientId
          ? await tx.instagramLastInteraction.findUnique({
              where: {socialAccountId_networkUserId: {socialAccountId: op.socialAccountId, networkUserId: op.recipientId}},
              select: {kind: true, lastEventAt: true},
            })
          : null;
      if (!isMessagingWindowOpen(interaction, now)) return finish(tx, op, 'FAILED', 'WINDOW_CLOSED');
    }

    const paused = pauseUntil(owner.channel.pauseState, op.kind);
    if (paused > now.getTime()) {
      // Held jobs resume spread over a window, not all at once (META_PAUSE_JITTER_MS).
      return hold(tx, op, new Date(paused + Math.floor(random() * RATE_LIMIT_PAUSE_JITTER_MS)), 'PAUSED');
    }

    if (op.kind === 'PRIVATE_REPLY') {
      const since = new Date(now.getTime() - HOUR_MS);
      const counted = await tx.instagramSendOperation.findMany({
        where: {platformUserId: op.platformUserId, kind: 'PRIVATE_REPLY', status: {in: [...COUNTED]}, reservedAt: {gt: since}},
        select: {reservedAt: true},
        orderBy: {reservedAt: 'asc'},
        take: PRIVATE_REPLY_HOURLY_CAP + 50,
      });
      if (counted.length >= PRIVATE_REPLY_HOURLY_CAP) {
        // Free again once enough reservations leave the rolling hour.
        const pivot = counted[counted.length - PRIVATE_REPLY_HOURLY_CAP]!.reservedAt!;
        return hold(tx, op, new Date(pivot.getTime() + HOUR_MS), 'HOURLY_CAP');
      }
      const interval = privateReplyIntervalMs(configuredPerHour(deps));
      if (interval > 0) {
        const last = await tx.instagramSendOperation.findFirst({
          where: {platformUserId: op.platformUserId, kind: 'PRIVATE_REPLY', status: {in: [...COUNTED]}, reservedAt: {not: null}},
          select: {reservedAt: true},
          orderBy: {reservedAt: 'desc'},
        });
        const freeAt = last?.reservedAt ? last.reservedAt.getTime() + interval : 0;
        if (freeAt > now.getTime()) return hold(tx, op, new Date(freeAt), 'PACED');
      }
    }

    if ((await claimLog(tx, op)) === 'blocked') return finish(tx, op, 'FAILED', 'DELIVERY_ALREADY_CLAIMED');

    const operation = await tx.instagramSendOperation.update({
      where: {id: op.id},
      data: {status: 'RESERVED', reservedAt: now, attempts: {increment: 1}, reason: null},
    });
    return {kind: 'reserved', operation, account: owner.account, reservedAt: now};
  }, TX);
}

function defaultTransport(config: InstagramConfig | null): NonNullable<InstagramSendDeps['transport']> {
  return (account, timeoutMs) => {
    if (!config || !account.accessToken) throw new Error('Instagram sending unavailable');
    const token = decryptSocialToken(account.accessToken, config.tokenEncryptionKey);
    const adapter = instagramAdapterForAccount(config, account, {timeoutMs});
    if (!adapter) throw new Error('Instagram sending unavailable');
    return {
      sendPrivateReply: (_token, userId, commentId, content) => adapter.sendPrivateReply(token, userId, commentId, content),
      sendDirectMessage: (_token, userId, recipientId, content) => adapter.sendDirectMessage(token, userId, recipientId, content),
      sendCommentReply: (_token, commentId, message) => adapter.sendCommentReply(token, commentId, message),
    };
  };
}

async function releaseBeforeCall(op: InstagramSendOperation, reason: string, at: Date): Promise<InstagramSendResult> {
  const nextAttemptAt = new Date(at.getTime() + PRE_CALL_RETRY_MS);
  return prisma.$transaction(async tx => {
    await lockInstagramIdentity(tx, op.platformUserId);
    const {count} = await tx.instagramSendOperation.updateMany({
      where: {id: op.id, status: 'RESERVED'},
      data: {status: 'SCHEDULED', reservedAt: null, attempts: {decrement: 1}, scheduledFor: nextAttemptAt, reason},
    });
    const operation = await tx.instagramSendOperation.findUniqueOrThrow({where: {id: op.id}});
    if (count === 1) {
      const flags = logFlags(op);
      if (flags?.leg === 'dm') {
        await tx.dmLog.updateMany({
          where: {workflowId: flags.workflowId, commentId: flags.commentId, attempts: {gt: 0}},
          data: {dmDeliveryUnconfirmed: false, attempts: {decrement: 1}, errorMessage: reason},
        });
      } else if (flags) {
        await settleLog(tx, op, 'released', reason, at);
      }
    }
    return count === 1
      ? ({status: 'rescheduled', operation, nextAttemptAt} as const)
      : ({status: 'uncertain', operation, reason: operation.reason ?? 'UNCERTAIN'} as const);
  }, TX);
}

async function recentThreadRefusalBurst(tx: Db, platformUserId: string, now: Date): Promise<boolean> {
  const lastSent = await tx.instagramSendOperation.findFirst({
    where: {platformUserId, kind: 'PRIVATE_REPLY', status: 'SENT', sentAt: {not: null}},
    select: {sentAt: true},
    orderBy: {sentAt: 'desc'},
  });
  const windowStart = now.getTime() - THREAD_REFUSAL_WINDOW_MS;
  const since = new Date(Math.max(windowStart, lastSent?.sentAt?.getTime() ?? 0));
  const refusals = await tx.instagramSendOperation.findMany({
    where: {platformUserId, kind: 'PRIVATE_REPLY', status: 'FAILED', reason: 'THREAD_REFUSED', updatedAt: {gte: since}},
    select: {recipientId: true},
    distinct: ['recipientId'],
    take: THREAD_REFUSAL_BURST,
  });
  return refusals.length >= THREAD_REFUSAL_BURST;
}

/** Outcome of a call that returned (or threw). Conditional on RESERVED, never on ownership, so it can land during a drain. */
async function persistOutcome(
  reserved: Reserved,
  outcome: {ok: true; receipt: string} | {ok: false; error: unknown},
  deps: InstagramSendDeps,
): Promise<InstagramSendResult> {
  const now = (deps.now ?? (() => new Date()))();
  const op = reserved.operation;
  const payload = (op.payload ?? {}) as {content?: InstagramMessageContent; textOnly?: boolean};

  return prisma.$transaction(async (tx): Promise<InstagramSendResult> => {
    await lockInstagramIdentity(tx, op.platformUserId);
    const reload = () => tx.instagramSendOperation.findUniqueOrThrow({where: {id: op.id}});

    if (outcome.ok) {
      // A definite success also repairs an expiry or drain that marked the reservation uncertain meanwhile.
      const {count} = await tx.instagramSendOperation.updateMany({
        where: {
          id: op.id,
          OR: [{status: 'RESERVED'}, {status: 'UNCERTAIN', reason: {in: ['RESERVATION_EXPIRED', 'OWNERSHIP_DRAIN_TIMEOUT']}}],
        },
        data: {status: 'SENT', sentAt: now, providerMessageId: outcome.receipt, reason: null},
      });
      if (count === 1) await settleLog(tx, op, 'sent', null, now);
      const operation = await reload();
      return {status: 'sent', operation};
    }

    const decision = classifySendError(outcome.error, {
      attempts: op.attempts,
      hasLinks: Boolean(payload.content?.links?.length),
      textOnly: Boolean(payload.textOnly),
    });

    if (decision.action === 'uncertain') {
      // The reservation stays blocked: the log flag remains set and nothing resends it.
      const {count} = await tx.instagramSendOperation.updateMany({
        where: {id: op.id, status: 'RESERVED'},
        data: {status: 'UNCERTAIN', reason: decision.reason},
      });
      if (count === 1) await settleLog(tx, op, 'uncertain', decision.reason, now);
      return {status: 'uncertain', operation: await reload(), reason: decision.reason};
    }

    let nextPayload: Prisma.InputJsonValue | undefined;
    let retry = decision.action === 'retry' ? decision : null;
    let failReason = decision.action === 'fail' ? decision.reason : '';
    if (retry?.textOnly && payload.content) {
      const folded = textOnlyContent(payload.content);
      if (folded) nextPayload = {...(op.payload as object), content: folded, textOnly: true} as Prisma.InputJsonValue;
      else {
        retry = null;
        failReason = 'TEMPLATE_REJECTED';
      }
    }

    if ('pauseRateLimit' in decision && decision.pauseRateLimit) {
      const pauseEnd = new Date(now.getTime() + RATE_LIMIT_PAUSE_MS);
      await extendPause(tx, op.platformUserId, 'rateLimitedUntil', pauseEnd);
    }

    if (retry) {
      const dueAt = new Date(now.getTime() + retry.delayMs);
      const pause = retry.delayMs > 0 ? new Date(now.getTime() + RATE_LIMIT_PAUSE_MS) : dueAt;
      const nextAttemptAt = pause > dueAt ? pause : dueAt;
      const {count} = await tx.instagramSendOperation.updateMany({
        where: {id: op.id, status: 'RESERVED'},
        data: {
          status: 'SCHEDULED',
          reservedAt: null,
          scheduledFor: nextAttemptAt,
          reason: retry.textOnly ? 'TEMPLATE_REJECTED_TEXT_FALLBACK' : 'RATE_LIMITED',
          ...(nextPayload ? {payload: nextPayload} : {}),
        },
      });
      if (count === 1) await settleLog(tx, op, 'released', retry.textOnly ? 'TEMPLATE_REJECTED' : 'RATE_LIMITED', now);
      return {status: 'rescheduled', operation: await reload(), nextAttemptAt};
    }

    const {count} = await tx.instagramSendOperation.updateMany({
      where: {id: op.id, status: 'RESERVED'},
      data: {status: 'FAILED', reason: failReason},
    });
    if (count === 1) {
      await settleLog(tx, op, 'failed', failReason, now);
      if (decision.action === 'fail' && decision.threadRefused && (await recentThreadRefusalBurst(tx, op.platformUserId, now))) {
        await extendPause(tx, op.platformUserId, 'blockedUntil', new Date(now.getTime() + ACCOUNT_BLOCK_PAUSE_MS));
      }
    }
    return {status: 'failed', operation: await reload(), reason: failReason};
  }, TX);
}

/**
 * The only place that talks to Meta for a send. Reserve under the lock, call outside of any transaction with the
 * time left until `reservedAt + INSTAGRAM_REQUEST_TIMEOUT_MS`, then persist the result. A crash anywhere after the
 * reservation leaves the row RESERVED, which recovery turns into UNCERTAIN: never resent.
 */
export async function processInstagramSend(operationId: string, deps: InstagramSendDeps = {}): Promise<InstagramSendResult> {
  const step = await reserve(operationId, deps);
  if (step.kind === 'done') return step.result;

  const {operation, account, reservedAt} = step;
  const now = deps.now ?? (() => new Date());
  const payload = (operation.payload ?? {}) as {content?: InstagramMessageContent; message?: string};

  let call: () => Promise<InstagramMessageReceipt | {id: string}>;
  try {
    const remaining = reservedAt.getTime() + INSTAGRAM_REQUEST_TIMEOUT_MS - now().getTime();
    if (remaining <= 0) return await releaseBeforeCall(operation, 'DEADLINE_ELAPSED', now());
    const config = deps.config === undefined ? loadInstagramConfig() : deps.config;
    const transport = (deps.transport ?? defaultTransport(config))(account, remaining);
    const token = account.accessToken ?? '';
    if (operation.kind === 'PUBLIC_REPLY' && operation.commentId && payload.message) {
      const {commentId} = operation;
      const {message} = payload;
      call = () => transport.sendCommentReply(token, commentId, message);
    } else if (operation.kind === 'PRIVATE_REPLY' && operation.commentId && payload.content) {
      const {commentId} = operation;
      const {content} = payload;
      call = () => transport.sendPrivateReply(token, account.platformUserId, commentId, content);
    } else if (operation.kind === 'DM' && operation.recipientId && payload.content) {
      const {recipientId} = operation;
      const {content} = payload;
      call = () => transport.sendDirectMessage(token, account.platformUserId, recipientId, content);
    } else {
      return await releaseBeforeCall(operation, 'INVALID_PAYLOAD', now());
    }
  } catch (error) {
    // Nothing was sent: building the request failed.
    signale.warn('Instagram send not started', error instanceof Error ? error.name : 'unknown');
    return releaseBeforeCall(operation, 'PRE_CALL_FAILURE', now());
  }

  let outcome: Parameters<typeof persistOutcome>[1];
  try {
    const sent = await call();
    outcome = {ok: true, receipt: 'message_id' in sent ? sent.message_id : sent.id};
  } catch (error) {
    outcome = {ok: false, error};
  }
  return persistOutcome(step, outcome, deps);
}

export interface InstagramSendRecovery {
  /** Reservations whose deadline passed without a result; now UNCERTAIN and blocked. */
  expired: number;
  /** Due SCHEDULED operations (no reservation yet), oldest first. */
  due: Array<{id: string; attempts: number; scheduledFor: Date}>;
}

/** Database recovery. Redis only wakes the worker; this finds what a lost job left behind. */
export async function recoverInstagramSends(now = new Date(), limit = 100): Promise<InstagramSendRecovery> {
  const {count} = await prisma.instagramSendOperation.updateMany({
    where: {status: 'RESERVED', reservedAt: {lte: new Date(now.getTime() - INSTAGRAM_REQUEST_TIMEOUT_MS)}},
    data: {status: 'UNCERTAIN', reason: 'RESERVATION_EXPIRED'},
  });
  const due = await prisma.instagramSendOperation.findMany({
    where: {status: 'SCHEDULED', scheduledFor: {lte: now}},
    select: {id: true, attempts: true, scheduledFor: true},
    orderBy: {scheduledFor: 'asc'},
    take: limit,
  });
  return {expired: count, due};
}

export function getInstagramSendOperation(id: string) {
  return prisma.instagramSendOperation.findUnique({where: {id}});
}

