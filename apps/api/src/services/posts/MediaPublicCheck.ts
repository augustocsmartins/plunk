import {ValidationError} from '../../exceptions/index.js';
import {assertStoredMediaPublic, MediaNotPublicError} from '../media/MediaPublicUrlGuard.js';
import {fieldError} from './PostErrors.js';
import type {Db} from './QueueLock.js';

/**
 * The B1 call site of `assertStoredMediaPublic` (plan, block A notes): when a post becomes `scheduled` or `publishing`,
 * after its media rows are synced and before its status is saved (the whole write is one transaction, so a refusal
 * stores nothing), every file's public URL must be reachable by the networks (`media_not_public`).
 */
export async function assertPostMediaPublic(tx: Db, postId: string, status: string): Promise<void> {
  if (status !== 'scheduled' && status !== 'publishing') return;
  const rows = await tx.media.findMany({where: {postId}, select: {path: true}});
  try {
    assertStoredMediaPublic(rows);
  } catch (error) {
    if (error instanceof MediaNotPublicError) throw new ValidationError([fieldError('media', 'posts.errors.media_not_public')], error.message);
    throw error;
  }
}
