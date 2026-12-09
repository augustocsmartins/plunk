import {randomUUID} from 'node:crypto';

import {advanceRecurrence, RECURRENCE_CEILING, type RecurrenceFrequencyValue, recurrenceViolations} from '@plunk/shared';
import signale from 'signale';

import {prisma} from '../../database/prisma.js';
import {NotAllowed, NotFound, ValidationError} from '../../exceptions/index.js';
import {createChannelPost} from './CreatePosts.js';
import {duplicateDestination} from './DuplicatePost.js';
import {publishesDirectly} from './PostApproval.js';
import {messageFor, postValidation, violationErrors} from './PostErrors.js';
import {POST_WITH_LABELS} from './PostDto.js';
import {postTransaction} from './PostTransaction.js';
import {PostEvents} from './PostEvents.js';

const CLEARED = {recurrenceInterval: null, recurrenceFrequency: null, recurrenceRemaining: null, recurrenceAnchorAt: null, recurrenceOriginAt: null} as const;

/** The zone a series counts in: the channel's (an IANA alias resolves through `Intl`, so a legacy name keeps its rules). */
const zoneOf = (timezone: string | null | undefined): string => {
  try {
    return new Intl.DateTimeFormat('en', {timeZone: timezone ?? 'UTC'}).resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
};

export interface RecurrenceRuleInput {
  interval?: unknown;
  frequency?: unknown;
  times?: unknown;
}

/**
 * Makes a scheduled post repeat, or stops it (TryPost `UpdatePostRecurrence` and its request). Changing a rule is for
 * members who publish directly; stopping one is open to whoever may edit the post. The last occurrence must stay before 2038
 * in the channel's time zone.
 */
export async function setPostRecurrence(workspaceId: string, postId: string, actorId: string, rule: RecurrenceRuleInput | null) {
  const membership = await prisma.membership.findUnique({where: {userId_workspaceId: {userId: actorId, workspaceId}}, select: {role: true, requiresApproval: true}});
  if (!membership) throw new NotAllowed('You do not have access to this workspace.');
  const post = await prisma.post.findFirst({where: {id: postId, workspaceId}, include: {socialAccount: {select: {timezone: true}}}});
  if (!post) throw new NotFound('Post');
  if (rule === null) {
    await prisma.post.update({where: {id: postId}, data: CLEARED});
  } else {
    if (!publishesDirectly(membership)) throw new NotAllowed('Only members who publish directly can change a recurrence.');
    const errors = violationErrors(recurrenceViolations(rule));
    if (errors.length > 0) throw new ValidationError(errors, errors[0]!.message);
    if (post.status !== 'scheduled' || post.scheduledAt === null) throw postValidation('post', 'posts.recurrence.errors.not_scheduled');
    const interval = rule.interval as number;
    const times = rule.times as number;
    const frequency = rule.frequency as RecurrenceFrequencyValue;
    if (post.socialAccountId && advanceRecurrence(post.scheduledAt, frequency, interval * times, zoneOf(post.socialAccount?.timezone)).getTime() > RECURRENCE_CEILING) {
      throw new ValidationError([{field: 'times', message: messageFor('posts.recurrence.errors.too_far'), code: 'posts.recurrence.errors.too_far'}], messageFor('posts.recurrence.errors.too_far'));
    }
    await prisma.post.update({where: {id: postId}, data: {recurrenceInterval: interval, recurrenceFrequency: frequency, recurrenceRemaining: times, recurrenceAnchorAt: null, recurrenceOriginAt: null}});
  }
  return prisma.post.findUniqueOrThrow({where: {id: postId}, include: POST_WITH_LABELS});
}

/**
 * The series origin (in the channel's zone) and the index of the current occurrence in it. A post moved off its series
 * starts a new one at its own time.
 */
function position(origin: Date | null, current: Date, frequency: RecurrenceFrequencyValue, interval: number, zone: string): {origin: Date; index: number} {
  if (origin !== null) {
    for (let index = 0; index <= 100_000; index++) {
      const occurrence = advanceRecurrence(origin, frequency, interval * index, zone);
      if (occurrence.getTime() > current.getTime()) break;
      if (occurrence.getTime() === current.getTime()) return {origin, index};
    }
  }
  return {origin: current, index: 0};
}

/**
 * Continues a recurring series once one of its posts has settled, published or failed (TryPost `ScheduleNextOccurrence`):
 * the post hands its rule to a copy scheduled for the next occurrence still in the future. Every occurrence is counted from
 * the series origin in the channel's time zone, so a month-end or leap-day series never drifts and keeps its local time
 * across daylight saving. Runs under the post's row lock and clears the rule in the same transaction as the copy, so a
 * retried settlement never creates a second one; a copy that fails leaves the rule on the post for the next settlement.
 * Bounded: one copy per settled post, and at most `remaining` steps to catch up past a long outage.
 */
export async function scheduleNextOccurrence(postId: string, now = new Date()): Promise<string | null> {
  try {
    return await postTransaction([], async ctx => {
      const {tx} = ctx;
      await tx.$queryRaw`SELECT "id" FROM "posts" WHERE "id" = ${postId} FOR UPDATE`;
      const post = await tx.post.findUnique({where: {id: postId}, include: {...POST_WITH_LABELS, socialAccount: {select: {timezone: true}}}});
      if (!post || post.recurrenceFrequency === null || post.recurrenceInterval === null) return null;
      const current = post.recurrenceAnchorAt ?? post.scheduledAt;
      const author = post.userId ? await tx.membership.findUnique({where: {userId_workspaceId: {userId: post.userId, workspaceId: post.workspaceId}}, select: {userId: true}}) : null;
      const owner = author ?? (await tx.membership.findFirst({where: {workspaceId: post.workspaceId, role: 'OWNER'}, orderBy: {createdAt: 'asc'}, select: {userId: true}}));
      if (!current || !post.socialAccountId || !owner) {
        await tx.post.update({where: {id: postId}, data: CLEARED});
        return null;
      }
      const frequency = post.recurrenceFrequency;
      const interval = post.recurrenceInterval;
      const remaining = post.recurrenceRemaining ?? 0;
      const zone = zoneOf(post.socialAccount?.timezone);
      const {origin, index} = position(post.recurrenceOriginAt, current, frequency, interval, zone);
      let steps = 1;
      let next = advanceRecurrence(origin, frequency, interval * (index + steps), zone);
      while (steps <= remaining && next.getTime() <= now.getTime()) {
        steps++;
        next = advanceRecurrence(origin, frequency, interval * (index + steps), zone);
      }
      const left = remaining - steps;
      if (left < 0 || next.getTime() > RECURRENCE_CEILING) {
        await tx.post.update({where: {id: postId}, data: CLEARED});
        return null;
      }
      const {write} = duplicateDestination(post);
      const copy = await createChannelPost(ctx, owner.userId, post.workspaceId, {
        ...write,
        postGroupId: randomUUID(),
        status: 'scheduled',
        scheduledAt: next,
        queue: null,
        queueSlot: false,
        createdVia: post.createdVia,
        now,
      });
      if (left > 0) await tx.post.update({where: {id: copy.id}, data: {recurrenceInterval: interval, recurrenceFrequency: frequency, recurrenceRemaining: left, recurrenceOriginAt: origin}});
      await tx.post.update({where: {id: postId}, data: CLEARED});
      ctx.afterCommit(async () => {
        await PostEvents.emit('post.created', copy);
        await PostEvents.emit('post.scheduled', copy);
      });
      return copy.id;
    });
  } catch (error) {
    signale.error('[POST-RECURRENCE] Could not schedule the next occurrence', postId, error instanceof Error ? error.name : error);
    return null;
  }
}
