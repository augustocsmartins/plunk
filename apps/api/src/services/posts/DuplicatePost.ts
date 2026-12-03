import {randomUUID} from 'node:crypto';

import {isContentType, type MediaItemInput, type SocialNetwork} from '@plunk/shared';

import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {createChannelPost, type DestinationWrite} from './CreatePosts.js';
import {metaForChannel, POST_WITH_LABELS, type PostWithLabels} from './PostDto.js';
import {postValidation} from './PostErrors.js';
import {postTransaction} from './PostTransaction.js';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Meta keys the system writes for a post (not the user): kept off a copy. TryPost has `reactions` (Telegram). */
const SYSTEM_KEYS = ['reactions'];

/**
 * Duplicates a post into an independent draft for the same channel, with its content, media (copied), labels and
 * settings (TryPost `DuplicatePost`). The copy never needs the queue: it is a draft.
 */
/** The destination of a copy of `original`: its content, media, meta (without system keys) and labels (also the next occurrence of a series). */
export function duplicateDestination(original: PostWithLabels): {write: Pick<DestinationWrite, 'destination' | 'labelIds' | 'legacyMedia'>} {
  const stored = Array.isArray(original.media) ? (original.media as Json[]) : [];
  const media = stored.map((item): MediaItemInput => ({
    id: item.id as string,
    meta: isRecord(item.meta) ? item.meta : undefined,
    ...(item.source ? {source: item.source as string} : {}),
    ...(item.source_meta ? {source_meta: item.source_meta as Record<string, unknown>} : {}),
  }));
  const meta = Object.fromEntries(Object.entries(isRecord(original.meta) ? original.meta : {}).filter(([key]) => !SYSTEM_KEYS.includes(key)));
  return {
    write: {
      destination: {socialAccountId: original.socialAccountId!, network: original.platform as SocialNetwork, contentType: original.contentType!, content: original.content ?? '', meta: metaForChannel(meta), media, mediaErrorKey: 'media'},
      labelIds: original.labels.map(label => label.labelId),
      legacyMedia: stored,
    },
  };
}

export async function duplicatePost(workspaceId: string, postId: string, userId: string): Promise<PostWithLabels> {
  const original = await prisma.post.findFirst({where: {id: postId, workspaceId}, include: POST_WITH_LABELS});
  if (!original) throw new NotFound('Post');
  if (!original.socialAccountId || !isContentType(original.contentType)) throw postValidation('post', 'posts.errors.choose_channel');
  const stored = Array.isArray(original.media) ? (original.media as Json[]) : [];
  const media = stored.map((item): MediaItemInput => ({
    id: item.id as string,
    meta: isRecord(item.meta) ? item.meta : undefined,
    ...(item.source ? {source: item.source as string} : {}),
    ...(item.source_meta ? {source_meta: item.source_meta as Record<string, unknown>} : {}),
  }));
  const meta = Object.fromEntries(Object.entries(isRecord(original.meta) ? original.meta : {}).filter(([key]) => !SYSTEM_KEYS.includes(key)));
  const write: DestinationWrite = {
    destination: {
      socialAccountId: original.socialAccountId,
      network: original.platform as SocialNetwork,
      contentType: original.contentType,
      content: original.content ?? '',
      meta: metaForChannel(meta),
      media,
      mediaErrorKey: 'media',
    },
    postGroupId: randomUUID(),
    status: 'draft',
    scheduledAt: null,
    queue: null,
    queueSlot: false,
    labelIds: original.labels.map(label => label.labelId),
    createdVia: 'web',
    legacyMedia: stored,
  };
  const copy = await postTransaction([], ctx => createChannelPost(ctx, userId, workspaceId, write));
  return prisma.post.findUniqueOrThrow({where: {id: copy.id}, include: POST_WITH_LABELS});
}
