import {localTimeToUtc} from '@plunk/shared';

/**
 * Where a dragged post may land and what time it gets (TryPost `resources/js/lib/calendarDrop.ts`), as pure functions over instants:
 * an hour cell takes its hour, a month day keeps the post's clock, a posting time takes its exact time, No Date clears the time.
 * Every function returns `undefined` for "not a drop", a string (UTC, to the second) for a time and `null` for No Date.
 */

export type CalendarDropTarget =
  | {kind: 'hour'; at: string}
  | {kind: 'day'; dayKey: string}
  | {kind: 'slot'; at: string; channelId: string; queueable: boolean}
  | {kind: 'undated'};

/** What the rules read of a post card. */
export interface DraggablePost {
  id: string;
  status: 'draft' | 'pending_approval' | 'scheduled' | 'publishing' | 'published' | 'failed';
  scheduledAt: string | null;
  scheduleMode: 'queue' | 'custom' | null;
  socialAccountId: string | null;
  platform: string | null;
}

/** Where a day drop or a day's "+ New" lands when there is no clock to keep. */
export const DRAFT_DAY_CLOCK = '09:00:00';
const SOON_MINUTES = 5;
const MINUTE = 60_000;
const HOUR = 3_600_000;

/** A draft with a channel, or a scheduled post more than a minute from going out, may be dragged by someone who can create posts. */
export const canDragCalendarPost = (post: DraggablePost, now: Date, canCreatePost: boolean): boolean =>
  canCreatePost && post.platform !== null && (post.status === 'draft' || (post.status === 'scheduled' && post.scheduledAt !== null && Date.parse(post.scheduledAt) > now.getTime() + MINUTE));

/** Five minutes from now, to the minute: where a drop lands when the time it names has already started. */
const soon = (now: Date): number => Math.floor((now.getTime() + SOON_MINUTES * MINUTE) / MINUTE) * MINUTE;

const formats = new Map<string, Intl.DateTimeFormat>();

export interface WallClock {
  date: string;
  hour: number;
  clock: string;
}

/** The wall clock of an instant in a zone: its day (`YYYY-MM-DD`), hour and clock (`HH:mm:ss`), read with Intl so a daylight saving change never shifts it. */
export function wallClockIn(instant: number | string | Date, timeZone: string): WallClock {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'});
    formats.set(timeZone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(new Date(instant)).map(part => [part.type, part.value]));
  return {date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), clock: `${parts.hour}:${parts.minute}:${parts.second}`};
}

/** The instant a wall-clock `YYYY-MM-DD` + `HH:mm:ss` is in a zone (a time inside a daylight saving gap moves forward, so `wallClockIn` shows the difference). */
export function wallClockToUtc(day: string, clock: string, timeZone: string): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const [hour, minute, second] = clock.split(':').map(Number) as [number, number, number?];
  return localTimeToUtc(y, m, d, hour, minute, timeZone) + (second ?? 0) * 1000;
}

const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z');

function instantOnDay(post: DraggablePost, dayKey: string, timeZone: string, now: Date): number | undefined {
  if (dayKey < wallClockIn(now, timeZone).date) return undefined;
  const clock = post.scheduledAt ? wallClockIn(post.scheduledAt, timeZone).clock : DRAFT_DAY_CLOCK;
  const instant = wallClockToUtc(dayKey, clock, timeZone);
  const landed = wallClockIn(instant, timeZone);
  // A clock that does not exist that day (the hour skipped by daylight saving) is not a drop.
  if (landed.date !== dayKey || landed.clock !== clock) return undefined;
  if (instant > now.getTime()) return instant;
  const later = soon(now);
  return wallClockIn(later, timeZone).date === dayKey ? later : undefined;
}

/** An hour cell takes the start of its hour, or, for the hour under way, five minutes from now while that is still inside the hour. */
function instantInHour(at: string, now: Date): number | undefined {
  const start = Date.parse(at);
  if (start > now.getTime()) return start;
  const later = soon(now);
  return later < start + HOUR ? later : undefined;
}

const hourOf = (instant: string, timeZone: string): string => {
  const {date, hour} = wallClockIn(instant, timeZone);
  return `${date} ${String(hour).padStart(2, '0')}`;
};

export function dropInstant(post: DraggablePost, target: CalendarDropTarget, timeZone: string, now: Date): string | null | undefined {
  if (target.kind === 'undated') return post.scheduledAt !== null ? null : undefined;
  if (target.kind === 'hour' && post.scheduledAt && hourOf(post.scheduledAt, timeZone) === hourOf(target.at, timeZone)) return undefined;
  const instant = target.kind === 'day' ? instantOnDay(post, target.dayKey, timeZone, now) : target.kind === 'hour' ? instantInHour(target.at, now) : Date.parse(target.at);
  if (instant === undefined || Number.isNaN(instant) || instant <= now.getTime() || (post.scheduledAt && Date.parse(post.scheduledAt) === instant)) return undefined;
  return iso(instant);
}

/** A queued post dropped on a free posting time of its own channel stays in the queue there. */
export const entersQueueSlot = (post: DraggablePost, target: CalendarDropTarget): boolean =>
  post.status === 'scheduled' && target.kind === 'slot' && target.queueable && target.channelId === post.socialAccountId;

/** Taking a queued post off the queue to a custom time asks first. */
export const needsCustomTimeConfirmation = (post: DraggablePost, target: CalendarDropTarget): boolean =>
  post.scheduleMode === 'queue' && post.status === 'scheduled' && !entersQueueSlot(post, target);

/** The key two targets share when they are the same cell. */
export const calendarTargetKey = (target: CalendarDropTarget): string => {
  switch (target.kind) {
    case 'hour':
      return `hour-${target.at}`;
    case 'day':
      return `day-${target.dayKey}`;
    case 'slot':
      return `slot-${target.channelId}-${target.at}`;
    default:
      return 'undated';
  }
};
