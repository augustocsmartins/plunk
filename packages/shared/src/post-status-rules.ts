/**
 * Post status gates and the `scheduled_at` contract, ported from TryPost's `PostStatusRules`
 * so the web, API and MCP entry points cannot drift.
 */
import {filled} from './post-helpers.js';

export const POST_STATUSES = ['draft', 'pending_approval', 'scheduled', 'publishing', 'published', 'failed'] as const;
export type PostStatusValue = (typeof POST_STATUSES)[number];

export const POST_PUBLISH_STATUSES = ['pending', 'publishing', 'retrying', 'pending_review', 'published', 'failed', 'rejected', 'deleted'] as const;
export type PostPublishStatusValue = (typeof POST_PUBLISH_STATUSES)[number];

export const QUEUE_POSITIONS = ['next', 'top'] as const;
export type QueuePositionValue = (typeof QUEUE_POSITIONS)[number];

/** A scheduled instant must stay below this ceiling (TryPost `before:2038-01-19`). */
export const SCHEDULE_CEILING = Date.UTC(2038, 0, 19);

const EDIT_BLOCKED: readonly PostStatusValue[] = ['published', 'failed', 'publishing'];
const DELETE_BLOCKED: readonly PostStatusValue[] = ['publishing', 'published', 'failed'];

export interface PostState {
  status: PostStatusValue;
  publishStatus?: PostPublishStatusValue | null;
  scheduledAt?: Date | string | null;
}

export function isDeletedOnNetwork(post: PostState): boolean {
  return post.status === 'published' && post.publishStatus === 'deleted';
}

/** Statuses where the post can no longer be edited. */
export function blocksEditing(post: PostState): boolean {
  return EDIT_BLOCKED.includes(post.status);
}

/** A published post the network deleted has nothing left to protect, so it may be removed here too. */
export function blocksDeletion(post: PostState): boolean {
  return DELETE_BLOCKED.includes(post.status) && !isDeletedOnNetwork(post);
}

/** True when the status is `scheduled` and the post has no future schedule to reuse. */
export function requiresExplicitSchedule(post: PostState | null | undefined, status: unknown, now: Date = new Date()): boolean {
  if (status !== 'scheduled') return false;
  const existing = post?.scheduledAt;
  if (existing === null || existing === undefined) return true;
  return new Date(existing).getTime() <= now.getTime();
}

export interface ScheduleInput {
  status?: unknown;
  scheduled_at?: unknown;
  queue?: unknown;
  queue_slot?: unknown;
}

const toTime = (value: unknown): number => (value instanceof Date ? value.getTime() : typeof value === 'string' || typeof value === 'number' ? new Date(value).getTime() : Number.NaN);

/**
 * Validation of `scheduled_at`, `queue` and `queue_slot` on create and update (TryPost `scheduledAtRules`,
 * `queueRules` and the composition validator). Returns translation keys per field.
 */
export function scheduleViolations(input: ScheduleInput, post: PostState | null = null, now: Date = new Date()): Array<{field: string; code: string}> {
  const errors: Array<{field: string; code: string}> = [];
  const scheduled = input.status === 'scheduled';
  const queued = filled(input.queue) || filled(input.queue_slot);

  if (filled(input.queue)) {
    if (!(QUEUE_POSITIONS as readonly unknown[]).includes(input.queue)) errors.push({field: 'queue', code: 'validation.in'});
    if (!scheduled) errors.push({field: 'queue', code: 'validation.prohibited_unless'});
    if (filled(input.scheduled_at)) errors.push({field: 'queue', code: 'posts.errors.queue_with_scheduled_at'});
  }
  if (filled(input.queue_slot)) {
    if (!scheduled) errors.push({field: 'queue_slot', code: 'validation.prohibited_unless'});
    if (filled(input.queue)) errors.push({field: 'queue_slot', code: 'validation.prohibits'});
    if (Number.isNaN(toTime(input.queue_slot))) errors.push({field: 'queue_slot', code: 'validation.date'});
  }

  if (!queued && requiresExplicitSchedule(post, input.status, now) && !filled(input.scheduled_at)) {
    errors.push({field: 'scheduled_at', code: 'validation.required'});
  }
  if (filled(input.scheduled_at)) {
    const time = toTime(input.scheduled_at);
    if (Number.isNaN(time)) errors.push({field: 'scheduled_at', code: 'validation.date'});
    else {
      if (scheduled && time <= now.getTime()) errors.push({field: 'scheduled_at', code: 'validation.after'});
      if (time >= SCHEDULE_CEILING) errors.push({field: 'scheduled_at', code: 'validation.before'});
    }
  }
  return errors;
}

/** Guards publishing a post's stored state without resubmitting its channel (publish now, approve). */
export function storedPostPublishViolation(post: {socialAccountId?: string | null}): {field: string; code: string} | null {
  return post.socialAccountId ? null : {field: 'social_account_id', code: 'posts.errors.choose_channel'};
}
