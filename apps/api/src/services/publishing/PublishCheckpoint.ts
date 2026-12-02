/** Crash-resume state kept in `Post.errorContext` (TryPost `PublishCheckpoint`, `ThreadProgress`, `LimitRetryPolicy`). */
import {createHash} from 'node:crypto';

export type PostContext = Record<string, unknown>;

export const INSTAGRAM_WORKFLOW = 'instagram_workflow';
export const INSTAGRAM_STATUS = 'instagram_status';
export const INSTAGRAM_COMMENT_PENDING = 'instagram_comment_pending';
export const THREAD_PROGRESS = 'thread_progress';
export const LIMIT_RETRIES = 'limit_retries';
export const MEDIA_WARNINGS = 'media_warnings';
/** TikTok: the id its init call returned, its last status and when the init happened (TryPost `PublishCheckpoint::TIKTOK_*`). */
export const TIKTOK_PUBLISH_ID = 'tiktok_publish_id';
export const TIKTOK_STATUS = 'tiktok_status';
export const TIKTOK_INIT_AT = 'tiktok_init_at';
/** Hosted TikTok photo derivatives (TryPost) and X media ids: kept so a limit wait can drop them; Plunk hosts neither, but the key stays dropped. */
export const TIKTOK_DERIVATIVE_PATHS = 'tiktok_derivative_paths';
export const X_MEDIA = 'x_media';
/**
 * Stage 5 hardening (decision D5, a deliberate step beyond TryPost): every call that creates something on a network
 * stores what the network answered here, before any wait or any second call, so a retry after a crash never publishes twice.
 * Shape: `{[step]: result}`. See {@link NetworkPublisher}'s `PublishContext.once`.
 */
export const PUBLISH_STEPS = 'publish_steps';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export const contextOf = (value: unknown): PostContext => (isRecord(value) ? value : {});

const isFilled = (value: unknown): boolean => {
  if (value === null || value === undefined || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  return isRecord(value) ? Object.keys(value).length > 0 : true;
};

/** Whether a checkpoint key holds something: an empty value, list or object is none. */
export const hasCheckpoint = (context: PostContext | null | undefined, key: string): boolean => isFilled(context?.[key]);

/** TikTok's checkpoint reads (`PublishCheckpoint::tiktokPublishId`, `tiktokStatus`): a non-empty string, else null. */
export const tiktokPublishId = (context: PostContext | null | undefined): string | null => nonEmptyString(context?.[TIKTOK_PUBLISH_ID]);
export const tiktokStatus = (context: PostContext | null | undefined): string | null => nonEmptyString(context?.[TIKTOK_STATUS]);
/** When TikTok accepted the publish (`PublishCheckpoint::tiktokInitAt`): the moment its status checks are timed from; null when absent or unreadable. */
export function tiktokInitAt(context: PostContext | null | undefined): Date | null {
  const value = nonEmptyString(context?.[TIKTOK_INIT_AT]);
  if (value === null) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** X's media checkpoint (`PublishCheckpoint::xMedia`): the scalar ids that are not empty, as strings; an empty list when it is not a list. */
export const xMedia = (context: PostContext | null | undefined): string[] => {
  const list = context?.[X_MEDIA];
  if (!Array.isArray(list)) return [];
  return list.filter(id => (typeof id === 'string' || typeof id === 'number') && String(id) !== '').map(String);
};

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** The steps a post's publication already did on the network (D5), keyed by step; empty when none. */
export const publishSteps = (context: PostContext | null | undefined): Record<string, unknown> => {
  const steps = context?.[PUBLISH_STEPS];
  return isRecord(steps) ? steps : {};
};

/**
 * What a wait for a network limit drops from the checkpoints: a refused TikTok publish id is dead and X media ids expire before a
 * long wait ends (TryPost `waitForLimitRetry`). Thread progress and the D5 steps stay, so the retry resumes where it stopped.
 */
export const DISCARDED_ON_LIMIT_WAIT: readonly string[] = [TIKTOK_PUBLISH_ID, TIKTOK_STATUS, TIKTOK_INIT_AT, TIKTOK_DERIVATIVE_PATHS, X_MEDIA];

export function withoutLimitWaitCheckpoints(context: PostContext, extra: readonly string[] = []): PostContext {
  const dropped = new Set([...DISCARDED_ON_LIMIT_WAIT, ...extra]);
  return Object.fromEntries(Object.entries(context).filter(([key]) => !dropped.has(key)));
}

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

/**
 * sha1 of `[text, media ids]`, the identity of a segment across a retry (TryPost `ThreadProgress::hash`). A segment with a poll adds it
 * as a third member, so a segment without one keeps the hash it had before polls and a poll changes it.
 */
export const segmentHash = (text: string, mediaIds: string[] = [], poll: unknown = null): string => {
  const segment: unknown[] = [text, mediaIds];
  if (isFilled(poll)) segment.push(poll);
  return createHash('sha1').update(JSON.stringify(segment)).digest('hex');
};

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

/** The root is published when its segment has a remote id and a recorded hash (TryPost `ThreadProgress::hasPublishedRoot`). */
export const hasPublishedRoot = (context: PostContext | null | undefined): boolean => segmentAt(context, 0) !== null;
