/**
 * A channel's recurring weekly posting times, local to the channel time zone.
 * Always seven days ordered Sunday (0) to Saturday (6); each day keeps its times while switched off so
 * switching it back on restores them. Every operation returns a new schedule.
 */
import type {PostingDay} from '@plunk/types';

export const MAX_TIMES_PER_DAY = 4;
export const MAX_POSTING_GOAL = 28;
export const DEFAULT_POSTING_GOAL = 3;

export type {PostingDay};

export type PostingSchedule = PostingDay[];

export class PostingScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PostingScheduleError';
  }
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function assertTime(time: unknown): asserts time is string {
  if (typeof time !== 'string' || !TIME.test(time)) throw new PostingScheduleError('Times must be HH:MM.');
}

function assertDay(day: number): void {
  if (!Number.isInteger(day) || day < 0 || day > 6) throw new PostingScheduleError('Invalid day.');
}

export function emptySchedule(): PostingSchedule {
  return Array.from({length: 7}, (_, day) => ({day, enabled: true, times: []}));
}

export function scheduleFromArray(input: unknown): PostingSchedule {
  if (!Array.isArray(input) || input.length !== 7) throw new PostingScheduleError('A posting schedule has exactly seven days.');
  const byDay = new Map<number, PostingDay>();
  for (const entry of input as Array<{day?: unknown; enabled?: unknown; times?: unknown} | null>) {
    const day = entry?.day;
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6 || byDay.has(day)) {
      throw new PostingScheduleError('Invalid or duplicate day.');
    }
    const times = entry?.times ?? [];
    if (!Array.isArray(times)) throw new PostingScheduleError('Times must be a list.');
    for (const time of times) assertTime(time);
    const unique = [...new Set(times as string[])].sort();
    if (unique.length > MAX_TIMES_PER_DAY) throw new PostingScheduleError('Too many times for one day.');
    byDay.set(day, {day, enabled: entry?.enabled === undefined ? true : Boolean(entry.enabled), times: unique});
  }
  return [...byDay.values()].sort((a, b) => a.day - b.day);
}

function replaceDay(schedule: PostingSchedule, day: number, changes: Partial<Omit<PostingDay, 'day'>>): PostingSchedule {
  assertDay(day);
  return schedule.map(entry => (entry.day === day ? {...entry, ...changes, times: [...(changes.times ?? entry.times)]} : {...entry, times: [...entry.times]}));
}

export function scheduleWithTime(schedule: PostingSchedule, day: number, time: string): PostingSchedule {
  assertDay(day);
  assertTime(time);
  const times = schedule[day]!.times;
  if (times.includes(time)) return replaceDay(schedule, day, {});
  if (times.length >= MAX_TIMES_PER_DAY) throw new PostingScheduleError('Too many times for one day.');
  return replaceDay(schedule, day, {times: [...times, time].sort()});
}

export function scheduleWithoutTime(schedule: PostingSchedule, day: number, time: string): PostingSchedule {
  assertDay(day);
  return replaceDay(schedule, day, {times: schedule[day]!.times.filter(entry => entry !== time)});
}

export function scheduleWithDayEnabled(schedule: PostingSchedule, day: number, enabled: boolean): PostingSchedule {
  return replaceDay(schedule, day, {enabled});
}

export function clearedSchedule(schedule: PostingSchedule): PostingSchedule {
  return schedule.map(entry => ({...entry, times: []}));
}

/** How many times the enabled days post in a week. */
export function slotCount(schedule: PostingSchedule): number {
  return schedule.reduce((total, entry) => total + (entry.enabled ? entry.times.length : 0), 0);
}

type Network = 'INSTAGRAM' | 'FACEBOOK' | 'THREADS' | 'TIKTOK' | 'YOUTUBE' | 'PINTEREST' | 'TELEGRAM';

const WEEKDAYS_FIRST = [2, 3, 4, 1, 5, 6, 0];
const WEEKEND_FIRST = [5, 6, 0, 4, 3, 2, 1];
const WINDOWS: Record<Network, [days: number[], hours: number[]]> = {
  INSTAGRAM: [WEEKDAYS_FIRST, [11, 19, 13, 9]],
  FACEBOOK: [WEEKDAYS_FIRST, [9, 13, 11, 15]],
  THREADS: [WEEKDAYS_FIRST, [9, 12, 18, 20]],
  TIKTOK: [[2, 4, 5, 3, 1, 6, 0], [19, 12, 16, 21]],
  YOUTUBE: [WEEKEND_FIRST, [15, 17, 12, 19]],
  PINTEREST: [WEEKEND_FIRST, [20, 14, 21, 15]],
  TELEGRAM: [[1, 2, 3, 4, 5, 6, 0], [9, 12, 18, 20]],
};

/** The 28 best [day, hour] windows of a network, best first. */
export function recommendedPostingWindows(platform: Network): Array<[day: number, hour: number]> {
  const [days, hours] = WINDOWS[platform];
  const windows: Array<[number, number]> = [];
  for (let block = 0; block < 4; block++) {
    days.forEach((day, rank) => windows.push([day, hours[(block + rank) % 4]!]));
  }
  return windows;
}

export function generatePostingSchedule(
  platform: Network,
  goal: number = DEFAULT_POSTING_GOAL,
  randomMinute: () => number = () => Math.floor(Math.random() * 60),
): PostingSchedule {
  const clamped = Math.max(1, Math.min(MAX_POSTING_GOAL, Math.trunc(goal)));
  let schedule = emptySchedule();
  for (const [day, hour] of recommendedPostingWindows(platform).slice(0, clamped)) {
    schedule = scheduleWithTime(schedule, day, `${String(hour).padStart(2, '0')}:${String(randomMinute()).padStart(2, '0')}`);
  }
  return schedule;
}

/** The canonical IANA name of a zone (legacy aliases resolve to their current name), or null when it is not a zone. */
export function canonicalTimeZone(zone: unknown): string | null {
  if (typeof zone !== 'string' || zone.trim() === '') return null;
  try {
    return new Intl.DateTimeFormat('en-US', {timeZone: zone}).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export function isValidTimeZone(zone: unknown): zone is string {
  return canonicalTimeZone(zone) !== null;
}
