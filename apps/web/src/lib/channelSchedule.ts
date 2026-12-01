import type {PostingDay} from '@plunk/types';

/** Day 0 is Sunday, as in the schedule. */
export function weekStartDay(locale: string): number {
  try {
    const intlLocale = new Intl.Locale(locale) as Intl.Locale & {getWeekInfo?: () => {firstDay: number}; weekInfo?: {firstDay: number}};
    const first = intlLocale.getWeekInfo?.().firstDay ?? intlLocale.weekInfo?.firstDay ?? 7;
    return first % 7;
  } catch {
    return 0;
  }
}

/** The days in the order a week starts for the locale (Sunday first for pt-BR and en-US, Monday first for en-GB). */
export function orderedDays(schedule: PostingDay[], locale: string): PostingDay[] {
  const start = weekStartDay(locale);
  return [...schedule].sort((a, b) => ((a.day - start + 7) % 7) - ((b.day - start + 7) % 7));
}

export function dayName(day: number, locale: string, width: 'long' | 'short' = 'long'): string {
  return new Intl.DateTimeFormat(locale, {weekday: width, timeZone: 'UTC'}).format(new Date(Date.UTC(2024, 0, 7 + day)));
}

/** `HH:MM` as the locale writes a clock time (12 hour or 24 hour). */
export function clockTime(time: string, locale: string): string {
  const [hour, minute] = time.split(':').map(Number);
  return new Intl.DateTimeFormat(locale, {hour: 'numeric', minute: '2-digit', timeZone: 'UTC'}).format(new Date(Date.UTC(2000, 0, 1, hour, minute)));
}

/** The whole-hour window a recommended time falls in: 09:30 is 09:00 to 10:00. */
export function hourWindow(time: string): {start: string; end: string} {
  const hour = Number(time.slice(0, 2));
  return {start: `${String(hour).padStart(2, '0')}:00`, end: `${String((hour + 1) % 24).padStart(2, '0')}:00`};
}

export function slotsOf(schedule: PostingDay[] | null): number {
  return schedule ? schedule.reduce((total, day) => total + (day.enabled ? day.times.length : 0), 0) : 0;
}

/** The IANA zones the browser knows, with the one it runs in first. */
export function timeZones(): {browser: string | null; all: string[]} {
  const supported = (Intl as unknown as {supportedValuesOf?: (key: string) => string[]}).supportedValuesOf?.('timeZone') ?? [];
  const all = [...new Set(['UTC', ...supported])].sort((a, b) => a.localeCompare(b));
  let browser: string | null = null;
  try {
    browser = Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    browser = null;
  }
  return {browser, all};
}
