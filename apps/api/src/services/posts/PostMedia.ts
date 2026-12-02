import {randomUUID} from 'node:crypto';

import {type Media, Prisma} from '@plunk/db';
import {isUuid, type MediaItemInput, supportsCustomVideoCover, isContentType} from '@plunk/shared';

import * as S3Service from '../S3Service.js';
import {postValidation} from './PostErrors.js';
import type {PostTx} from './PostTransaction.js';

/** Per-owner edits an item may carry over the row's measured `meta` (TryPost `SyncOwnedMedia::EDITABLE_META`). */
export const EDITABLE_META = ['alt_text', 'user_tags', 'cover_offset_ms', 'cover_source'] as const;
/** Everything an item carries for its owner over the row's `meta`: the edits and the video cover (a row of its own). */
export const OWNER_META = [...EDITABLE_META, 'cover'] as const;
/** Row `meta` keys that only describe the row's history and stay off the item. */
const ROW_ONLY_META = ['copied_from', 'uploadedAt'];
/** Item fields that describe where the composer found the file, not the file. */
const ITEM_FIELDS = ['source', 'source_meta'] as const;

type Json = Record<string, unknown>;
export type StoredMediaItem = Json & {id: string; path: string; url: string; type: string; mime_type: string; original_filename: string; size: number};

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const without = (source: Json, keys: readonly string[]): Json => Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)));
const only = (source: Json, keys: readonly string[]): Json => Object.fromEntries(Object.entries(source).filter(([key]) => keys.includes(key)));
const withMeta = (item: Json, meta: Json): Json => (Object.keys(meta).length === 0 ? item : {...item, meta});

/** The stored item a row stands for (`MediaItem::fromMedia`): the same keys the composer keeps. */
export function itemOf(row: Pick<Media, 'id' | 'path' | 'type' | 'mimeType' | 'originalFilename' | 'size' | 'meta'>): StoredMediaItem {
  const meta = without(isRecord(row.meta) ? row.meta : {}, ROW_ONLY_META);
  return withMeta(
    {id: row.id, path: row.path, url: S3Service.publicUrlFor(row.path), type: row.type, mime_type: row.mimeType, original_filename: row.originalFilename, size: Number(row.size)},
    meta,
  ) as StoredMediaItem;
}

const identity = (item: MediaItemInput): string => (item.upload_token ? `token:${item.upload_token}` : `id:${item.id}`);

/** Keeps the first occurrence of an id or upload token. */
const withoutRepeats = (items: MediaItemInput[]): MediaItemInput[] => {
  const seen = new Set<string>();
  return items.filter(item => !seen.has(identity(item)) && seen.add(identity(item)));
};

const coverOf = (item: MediaItemInput): MediaItemInput | null => {
  const cover = (item.meta as Json | null | undefined)?.cover;
  return isRecord(cover) ? (cover as MediaItemInput) : null;
};

const uuids = (items: MediaItemInput[], key: 'id' | 'upload_token'): string[] => [...new Set(items.map(item => item[key]).filter((value): value is string => isUuid(value)))];

function extensionOf(path: string): string {
  const name = path.split('/').pop() ?? '';
  return name.includes('.') ? name.split('.').pop()! : '';
}

/** Whether the row is a temporary upload the browser finished (a token and no owner). */
const isTemporaryUpload = (row: Pick<Media, 'uploadToken' | 'postId' | 'ideaId'>): boolean => row.uploadToken !== null && row.postId === null && row.ideaId === null;

/**
 * The only writer of `posts.media`: every submitted item ends as a `medias` row owned by the post (kept, moved from a
 * temporary upload, or copied), the post's other rows are released, and the JSON is rewritten from the rows plus the
 * per-post edits, in submitted order (TryPost `SyncOwnedMedia`). Call inside {@link postTransaction}. Item errors are
 * keyed under `errorKey` (`media`, or `destinations.{n}.media` for a channel's own list). `legacyItems` are stored items
 * of another post (duplicate) that may pass through without a row, like the post's own stored items do.
 */
export async function syncOwnedMedia(
  ctx: PostTx,
  post: {id: string; workspaceId: string},
  rawItems: MediaItemInput[],
  options: {errorKey?: string; legacyItems?: Json[]; owner?: 'post' | 'idea'} = {},
): Promise<StoredMediaItem[]> {
  const {tx, batch} = ctx;
  const errorKey = options.errorKey ?? 'media';
  // An idea owns its rows through `ideaId` and has no content type, so no video cover (TryPost `SyncOwnedMedia` serves both owners).
  const owner = options.owner ?? 'post';
  const column = owner === 'idea' ? 'ideaId' : 'postId';
  const ownerColumns = {postId: owner === 'post' ? post.id : null, ideaId: owner === 'idea' ? post.id : null};
  if (owner === 'idea') await tx.$queryRaw`SELECT "id" FROM "ideas" WHERE "id" = ${post.id} FOR UPDATE`;
  else await tx.$queryRaw`SELECT "id" FROM "posts" WHERE "id" = ${post.id} FOR UPDATE`;
  const locked =
    owner === 'idea'
      ? {...(await tx.idea.findUniqueOrThrow({where: {id: post.id}, select: {media: true}})), contentType: null}
      : await tx.post.findUniqueOrThrow({where: {id: post.id}, select: {media: true, contentType: true}});
  const keepsCovers = isContentType(locked.contentType) && supportsCustomVideoCover(locked.contentType);

  const items = withoutRepeats(rawItems);
  const submitted = [...items, ...items.map(coverOf).filter((cover): cover is MediaItemInput => cover !== null)];
  const ids = uuids(submitted, 'id');
  const tokens = uuids(submitted, 'upload_token');
  await tx.$queryRaw`SELECT "id" FROM "medias" WHERE "workspaceId" = ${post.workspaceId} AND (${Prisma.raw(`"${column}"`)} = ${post.id} OR "id" = ANY(${ids}) OR "uploadToken"::text = ANY(${tokens})) ORDER BY "id" FOR UPDATE`;

  const usable: Prisma.MediaWhereInput = {workspaceId: post.workspaceId, OR: [{postId: {not: null}}, {ideaId: {not: null}}, {uploadToken: {not: null}}]};
  const rows = new Map((ids.length ? await tx.media.findMany({where: {...usable, id: {in: ids}}}) : []).map(row => [row.id, row]));
  const uploads = new Map((tokens.length ? await tx.media.findMany({where: {workspaceId: post.workspaceId, uploadToken: {in: tokens}, postId: null, ideaId: null}}) : []).map(row => [row.uploadToken!, row]));
  const stored = [...(options.legacyItems ?? []), ...(Array.isArray(locked.media) ? (locked.media as Json[]) : [])];
  const passThrough = new Map<string, Json>();
  for (const item of stored) {
    if (!isRecord(item)) continue;
    passThrough.set(String(item.id), item);
    const cover = coverOf(item as MediaItemInput);
    if (cover) passThrough.set(String(cover.id), cover as Json);
  }

  let position = 0;
  const keptIds: string[] = [];

  const sourceOf = (item: MediaItemInput): Media | null => {
    const row = item.id ? (rows.get(item.id) ?? null) : null;
    if (!item.upload_token) return row;
    const upload = uploads.get(item.upload_token);
    if (upload) return upload;
    // A spent token still stands for its row when this post holds it, or this very save moved it to an earlier owner.
    if (row && (row[column] === post.id || batch.wasMoved(row.id))) return row;
    return null;
  };

  const copyRow = async (source: Media, key: string): Promise<Media> => {
    const path = S3Service.objectKey(post.workspaceId, `medias/${randomUUID()}${extensionOf(source.path) ? `.${extensionOf(source.path)}` : ''}`);
    batch.rememberCopy(path);
    if (!(await S3Service.copyObject(source.path, path))) throw postValidation(key, 'posts.errors.media_expired');
    const meta = {...(isRecord(source.meta) ? source.meta : {}), copied_from: source.id};
    return tx.media.create({
      data: {workspaceId: post.workspaceId, ...ownerColumns, groupId: randomUUID(), type: source.type, path, originalFilename: source.originalFilename, mimeType: source.mimeType, size: source.size, order: position, meta: meta as Prisma.InputJsonValue},
    });
  };

  const ownedRow = async (source: Media, key: string): Promise<Media> => {
    if (source[column] === post.id) {
      keptIds.push(source.id);
      return source.order === position ? source : tx.media.update({where: {id: source.id}, data: {order: position}});
    }
    const movable = !batch.wasMoved(source.id) && (isTemporaryUpload(source) || batch.isReleased(source));
    if (movable) {
      if (isTemporaryUpload(source) && (isRecord(source.meta) ? source.meta.uploadedAt : undefined) === undefined) throw postValidation(key, 'posts.errors.media_expired');
      const adopted = await tx.media.update({where: {id: source.id}, data: {...ownerColumns, uploadToken: null, order: position}});
      batch.rememberMove(source.id);
      keptIds.push(source.id);
      return adopted;
    }
    const copy = await copyRow(source, key);
    keptIds.push(copy.id);
    return copy;
  };

  const own = async (item: MediaItemInput, key: string): Promise<Json> => {
    const source = sourceOf(item);
    if (source) return itemOf(await ownedRow(source, key));
    if (!item.upload_token && item.id && passThrough.has(item.id)) return passThrough.get(item.id)!;
    throw postValidation(key, item.upload_token ? 'posts.errors.media_expired' : 'validation.exists');
  };

  const withEdits = (owned: Json, submittedItem: MediaItemInput): Json => {
    const edits = only(isRecord(submittedItem.meta) ? submittedItem.meta : {}, EDITABLE_META);
    if (edits.cover_offset_ms !== undefined && edits.cover_offset_ms !== null && Number.isFinite(Number(edits.cover_offset_ms))) edits.cover_offset_ms = Math.trunc(Number(edits.cover_offset_ms));
    const merged = Object.keys(edits).length > 0 ? {...owned, meta: {...(isRecord(owned.meta) ? owned.meta : {}), ...edits}} : owned;
    return {...merged, ...only(submittedItem as Json, ITEM_FIELDS)};
  };

  const coverItem = (owned: Json, key: string): Json => {
    if (owned.type !== 'image' || String(owned.mime_type).toLowerCase() === 'image/gif') throw postValidation(key, 'posts.errors.cover_not_image');
    return withMeta(without(owned, [...ITEM_FIELDS, 'upload_token', 'meta']), without(isRecord(owned.meta) ? owned.meta : {}, OWNER_META));
  };

  const final: Json[] = [];
  for (const [index, item] of items.entries()) {
    const key = `${errorKey}.${index}`;
    const base = await own(item, key);
    const meta = isRecord(base.meta) ? base.meta : {};
    let owned = withEdits(withMeta(without(base, ['meta']), without(meta, ['cover'])), item);
    const cover = keepsCovers ? coverOf(item) : null;
    const coverOwned = cover ? coverItem(await own(cover, `${key}.meta.cover`), `${key}.meta.cover`) : null;
    const ownedMeta = isRecord(owned.meta) ? {...owned.meta} : {};
    if (coverOwned) ownedMeta.cover = coverOwned;
    else delete ownedMeta.cover_source;
    owned = withMeta(without(owned, ['meta']), ownedMeta);
    final.push(owned);
    position++;
  }

  const kept = new Set([...keptIds, ...final.map(item => String(item.id)), ...final.map(item => (isRecord((item.meta as Json | undefined)?.cover) ? String(((item.meta as Json).cover as Json).id) : ''))]);
  // The media of the thread's replies are a collection of their own, kept by `syncReplyMedia`.
  const owned = {[column]: post.id, collection: {not: 'thread_reply'}} as Prisma.MediaWhereInput;
  const release = (await tx.media.findMany({where: {...owned, id: {notIn: [...kept]}}, select: {id: true}})).map(row => row.id);
  await ctx.deleter.forRows(release, owned);
  if (owner === 'idea') await tx.idea.update({where: {id: post.id}, data: {media: final as Prisma.InputJsonValue}});
  else await tx.post.update({where: {id: post.id}, data: {media: final as Prisma.InputJsonValue}});
  return final as StoredMediaItem[];
}
