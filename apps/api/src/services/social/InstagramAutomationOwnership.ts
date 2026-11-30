import {setTimeout as delay} from 'node:timers/promises';

import type {InstagramAutomationChannel, InstagramAutomationMode, Prisma, SocialAccount} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import {ConflictError, NotFound} from '../../exceptions/index.js';
import {INSTAGRAM_REQUEST_TIMEOUT_MS} from './InstagramAdapter.js';

type OwnershipScope = {
  platformUserId: string;
  workspaceId: string;
  socialAccountId: string;
  ownerEpoch?: number;
  occurredAt?: Date;
};

type OwnershipPurpose = 'match' | 'resume' | 'inbox' | 'send';

const DRAIN_POLL_MS = 100;
const TRANSACTION_OPTIONS = {isolationLevel: 'ReadCommitted'} as const;

export function hasUsableInstagramToken(
  account: Pick<SocialAccount, 'status' | 'accessToken' | 'tokenExpiresAt'>,
): boolean {
  return (
    account.status === 'CONNECTED' &&
    !!account.accessToken &&
    (account.tokenExpiresAt === null || account.tokenExpiresAt.getTime() > Date.now())
  );
}

export async function lockInstagramIdentity(tx: Prisma.TransactionClient, platformUserId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT 1 AS locked
    FROM pg_advisory_xact_lock(hashtextextended(${`instagram-ownership:${platformUserId}`}, 0))
  `;
}

/**
 * Use inside the transaction that accepts an entry, resumes a job or reserves a send. The
 * professional identity stays locked through commit. Check inbox ownership before contacting Meta.
 * Jobs pass their captured epoch. Webhook and polling entries pass their source timestamp.
 */
export async function getInstagramAutomationOwner(
  tx: Prisma.TransactionClient,
  scope: OwnershipScope,
  purpose: OwnershipPurpose,
): Promise<{channel: InstagramAutomationChannel; account: SocialAccount} | null> {
  await lockInstagramIdentity(tx, scope.platformUserId);
  const channel = await tx.instagramAutomationChannel.findUnique({where: {platformUserId: scope.platformUserId}});
  if (
    !channel ||
    channel.workspaceId !== scope.workspaceId ||
    channel.socialAccountId !== scope.socialAccountId ||
    channel.mode === 'OFF' ||
    (channel.mode === 'SHADOW' && purpose !== 'match') ||
    ((purpose === 'resume' || purpose === 'send') && scope.ownerEpoch === undefined) ||
    (scope.ownerEpoch !== undefined && scope.ownerEpoch !== channel.epoch) ||
    (scope.occurredAt && (!channel.activatedAt || scope.occurredAt < channel.activatedAt))
  ) {
    return null;
  }

  const account = await tx.socialAccount.findFirst({
    where: {
      id: scope.socialAccountId,
      workspaceId: scope.workspaceId,
      platform: 'INSTAGRAM',
      platformUserId: scope.platformUserId,
    },
  });
  return account && hasUsableInstagramToken(account) ? {channel, account} : null;
}

async function lockedAccount(tx: Prisma.TransactionClient, workspaceId: string, accountId: string) {
  const where = {id: accountId, workspaceId, platform: 'INSTAGRAM'};
  const identity = await tx.socialAccount.findFirst({where, select: {platformUserId: true}});
  if (!identity) throw new NotFound('Social channel');

  await lockInstagramIdentity(tx, identity.platformUserId);
  const account = await tx.socialAccount.findFirst({where: {...where, platformUserId: identity.platformUserId}});
  if (!account) throw new NotFound('Social channel');
  const channel = await tx.instagramAutomationChannel.findUnique({where: {platformUserId: account.platformUserId}});
  return {account, channel};
}

function ownsChannel(
  account: SocialAccount,
  channel: InstagramAutomationChannel | null,
): channel is InstagramAutomationChannel {
  return channel?.socialAccountId === account.id && channel.workspaceId === account.workspaceId;
}

async function finishDrain(tx: Prisma.TransactionClient, channel: InstagramAutomationChannel): Promise<boolean> {
  const reserved = {platformUserId: channel.platformUserId, status: 'RESERVED'} as const;
  // Send workers use reservedAt + the adapter timeout as an absolute dispatch deadline.
  const cutoff = new Date(Date.now() - INSTAGRAM_REQUEST_TIMEOUT_MS);
  const inFlight = await tx.instagramSendOperation.findFirst({
    where: {...reserved, reservedAt: {gt: cutoff}},
    select: {id: true},
  });
  if (inFlight) return false;

  await tx.instagramSendOperation.updateMany({
    where: reserved,
    data: {status: 'UNCERTAIN', reason: 'OWNERSHIP_DRAIN_TIMEOUT'},
  });

  await tx.instagramSendOperation.updateMany({
    where: {
      platformUserId: channel.platformUserId,
      workspaceId: channel.workspaceId,
      socialAccountId: channel.socialAccountId,
      status: 'SCHEDULED',
    },
    data: {status: 'CANCELLED', reason: 'OWNERSHIP_RELEASED'},
  });
  await tx.instagramAutomationChannel.update({
    where: {id: channel.id},
    data: {mode: 'OFF', socialAccountId: null, workspaceId: null, activatedAt: null, epoch: {increment: 1}},
  });
  return true;
}

async function startDrain(tx: Prisma.TransactionClient, channel: InstagramAutomationChannel) {
  // OFF together with the previous binding is durable: workers stop taking work while
  // existing reservations can settle. The epoch and binding are retired together.
  if (channel.mode !== 'OFF') {
    await tx.instagramAutomationChannel.update({where: {id: channel.id}, data: {mode: 'OFF'}});
  }
  return {platformUserId: channel.platformUserId, epoch: channel.epoch};
}

async function waitForRelease(drain: {platformUserId: string; epoch: number}): Promise<void> {
  for (;;) {
    const released = await prisma.$transaction(
      async tx => {
        await lockInstagramIdentity(tx, drain.platformUserId);
        const channel = await tx.instagramAutomationChannel.findUnique({where: {platformUserId: drain.platformUserId}});
        if (!channel || channel.epoch !== drain.epoch || channel.mode !== 'OFF' || channel.workspaceId === null) {
          return true;
        }
        return finishDrain(tx, channel);
      },
      TRANSACTION_OPTIONS,
    );
    if (released) return;
    await delay(DRAIN_POLL_MS);
  }
}

export async function setInstagramAutomationMode(
  workspaceId: string,
  accountId: string,
  mode: InstagramAutomationMode,
): Promise<void> {
  const drain = await prisma.$transaction(
    async tx => {
      const {account, channel} = await lockedAccount(tx, workspaceId, accountId);
      const owns = ownsChannel(account, channel);
      if (mode === 'OFF') return owns ? startDrain(tx, channel) : null;

      if (!hasUsableInstagramToken(account)) throw new ConflictError('Instagram connection is unavailable');
      if (owns && channel.mode === mode) return null;
      if (owns && channel.mode === 'ACTIVE' && mode === 'SHADOW') return startDrain(tx, channel);

      const fields = {socialAccountId: account.id, workspaceId, mode, activatedAt: new Date()};
      if (!channel) {
        await tx.instagramAutomationChannel.create({data: {...fields, platformUserId: account.platformUserId, epoch: 1}});
        return null;
      }

      if (channel.workspaceId !== null && (channel.mode === 'OFF' || channel.socialAccountId === null)) {
        // An interrupted drain or a deleted account can be retired by the next election.
        if (!(await finishDrain(tx, channel))) throw new ConflictError('Instagram automation ownership is unavailable');
      } else if (
        channel.socialAccountId !== null &&
        (channel.socialAccountId !== account.id || channel.workspaceId !== account.workspaceId)
      ) {
        throw new ConflictError('Instagram automation ownership is unavailable');
      }

      await tx.instagramAutomationChannel.update({
        where: {id: channel.id},
        data: {...fields, epoch: {increment: 1}},
      });
      return null;
    },
    TRANSACTION_OPTIONS,
  );

  if (drain) {
    await waitForRelease(drain);
    if (mode === 'SHADOW') await setInstagramAutomationMode(workspaceId, accountId, mode);
  }
}

export async function disconnectInstagramAutomationAccount(workspaceId: string, accountId: string): Promise<void> {
  const drain = await prisma.$transaction(
    async tx => {
      const {account, channel} = await lockedAccount(tx, workspaceId, accountId);
      if (account.status !== 'DISCONNECTED') {
        await tx.socialAccount.update({
          where: {id: account.id},
          data: {
            status: 'DISCONNECTED',
            accessToken: null,
            refreshToken: null,
            tokenExpiresAt: null,
            webhookSubscribed: false,
            webhookSubscriptionRevision: 0,
            errorMessage: null,
            disconnectedAt: new Date(),
          },
        });
      }
      return ownsChannel(account, channel) ? startDrain(tx, channel) : null;
    },
    TRANSACTION_OPTIONS,
  );
  if (drain) await waitForRelease(drain);
}
