import type {PostCardDto} from '@plunk/types';
import {advanceRecurrence, RECURRENCE_MAX_INTERVAL, RECURRENCE_MAX_TIMES} from '@plunk/shared';

export const RECURRENCE_LIMITS = {interval: RECURRENCE_MAX_INTERVAL, times: RECURRENCE_MAX_TIMES};

export interface RecurrenceInput {
  interval: number;
  frequency: 'day' | 'week' | 'month' | 'year';
  times: number;
}

/**
 * When the series ends: the last occurrence counted from the series origin (the first post of the series) in the channel zone, so a
 * later occurrence's banner counts from where it began. `remaining` is how many occurrences follow this post.
 */
export function seriesEnd(post: Pick<PostCardDto, 'scheduledAt' | 'recurrence'>, timezone: string): Date | null {
  const rule = post.recurrence;
  const current = post.scheduledAt ? new Date(post.recurrence?.anchorAt ?? post.scheduledAt) : null;
  if (!rule || !current) return null;
  const origin = rule.originAt ? new Date(rule.originAt) : current;
  let index = 0;
  while (index < 5000 && advanceRecurrence(origin, rule.frequency, rule.interval * index, timezone).getTime() < current.getTime()) index++;
  return advanceRecurrence(origin, rule.frequency, rule.interval * (index + rule.remaining), timezone);
}
