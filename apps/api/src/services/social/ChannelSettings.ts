import type {Prisma} from '@plunk/db';
import {
  canonicalTimeZone,
  DEFAULT_POSTING_GOAL,
  generatePostingSchedule,
  MAX_POSTING_GOAL,
  MAX_TIMES_PER_DAY,
  scheduleFromArray,
  slotCount,
} from '@plunk/shared';
import type {ChannelScheduleSource, ChannelSettingsDto, PostingDay, SocialChannelDto, SocialPlatform} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {type FieldError, NotFound, ValidationError} from '../../exceptions/index.js';
import {withChannelLocks} from '../posts/QueueLock.js';
import {reflowLocked} from '../posts/ReflowQueue.js';
import {toDto} from './SocialAccountService.js';

export const CHANNEL_REORDER_STALE = 'Your channels changed since you loaded the page. Refresh and try again.';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const field = (name: string, message: string, code: string): FieldError => ({field: name, message, code});
const include = {automationChannel: true} as const;

function asSchedule(value: unknown): PostingDay[] | null {
  return Array.isArray(value) ? (value as PostingDay[]) : null;
}

/** Field errors of a posting schedule, keyed like the request body (`postingSchedule.1.times.0`). */
export function scheduleErrors(input: unknown, prefix = 'postingSchedule'): FieldError[] {
  if (!Array.isArray(input) || input.length !== 7) return [field(prefix, 'A posting schedule has exactly seven days.', 'invalid_schedule')];
  const errors: FieldError[] = [];
  const seen = new Set<number>();
  input.forEach((entry: {day?: unknown; enabled?: unknown; times?: unknown} | null, index) => {
    const day = entry?.day;
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6) {
      errors.push(field(`${prefix}.${index}.day`, 'Choose a day from Sunday to Saturday.', 'invalid_day'));
    } else if (seen.has(day)) {
      errors.push(field(`${prefix}.${index}.day`, 'Each day appears once.', 'duplicate_day'));
    } else {
      seen.add(day);
    }
    if (entry?.enabled !== undefined && typeof entry.enabled !== 'boolean') errors.push(field(`${prefix}.${index}.enabled`, 'Enabled must be true or false.', 'invalid_enabled'));
    const times = entry?.times ?? [];
    if (!Array.isArray(times)) {
      errors.push(field(`${prefix}.${index}.times`, 'Times must be a list.', 'invalid_times'));
      return;
    }
    if (times.length > MAX_TIMES_PER_DAY) errors.push(field(`${prefix}.${index}.times`, `Up to ${MAX_TIMES_PER_DAY} times per day.`, 'too_many_times'));
    times.forEach((time, position) => {
      if (typeof time !== 'string' || !TIME.test(time)) errors.push(field(`${prefix}.${index}.times.${position}`, 'Use the HH:MM format.', 'invalid_time'));
      else if (times.indexOf(time) !== position || times.lastIndexOf(time) !== position) {
        errors.push(field(`${prefix}.${index}.times.${position}`, 'Each time appears once a day.', 'duplicate_time'));
      }
    });
  });
  return errors;
}

async function load(workspaceId: string, accountId: string) {
  const account = await prisma.socialAccount.findFirst({where: {id: accountId, workspaceId}, include});
  if (!account) throw new NotFound('Social channel');
  return account;
}

/** A channel's time zone, weekly posting goal and posting schedule, and the order of the workspace's channels. */
export class ChannelSettings {
  static async get(workspaceId: string, accountId: string): Promise<ChannelSettingsDto> {
    const [account, others] = await Promise.all([
      load(workspaceId, accountId),
      prisma.socialAccount.findMany({
        where: {workspaceId, id: {not: accountId}, NOT: {postingSchedule: {equals: null as unknown as Prisma.InputJsonValue}}},
        orderBy: [{position: 'asc'}, {createdAt: 'asc'}, {id: 'asc'}],
        take: 200,
      }),
    ]);
    const otherChannels: ChannelScheduleSource[] = others.flatMap(other => {
      const schedule = asSchedule(other.postingSchedule);
      return schedule ? [{
        id: other.id, platform: other.platform as SocialPlatform, displayName: other.displayName, username: other.username,
        avatarUrl: other.avatarUrl, slotCount: slotCount(schedule),
      }] : [];
    });
    return {channel: toDto(account), otherChannels};
  }

  static async update(workspaceId: string, accountId: string, body: Record<string, unknown>): Promise<SocialChannelDto> {
    await load(workspaceId, accountId);
    const errors: FieldError[] = [];
    const timezone = canonicalTimeZone(body.timezone);
    if (!timezone) errors.push(field('timezone', 'Choose a valid time zone.', 'invalid_timezone'));
    const goal = body.postingGoal;
    if (typeof goal !== 'number' || !Number.isInteger(goal) || goal < 1 || goal > MAX_POSTING_GOAL) {
      errors.push(field('postingGoal', `Choose a goal from 1 to ${MAX_POSTING_GOAL} posts a week.`, 'invalid_goal'));
    }
    errors.push(...scheduleErrors(body.postingSchedule));
    if (errors.length) throw new ValidationError(errors, errors[0]!.message);

    const schedule = scheduleFromArray(body.postingSchedule);
    return this.save(workspaceId, accountId, {timezone: timezone!, postingGoal: goal as number, postingSchedule: schedule as unknown as Prisma.InputJsonValue});
  }

  /** `goal` saves the chosen goal with a schedule that matches it; `recommended` rebuilds the schedule for the goal the channel has. */
  static async generate(workspaceId: string, accountId: string, mode: 'goal' | 'recommended', goal?: unknown): Promise<SocialChannelDto> {
    const account = await load(workspaceId, accountId);
    let target = account.postingGoal ?? DEFAULT_POSTING_GOAL;
    if (mode === 'goal') {
      if (typeof goal !== 'number' || !Number.isInteger(goal) || goal < 1 || goal > MAX_POSTING_GOAL) {
        throw new ValidationError([field('goal', `Choose a goal from 1 to ${MAX_POSTING_GOAL} posts a week.`, 'invalid_goal')]);
      }
      target = goal;
    }
    const schedule = generatePostingSchedule(account.platform as SocialPlatform, target);
    return this.save(workspaceId, accountId, {postingGoal: target, postingSchedule: schedule as unknown as Prisma.InputJsonValue});
  }

  /** Takes the schedule of another channel of the workspace, never its time zone. */
  static async copy(workspaceId: string, accountId: string, from: unknown): Promise<SocialChannelDto> {
    await load(workspaceId, accountId);
    if (typeof from !== 'string' || from === '') throw new ValidationError([field('from', 'Choose a channel to copy from.', 'required')]);
    const source = await load(workspaceId, from);
    const schedule = asSchedule(source.postingSchedule);
    if (!schedule) throw new ValidationError([field('from', 'That channel has no posting schedule to copy.', 'no_schedule')]);
    return this.save(workspaceId, accountId, {postingSchedule: schedule as unknown as Prisma.InputJsonValue});
  }

  /**
   * Saves the settings and reflows the channel's queue in one transaction under the channel lock (TryPost
   * `UpdatePostingSchedule`): queued posts keep their slot while it still exists, move with a time zone change to the same
   * local clock time, and a busy queue fails the whole change instead of leaving posts on the old zone.
   */
  private static async save(workspaceId: string, accountId: string, data: Prisma.SocialAccountUpdateManyMutationInput): Promise<SocialChannelDto> {
    await withChannelLocks([accountId], async tx => {
      const before = await tx.socialAccount.findFirst({where: {id: accountId, workspaceId}, select: {timezone: true}});
      if (!before) throw new NotFound('Social channel');
      await tx.socialAccount.updateMany({where: {id: accountId, workspaceId}, data});
      await reflowLocked(tx, accountId, {previousTimezone: before.timezone});
    });
    return toDto(await load(workspaceId, accountId));
  }

  /**
   * Persists the order the dashboard shows: the ids must be exactly the workspace's channels, once each, or nothing changes
   * (the list the person saw is stale). Positions are 0, 1, 2… in the order given.
   */
  static async reorder(workspaceId: string, ids: string[]): Promise<void> {
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "workspaces" WHERE "id" = ${workspaceId} FOR UPDATE`;
      const current = await tx.socialAccount.findMany({where: {workspaceId}, select: {id: true}});
      const known = new Set(current.map(account => account.id));
      if (ids.length !== known.size || new Set(ids).size !== ids.length || ids.some(id => !known.has(id))) {
        throw new ValidationError([field('ids', CHANNEL_REORDER_STALE, 'stale')], CHANNEL_REORDER_STALE);
      }
      for (const [position, id] of ids.entries()) await tx.socialAccount.update({where: {id}, data: {position}});
    });
  }
}
