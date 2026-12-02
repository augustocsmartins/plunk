import {canonicalTimeZone, localTimeToUtc} from '@plunk/shared';
import type {WeekStartValue} from '@plunk/types';

/** Calendar-day arithmetic in a display time zone for the calendar and the weekly counts (TryPost `CarbonImmutable` in `BuildCalendarPageProps`). */

export interface Ymd {
  y: number;
  m: number;
  d: number;
}

const DAY = 86_400_000;
const formats = new Map<string, Intl.DateTimeFormat>();

/** `YYYY-MM-DD` of an instant in a zone. */
export function dayOf(at: Date, timeZone: string): string {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit'});
    formats.set(timeZone, format);
  }
  return format.format(at);
}

export function parseYmd(value: unknown): Ymd | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const ymd = {y: Number(match[1]), m: Number(match[2]), d: Number(match[3])};
  const check = new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d));
  return check.getUTCFullYear() === ymd.y && check.getUTCMonth() === ymd.m - 1 && check.getUTCDate() === ymd.d ? ymd : null;
}

const fromUtc = (ms: number): Ymd => {
  const date = new Date(ms);
  return {y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate()};
};
const toUtc = ({y, m, d}: Ymd): number => Date.UTC(y, m - 1, d);

export const formatYmd = ({y, m, d}: Ymd): string => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
export const addDays = (ymd: Ymd, days: number): Ymd => fromUtc(toUtc(ymd) + days * DAY);
export const todayIn = (timeZone: string, now: Date = new Date()): Ymd => parseYmd(dayOf(now, timeZone))!;

/** The first day of the week holding the day, for a week that starts on Monday or Sunday. */
export function startOfWeek(ymd: Ymd, weekStartsOn: WeekStartValue): Ymd {
  const weekday = new Date(toUtc(ymd)).getUTCDay();
  const first = weekStartsOn === 'sunday' ? 0 : 1;
  return addDays(ymd, -((weekday - first + 7) % 7));
}

export const startOfMonth = (ymd: Ymd): Ymd => ({y: ymd.y, m: ymd.m, d: 1});
export const endOfMonth = (ymd: Ymd): Ymd => fromUtc(Date.UTC(ymd.y, ymd.m, 0));

/** The instant a local day begins in the zone. */
export const startInstant = (ymd: Ymd, timeZone: string): Date => new Date(localTimeToUtc(ymd.y, ymd.m, ymd.d, 0, 0, timeZone));

/** A zone PHP-style normalised: its canonical name, else the fallback, else UTC (`Timezone::known`/`normalize`). */
export const resolveZone = (value: unknown, fallback: unknown = 'UTC'): string => canonicalTimeZone(value) ?? canonicalTimeZone(fallback) ?? 'UTC';

/** `[start, end)` of the week of `now` in a zone (`CountPostsSentThisWeek`). */
export function currentWeek(timeZone: string, weekStartsOn: WeekStartValue, now: Date = new Date()): {start: Date; end: Date} {
  const first = startOfWeek(todayIn(timeZone, now), weekStartsOn);
  return {start: startInstant(first, timeZone), end: startInstant(addDays(first, 7), timeZone)};
}
