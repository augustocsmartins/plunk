/** Crash-resume state kept in `Post.errorContext` (TryPost `PublishCheckpoint`, `ThreadProgress`, `LimitRetryPolicy`). */
import {createHash} from 'node:crypto';

export type PostContext = Record<string, unknown>;

export const INSTAGRAM_WORKFLOW = 'instagram_workflow';
export const INSTAGRAM_STATUS = 'instagram_status';
export const INSTAGRAM_COMMENT_PENDING = 'instagram_comment_pending';
export const THREAD_PROGRESS = 'thread_progress';
export const LIMIT_RETRIES = 'limit_retries';
export const MEDIA_WARNINGS = 'media_warnings';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export const contextOf = (value: unknown): PostContext => (isRecord(value) ? value : {});

/** The Instagram workflow checkpoint, or null when there is none (an empty object is none). */
export function instagramWorkflow(context: PostContext | null | undefined): Record<string, unknown> | null {
  const workflow = context?.[INSTAGRAM_WORKFLOW];
  return isRecord(workflow) && Object.keys(workflow).length > 0 ? workflow : null;
}

export interface ThreadSegment {
  hash: string;
  id: string;
  url?: string | null;
}

const segmentAt = (context: PostContext | null | undefined, index: number): ThreadSegment | null => {
  const list = context?.[THREAD_PROGRESS];
  const segment = Array.isArray(list) ? (list[index] as Record<string, unknown> | undefined) : undefined;
  return segment && typeof segment.hash === 'string' && typeof segment.id === 'string' ? (segment as unknown as ThreadSegment) : null;
};

/** The segments already published, contiguous from the root. */
export function publishedSegments(context: PostContext | null | undefined): ThreadSegment[] {
  const published: ThreadSegment[] = [];
  for (let segment = segmentAt(context, 0); segment !== null; segment = segmentAt(context, published.length)) published.push(segment);
  return published;
}

/** sha1 of `[text, media ids]`, the identity of a segment across a retry (TryPost `ThreadProgress::hash`). */
export const segmentHash = (text: string, mediaIds: string[] = []): string => createHash('sha1').update(JSON.stringify([text, mediaIds])).digest('hex');

/** The published segments a retry keeps: the root always, then each reply whose hash is unchanged. */
export function resumableSegments(context: PostContext | null | undefined, replyHashes: string[]): ThreadSegment[] {
  const kept: ThreadSegment[] = [];
  for (const [position, segment] of publishedSegments(context).entries()) {
    if (position !== 0 && segment.hash !== replyHashes[position - 1]) break;
    kept.push(segment);
  }
  return kept;
}

/** A comment write was started and no id of it was kept: it may or may not exist on Instagram. */
export function instagramCommentIsUnconfirmed(context: PostContext | null | undefined): boolean {
  if (context?.[INSTAGRAM_COMMENT_PENDING] !== true) return false;
  const id = segmentAt(context, 1)?.id;
  return id === undefined || id === '';
}

/** "X of Y published" prefix for a thread that stopped midway (TryPost `ThreadProgress::failureMessage`). */
export function threadFailureMessage(message: string, context: PostContext | null | undefined, totalSegments: number): string {
  const published = publishedSegments(context).length;
  return published > 0 && published < totalSegments ? `Published ${published} of ${totalSegments} posts in the thread: ${message}` : message;
}

export const BACKOFF_SECONDS = [3600, 7200, 14400];
export const MAX_DELAY_SECONDS = 86400;
export const UNIQUE_ATTEMPT_OFFSET = 1000;

export const limitRetriesSoFar = (context: PostContext | null | undefined): number => Number(context?.[LIMIT_RETRIES] ?? 0) || 0;

/** When a refused-for-a-limit publish tries again: 1 h, 2 h, 4 h, or the network's reset when later (at most 24 h); null when spent. */
export function nextLimitAttemptAt(retriesSoFar: number, networkResetAt: Date | null = null, now = new Date()): Date | null {
  const backoff = BACKOFF_SECONDS[retriesSoFar];
  if (backoff === undefined) return null;
  const retryAt = new Date(now.getTime() + backoff * 1000);
  if (networkResetAt === null || networkResetAt <= retryAt) return retryAt;
  const ceiling = new Date(now.getTime() + MAX_DELAY_SECONDS * 1000);
  return networkResetAt > ceiling ? ceiling : networkResetAt;
}
