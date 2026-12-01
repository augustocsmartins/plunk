import type {Prisma} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import * as S3Service from '../S3Service.js';
import {enqueueMediaFileDeletion} from './MediaFileQueue.js';

/** Rows locked, deleted and queued for file removal per step (TryPost `DeleteOwnedMedia::CHUNK`). */
export const MEDIA_DELETE_CHUNK = 500;

type Tx = Prisma.TransactionClient;

/** Paths whose rows were deleted, grouped per chunk: each group becomes one file job after the commit. */
export type DeletedPaths = string[][];

export interface MediaDeleter {
  tx: Tx;
  forPosts(postIds: string[]): Promise<number>;
  forIdeas(ideaIds: string[]): Promise<number>;
  forWorkspace(workspaceId: string): Promise<number>;
  /** `scope` narrows the locked read, so a row that stopped matching since the caller picked its ids is left alone. */
  forRows(mediaIds: string[], scope?: Prisma.MediaWhereInput): Promise<number>;
}

/**
 * Locks the rows in id order, re-reads them under the lock (applying `scope`) and deletes exactly those, so a row
 * adopted or committed after the caller's read survives instead of losing its file.
 */
async function purgeChunk(tx: Tx, ids: string[], sink: DeletedPaths, scope?: Prisma.MediaWhereInput): Promise<number> {
  await tx.$queryRaw`SELECT "id" FROM "medias" WHERE "id" = ANY(${ids}) ORDER BY "id" FOR UPDATE`;
  const rows = await tx.media.findMany({where: {id: {in: ids}, ...(scope ? {AND: [scope]} : {})}, select: {id: true, path: true}});
  if (rows.length === 0) return 0;
  await tx.media.deleteMany({where: {id: {in: rows.map(row => row.id)}}});
  sink.push([...new Set(rows.map(row => row.path))]);
  return rows.length;
}

async function purgeOwned(tx: Tx, where: Prisma.MediaWhereInput, sink: DeletedPaths, chunk: number): Promise<number> {
  let total = 0;
  for (;;) {
    const batch = await tx.media.findMany({where, select: {id: true}, orderBy: {id: 'asc'}, take: chunk});
    if (batch.length === 0) return total;
    const deleted = await purgeChunk(tx, batch.map(row => row.id), sink);
    total += deleted;
    if (deleted === 0 || batch.length < chunk) return total;
  }
}

/** Deletion bound to a transaction; the paths collect in `sink` for {@link dispatchMediaFileDeletion}. */
export function mediaDeleter(tx: Tx, sink: DeletedPaths, chunk = MEDIA_DELETE_CHUNK): MediaDeleter {
  return {
    tx,
    forPosts: ids => (ids.length === 0 ? Promise.resolve(0) : purgeOwned(tx, {postId: {in: ids}}, sink, chunk)),
    forIdeas: ids => (ids.length === 0 ? Promise.resolve(0) : purgeOwned(tx, {ideaId: {in: ids}}, sink, chunk)),
    forWorkspace: workspaceId => purgeOwned(tx, {workspaceId}, sink, chunk),
    forRows: async (ids, scope) => {
      let total = 0;
      for (let i = 0; i < ids.length; i += chunk) total += await purgeChunk(tx, ids.slice(i, i + chunk), sink, scope);
      return total;
    },
  };
}

/** One file job per chunk of deleted rows. Call only after the transaction has committed. */
export async function dispatchMediaFileDeletion(sink: DeletedPaths): Promise<void> {
  for (const paths of sink) await enqueueMediaFileDeletion(paths);
}

/**
 * Runs `work` in a transaction and queues the file deletions only once it commits: a rollback keeps the rows and
 * never touches a file (TryPost: every owner delete path goes through `DeleteOwnedMedia`).
 */
export async function withMediaDeletion<T>(work: (deleter: MediaDeleter) => Promise<T>, chunk = MEDIA_DELETE_CHUNK): Promise<T> {
  const sink: DeletedPaths = [];
  const result = await prisma.$transaction(tx => work(mediaDeleter(tx, sink, chunk)), {timeout: 60_000});
  await dispatchMediaFileDeletion(sink);
  return result;
}

/**
 * Deletes storage objects whose rows are gone: paths still referenced by a row are kept, checked with one query
 * per chunk (TryPost `DeleteOrphanedMediaFiles`).
 */
export async function deleteOrphanedMediaFiles(paths: Array<string | null | undefined>): Promise<void> {
  const unique = [...new Set(paths.filter((path): path is string => typeof path === 'string' && path !== ''))];
  for (let i = 0; i < unique.length; i += MEDIA_DELETE_CHUNK) {
    const chunk = unique.slice(i, i + MEDIA_DELETE_CHUNK);
    const referenced = new Set((await prisma.media.findMany({where: {path: {in: chunk}}, select: {path: true}, distinct: ['path']})).map(row => row.path));
    for (const path of chunk) if (!referenced.has(path)) await S3Service.deleteObject(path);
  }
}
