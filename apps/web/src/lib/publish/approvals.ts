import type {PostCardDto} from '@plunk/types';

import {wallClockToUtc} from '../composer/schedule';

/** What an approver chooses for a pending post: nothing (as asked), a new time, or publish now (TryPost `PostApproval::rules`). */
export interface ApprovalChoice {
  scheduled_at?: string;
  publish_now?: boolean;
}

/** A request that cannot be approved as asked: a timed one whose time has passed, or one that asked to publish now (it has no time). */
export function needsNewTime(post: Pick<PostCardDto, 'status' | 'scheduleMode' | 'scheduledAt'>, now: Date = new Date()): boolean {
  if (post.status !== 'pending_approval' || post.scheduleMode === 'queue') return false;
  return post.scheduledAt === null || new Date(post.scheduledAt).getTime() <= now.getTime();
}

/** What the request asked for: the queue (next or top), a time, or nothing (publish now). */
export type RequestedWhen = {kind: 'queue'; position: 'next' | 'top'} | {kind: 'time'; at: string} | {kind: 'now'};

export function requestedWhen(post: Pick<PostCardDto, 'scheduleMode' | 'scheduledAt' | 'approvalQueuePosition'>): RequestedWhen {
  if (post.scheduleMode === 'queue' && post.scheduledAt === null) return {kind: 'queue', position: post.approvalQueuePosition === 'top' ? 'top' : 'next'};
  if (post.scheduledAt !== null) return {kind: 'time', at: post.scheduledAt};
  return {kind: 'now'};
}

/** A time typed in the channel's zone as the instant the API takes. */
export const typedTimeToInstant = (wallClock: string, timezone: string): string => wallClockToUtc(wallClock, timezone);
