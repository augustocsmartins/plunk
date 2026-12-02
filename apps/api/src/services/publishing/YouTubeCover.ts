/**
 * The cover image of a YouTube video (TryPost `YouTubeCover`, `ThumbnailWarning`): YouTube only takes it once the video is processed
 * (`jobs/youtube-cover.ts` waits for that, then sends it). Why it did not take it is kept in `Post.errorContext`; the post stays published.
 */
import {coverOfFirstMedia} from './FacebookCover.js';
import type {PostContext} from './PublishCheckpoint.js';

export const YOUTUBE_THUMBNAIL_WARNING = 'youtube_thumbnail_warning';

/** Why YouTube did not set the cover as the thumbnail of a video that is live (`thumbnails.set` errors). */
export type ThumbnailWarning = 'forbidden' | 'daily_limit' | 'invalid_image' | 'failed';
const WARNINGS: readonly string[] = ['forbidden', 'daily_limit', 'invalid_image', 'failed'];

/** The warning for a refusal YouTube answered with this status (`YouTubeCover::warningFor`). */
export function warningFor(status: number | null): ThumbnailWarning {
  if (status === 403) return 'forbidden';
  if (status === 429) return 'daily_limit';
  if (status === 400) return 'invalid_image';
  return 'failed';
}

export const thumbnailWarningOf = (context: PostContext | null | undefined): ThumbnailWarning | null => {
  const value = context?.[YOUTUBE_THUMBNAIL_WARNING];
  return typeof value === 'string' && WARNINGS.includes(value) ? (value as ThumbnailWarning) : null;
};

/** The warning sits next to the publication result, which publishing again clears. */
export const withThumbnailWarning = (context: PostContext | null, warning: ThumbnailWarning): PostContext => ({...(context ?? {}), [YOUTUBE_THUMBNAIL_WARNING]: warning});

export interface CoverAwaitingPost {
  origin: string;
  publishStatus: string;
  platformPostId: string | null;
  media: unknown;
}

/** A YouTube video Plunk published with an image picked as its cover, waiting for its cover (`YouTubeCover::isAwaitedBy`). */
export const isAwaitingCover = (post: CoverAwaitingPost): boolean =>
  post.origin === 'plunk' && post.publishStatus === 'published' && post.platformPostId !== null && post.platformPostId !== '' && coverOfFirstMedia(post.media) !== null;
