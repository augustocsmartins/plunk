import {prisma} from '../../database/prisma.js';
import {type DeletedPaths, dispatchMediaFileDeletion, type MediaDeleter, mediaDeleter} from '../media/DeleteMedia.js';
import * as S3Service from '../S3Service.js';
import {type Db, lockChannels, queueLockConfig, QUEUE_TX_TIMEOUT_MS} from './QueueLock.js';

/**
 * One save's view of the media it moved and copied (TryPost `MediaCopyBatch`). File copies are the only
 * non-transactional step of a save, so a failed save deletes every copy it made; moved rows roll back with the
 * transaction.
 */
export class MediaCopyBatch {
  private readonly moved = new Set<string>();
  readonly copies: string[] = [];
  private readonly released = new Map<string, Set<string>>();

  wasMoved(mediaId: string): boolean {
    return this.moved.has(mediaId);
  }
  rememberMove(mediaId: string): void {
    this.moved.add(mediaId);
  }
  rememberCopy(path: string): void {
    this.copies.push(path);
  }
  /** An owner this batch deletes before it commits: its rows may be moved once, like temporary uploads. */
  releaseOwner(column: 'postId' | 'ideaId', ownerId: string): void {
    if (!this.released.has(column)) this.released.set(column, new Set());
    this.released.get(column)!.add(ownerId);
  }
  isReleased(row: {postId: string | null; ideaId: string | null}): boolean {
    return (this.released.get('postId')?.has(row.postId ?? '') ?? false) || (this.released.get('ideaId')?.has(row.ideaId ?? '') ?? false);
  }
  async discardCopies(): Promise<void> {
    for (const path of this.copies.splice(0)) await S3Service.deleteObject(path).catch(() => undefined);
  }
}

export interface PostTx {
  tx: Db;
  batch: MediaCopyBatch;
  deleter: MediaDeleter;
  /** How long this transaction waits for a lock (the post approval lock follows it). */
  waitMs: number;
  /** Runs once the transaction has committed (publish jobs, notifications). */
  afterCommit(callback: () => Promise<void> | void): void;
}

/**
 * The transaction every post write runs in: channel queue locks first (sorted), then the work. Media files queued
 * for deletion are dispatched and `afterCommit` callbacks run only once the transaction commits; the copies a failed
 * save made are deleted (TryPost `MediaCopyBatch::run`).
 */
export async function postTransaction<T>(channelIds: string[], work: (ctx: PostTx) => Promise<T>, waitMs = queueLockConfig.waitMs): Promise<T> {
  const batch = new MediaCopyBatch();
  const sink: DeletedPaths = [];
  const callbacks: Array<() => Promise<void> | void> = [];
  let result: T;
  try {
    result = await prisma.$transaction(
      async tx => {
        await lockChannels(tx, channelIds, waitMs);
        return work({tx, batch, waitMs, deleter: mediaDeleter(tx, sink), afterCommit: callback => void callbacks.push(callback)});
      },
      {timeout: QUEUE_TX_TIMEOUT_MS, maxWait: 10_000},
    );
  } catch (error) {
    await batch.discardCopies();
    throw error;
  }
  await dispatchMediaFileDeletion(sink);
  for (const callback of callbacks) await callback();
  return result;
}
