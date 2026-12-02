/**
 * The media of the replies of a thread (Threads), kept in `meta.thread_replies[].media` like TryPost keeps them: every item stands for a
 * `medias` row owned by the post (collection `thread_reply`), apart from the post's own media. Saving moves a temporary upload to the post,
 * copies a row another owner has, drops the rows a reply no longer lists and rewrites the replies from the rows, so the publisher only
 * ever reads files of this workspace (TryPost `SyncOwnedMedia` for replies). Call inside {@link postTransaction}, after `syncOwnedMedia`.
 */
import {randomUUID} from 'node:crypto';

import {type Media, Prisma} from '@plunk/db';
import {isUuid} from '@plunk/shared';

import * as S3Service from '../S3Service.js';
import {postValidation} from './PostErrors.js';
import {EDITABLE_META, itemOf} from './PostMedia.js';
import type {PostTx} from './PostTransaction.js';

export const REPLY_MEDIA_COLLECTION = 'thread_reply';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);

const extensionOf = (path: string): string => {
  const name = path.split('/').pop() ?? '';
  return name.includes('.') ? `.${name.split('.').pop()}` : '';
};

/** The reply media items of a meta, with where they sit. */
function replyItems(meta: Json): Array<{reply: number; position: number; item: Json}> {
  const replies = Array.isArray(meta.thread_replies) ? meta.thread_replies : [];
  return replies.flatMap((reply, replyIndex) => (isRecord(reply) && Array.isArray(reply.media) ? reply.media.flatMap((item, position) => (isRecord(item) ? [{reply: replyIndex, position, item}] : [])) : []));
}

export async function syncReplyMedia(ctx: PostTx, post: {id: string; workspaceId: string}, meta: Json, errorPrefix: string): Promise<void> {
  const {tx, batch} = ctx;
  const items = replyItems(meta);
  const ids = [...new Set(items.map(({item}) => item.id).filter((id): id is string => isUuid(id)))];
  const rows = new Map((ids.length ? await tx.media.findMany({where: {workspaceId: post.workspaceId, id: {in: ids}}}) : []).map(row => [row.id, row]));

  const kept: string[] = [];
  let position = 0;
  const copyOf = async (source: Media, key: string): Promise<Media> => {
    const path = S3Service.objectKey(post.workspaceId, `medias/${randomUUID()}${extensionOf(source.path)}`);
    batch.rememberCopy(path);
    if (!(await S3Service.copyObject(source.path, path))) throw postValidation(key, 'posts.errors.media_expired');
    const copiedMeta = {...(isRecord(source.meta) ? source.meta : {}), copied_from: source.id};
    return tx.media.create({
      data: {workspaceId: post.workspaceId, postId: post.id, collection: REPLY_MEDIA_COLLECTION, groupId: randomUUID(), type: source.type, path, originalFilename: source.originalFilename, mimeType: source.mimeType, size: source.size, order: position, meta: copiedMeta as Prisma.InputJsonValue},
    });
  };

  const owned = async (source: Media, key: string): Promise<Media> => {
    if (source.postId === post.id && source.collection === REPLY_MEDIA_COLLECTION) return source;
    const temporary = source.uploadToken !== null && source.postId === null && source.ideaId === null && !batch.wasMoved(source.id);
    if (temporary) {
      const uploadedAt = isRecord(source.meta) ? source.meta.uploadedAt : undefined;
      if (uploadedAt === undefined) throw postValidation(key, 'posts.errors.media_expired');
      const adopted = await tx.media.update({where: {id: source.id}, data: {postId: post.id, collection: REPLY_MEDIA_COLLECTION, uploadToken: null, order: position}});
      batch.rememberMove(source.id);
      return adopted;
    }
    return copyOf(source, key);
  };

  const finalItems = new Map<string, Json>();
  for (const {reply, position: itemPosition, item} of items) {
    const key = `${errorPrefix}.thread_replies.${reply}.media.${itemPosition}.id`;
    const source = typeof item.id === 'string' ? rows.get(item.id) : undefined;
    if (!source) throw postValidation(key, 'validation.exists');
    const row = await owned(source, key);
    kept.push(row.id);
    const edits = Object.fromEntries(Object.entries(isRecord(item.meta) ? item.meta : {}).filter(([name]) => (EDITABLE_META as readonly string[]).includes(name)));
    const stored = itemOf(row);
    finalItems.set(`${reply}.${itemPosition}`, Object.keys(edits).length > 0 ? {...stored, meta: {...(isRecord(stored.meta) ? stored.meta : {}), ...edits}} : stored);
    position++;
  }

  const owner = {postId: post.id, collection: REPLY_MEDIA_COLLECTION} as Prisma.MediaWhereInput;
  const obsolete = (await tx.media.findMany({where: {...owner, id: {notIn: kept}}, select: {id: true}})).map(row => row.id);
  await ctx.deleter.forRows(obsolete, owner);

  const replies = Array.isArray(meta.thread_replies) ? meta.thread_replies : [];
  const rewritten = replies.map((reply, replyIndex) => (isRecord(reply) && Array.isArray(reply.media) ? {...reply, media: reply.media.map((item, itemPosition) => finalItems.get(`${replyIndex}.${itemPosition}`) ?? item)} : reply));
  if (items.length > 0) await tx.post.update({where: {id: post.id}, data: {meta: {...meta, thread_replies: rewritten} as Prisma.InputJsonValue}});
}
