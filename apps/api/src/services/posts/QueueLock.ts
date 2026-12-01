import type {Prisma} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import {QueueBusyError} from './PostErrors.js';

export type Db = Prisma.TransactionClient;

/** How long a queue write waits for a channel's lock (TryPost `Cache::lock()->block(5)`). */
export const QUEUE_LOCK_WAIT_MS = 5000;
/** The wait in force (a mutable holder so tests can shorten it). */
export const queueLockConfig = {waitMs: QUEUE_LOCK_WAIT_MS};
/** Interactive transaction ceiling: a save that copies media holds the lock for longer than a few seconds. */
export const QUEUE_TX_TIMEOUT_MS = 120_000;

const isLockTimeout = (error: unknown): boolean => {
  const text = `${(error as {code?: string})?.code ?? ''} ${(error as {message?: string})?.message ?? ''} ${JSON.stringify((error as {meta?: unknown})?.meta ?? '')}`;
  return text.includes('55P03') || text.toLowerCase().includes('lock timeout');
};

/**
 * Takes the per-channel queue locks (sorted, so two saves never deadlock) for the rest of the transaction. The lock is
 * a Postgres transaction-level advisory lock: it is released with the commit or rollback, so a crashed holder can
 * never leave a channel stuck. A wait longer than `waitMs` raises {@link QueueBusyError}.
 */
export async function lockChannels(tx: Db, channelIds: string[], waitMs = queueLockConfig.waitMs): Promise<void> {
  const ids = [...new Set(channelIds)].sort();
  if (ids.length === 0) return;
  try {
    await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = ${Math.max(1, Math.trunc(waitMs))}`);
    for (const id of ids) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`queue:${id}`}))`;
  } catch (error) {
    if (isLockTimeout(error)) throw new QueueBusyError();
    throw error;
  }
}

/** Runs `work` in a transaction holding the locks of every given channel. */
export async function withChannelLocks<T>(channelIds: string[], work: (tx: Db) => Promise<T>, waitMs = queueLockConfig.waitMs): Promise<T> {
  return prisma.$transaction(
    async tx => {
      await lockChannels(tx, channelIds, waitMs);
      return work(tx);
    },
    {timeout: QUEUE_TX_TIMEOUT_MS, maxWait: 10_000},
  );
}
