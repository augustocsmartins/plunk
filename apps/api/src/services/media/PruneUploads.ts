import type {Prisma} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import {MEDIA_DELETE_CHUNK, withMediaDeletion} from './DeleteMedia.js';

/** Hours a temporary upload waits for a post to adopt it (TryPost `trypost.media.upload_retention_hours`). */
export const MEDIA_UPLOAD_RETENTION_HOURS = 24;

/** Temporary uploads: behind an upload token and owned by no post, idea or feed item. */
export function expiredUploadsWhere(cutoff: Date): Prisma.MediaWhereInput {
  return {uploadToken: {not: null}, postId: null, ideaId: null, rssFeedItemId: null, createdAt: {lt: cutoff}};
}

/**
 * Deletes unadopted temporary uploads past the retention, with their files after commit. Each chunk is re-read
 * under a row lock with the same filter, so a row adopted between the read and the delete is left alone
 * (TryPost `PruneTemporaryUploads`). Crops and chunk files do not exist in Plunk (nothing is processed on the server).
 */
export async function pruneTemporaryUploads(
  now: Date,
  options: {dryRun?: boolean; retentionHours?: number} = {},
): Promise<{uploads: number}> {
  const retentionHours = options.retentionHours ?? MEDIA_UPLOAD_RETENTION_HOURS;
  if (!(retentionHours >= 1)) throw new RangeError('The upload retention must be at least one hour');
  const where = expiredUploadsWhere(new Date(now.getTime() - retentionHours * 3_600_000));

  if (options.dryRun) return {uploads: await prisma.media.count({where})};

  let uploads = 0;
  let after: string | undefined;
  for (;;) {
    const batch = await prisma.media.findMany({
      where: {...where, ...(after ? {id: {gt: after}} : {})},
      select: {id: true},
      orderBy: {id: 'asc'},
      take: MEDIA_DELETE_CHUNK,
    });
    if (batch.length === 0) return {uploads};
    const ids = batch.map(row => row.id);
    uploads += await withMediaDeletion(deleter => deleter.forRows(ids, where));
    after = ids[ids.length - 1];
    if (batch.length < MEDIA_DELETE_CHUNK) return {uploads};
  }
}
