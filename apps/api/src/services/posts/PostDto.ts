import type {Post} from '@plunk/db';
import {sanitizeMeta} from '@plunk/shared';
import type {PostDto, PostMediaItem} from '@plunk/types';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The meta a post stores for its channel on every create and update (`PostMeta::forChannel`): only known keys, cleaned. */
export const metaForChannel = (meta: unknown): Json => sanitizeMeta(isRecord(meta) ? meta : {});

/** The stored meta with the sent keys on top (`PostMeta::merge`); `null` removes a key. */
export function mergeMeta(stored: unknown, incoming: unknown): Json {
  const merged = {...(isRecord(stored) ? stored : {}), ...(isRecord(incoming) ? incoming : {})};
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null));
}

export const POST_WITH_LABELS = {labels: {select: {labelId: true}}} as const;
export type PostWithLabels = Post & {labels: Array<{labelId: string}>};

export function toPostDto(post: PostWithLabels): PostDto {
  return {
    id: post.id,
    workspaceId: post.workspaceId,
    postGroupId: post.postGroupId,
    userId: post.userId,
    content: post.content,
    media: Array.isArray(post.media) ? (post.media as unknown as PostMediaItem[]) : [],
    status: post.status,
    scheduleMode: post.scheduleMode,
    createdVia: post.createdVia,
    origin: post.origin,
    scheduledAt: post.scheduledAt?.toISOString() ?? null,
    publishedAt: post.publishedAt?.toISOString() ?? null,
    socialAccountId: post.socialAccountId,
    publishStatus: post.publishStatus,
    platform: post.platform,
    contentType: post.contentType,
    platformName: post.platformName,
    platformUsername: post.platformUsername,
    platformAvatar: post.platformAvatar,
    meta: isRecord(post.meta) ? post.meta : {},
    platformPostId: post.platformPostId,
    platformUrl: post.platformUrl,
    errorMessage: post.errorMessage,
    labelIds: post.labels.map(label => label.labelId).sort(),
    approvalRequestedAt: post.approvalRequestedAt?.toISOString() ?? null,
    approvalRequestedBy: post.approvalRequestedBy,
    approvedBy: post.approvedBy,
    approvedAt: post.approvedAt?.toISOString() ?? null,
    approvalQueuePosition: post.approvalQueuePosition === 'next' || post.approvalQueuePosition === 'top' ? post.approvalQueuePosition : null,
    recurrence:
      post.recurrenceFrequency !== null && post.recurrenceInterval !== null
        ? {interval: post.recurrenceInterval, frequency: post.recurrenceFrequency, remaining: post.recurrenceRemaining ?? 0, originAt: post.recurrenceOriginAt?.toISOString() ?? null, anchorAt: post.recurrenceAnchorAt?.toISOString() ?? null}
        : null,
    createdAt: post.createdAt.toISOString(),
    updatedAt: post.updatedAt.toISOString(),
  };
}
