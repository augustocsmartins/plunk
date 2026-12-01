/** Calendar-day arithmetic and date text for the calendar page, in the display zone (TryPost `Calendar.vue`, `date.ts` and `dayjs` helpers) over plain `YYYY-MM-DD` keys. */

export type WeekStart = 'monday' | 'sunday';

export interface Ymd {
  y: number;
  m: number;
  d: number;
}

const DAY = 86_400_000;
const utcMs = ({y, m, d}: Ymd): number => Date.UTC(y, m - 1, d);
const fromMs = (ms: number): Ymd => {
  const date = new Date(ms);
  return {y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate()};
};

export function parseYmd(value: string): Ymd {
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  return {y, m, d};
}
export const formatYmd = ({y, m, d}: Ymd): string => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
export const addDays = (ymd: Ymd, days: number): Ymd => fromMs(utcMs(ymd) + days * DAY);
export const addDaysKey = (key: string, days: number): string => formatYmd(addDays(parseYmd(key), days));
export const startOfMonthKey = (key: string): string => formatYmd({...parseYmd(key), d: 1});
export const addMonthsKey = (key: string, months: number): string => {
  const {y, m} = parseYmd(key);
  const total = y * 12 + (m - 1) + months;
  return formatYmd({y: Math.floor(total / 12), m: (total % 12) + 1, d: 1});
};
export function startOfWeekKey(key: string, weekStartsOn: WeekStart): string {
  const ymd = parseYmd(key);
  const weekday = new Date(utcMs(ymd)).getUTCDay();
  const first = weekStartsOn === 'sunday' ? 0 : 1;
  return formatYmd(addDays(ymd, -((weekday - first + 7) % 7)));
}

/** The days a period shows: three for the days view, seven for the week. */
export const DAYS_SPAN = 3;
export const periodKeys = (start: string, length: number): string[] => Array.from({length}, (_, index) => addDaysKey(start, index));

/** The weeks of a month's grid, from the week holding the 1st to the week holding the last day. */
export function monthWeeks(monthKey: string, weekStartsOn: WeekStart): string[][] {
  const first = startOfWeekKey(startOfMonthKey(monthKey), weekStartsOn);
  const {y, m} = parseYmd(monthKey);
  const last = formatYmd({y, m, d: new Date(Date.UTC(y, m, 0)).getUTCDate()});
  const weeks: string[][] = [];
  for (let start = first; start <= last; start = addDaysKey(start, 7)) weeks.push(periodKeys(start, 7));
  return weeks;
}

/** The date a key names, as noon UTC, so formatting it in UTC never crosses a day. */
const noon = (key: string): Date => new Date(utcMs(parseYmd(key)) + 12 * 3_600_000);
const utcFormat = (locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => new Intl.DateTimeFormat(locale, {...options, timeZone: 'UTC'});

export const weekdayName = (key: string, locale: string, width: 'long' | 'short'): string => utcFormat(locale, {weekday: width}).format(noon(key));
export const dayNumber = (key: string): string => String(parseYmd(key).d);
export const monthTitle = (key: string, locale: string): string => utcFormat(locale, {month: 'long', year: 'numeric'}).format(noon(key));

/** "5–11 January 2031", "28 Dec – 3 January 2031", or both years when they differ. */
export function periodTitle(start: string, length: number, locale: string): string {
  const end = addDaysKey(start, length - 1);
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const options: Intl.DateTimeFormatOptions = sameMonth ? {day: 'numeric', month: 'long', year: 'numeric'} : sameYear ? {day: 'numeric', month: 'short', year: 'numeric'} : {day: 'numeric', month: 'short', year: 'numeric'};
  const format = utcFormat(locale, options) as Intl.DateTimeFormat & {formatRange(a: Date, b: Date): string};
  return format.formatRange(noon(start), noon(end));
}

/** The title on a phone: only the month(s). */
export function shortPeriodTitle(start: string, length: number, locale: string): string {
  const end = addDaysKey(start, length - 1);
  if (start.slice(0, 7) === end.slice(0, 7)) return monthTitle(start, locale);
  const month = (key: string, withYear: boolean) => utcFormat(locale, withYear ? {month: 'short', year: 'numeric'} : {month: 'short'}).format(noon(key));
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return `${month(start, !sameYear)} – ${month(end, true)}`;
}

const timeFormats = new Map<string, Intl.DateTimeFormat>();
function timeFormat(locale: string, timeZone: string): Intl.DateTimeFormat {
  const key = `${locale}|${timeZone}`;
  let format = timeFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, {hour: 'numeric', minute: '2-digit', timeZone});
    timeFormats.set(key, format);
  }
  return format;
}

/** The clock of an instant in a zone, in the order and 12/24-hour form of the language ("3:30 PM", "15:30"). */
export const formatTime = (at: string | number, timeZone: string, locale: string): string => timeFormat(locale, timeZone).format(new Date(at));

/** "Mon, Jan 5" in the order of the language, in the zone. */
export const formatWeekdayMonthDay = (at: string | number, timeZone: string, locale: string): string => new Intl.DateTimeFormat(locale, {weekday: 'short', month: 'short', day: 'numeric', timeZone}).format(new Date(at));

/** "Jan 5, 3:30 PM": the year joins when the date is in another year than `now`. */
export function formatMonthDayTime(at: string | number, timeZone: string, locale: string, now: Date = new Date()): string {
  const year = (value: number | Date) => new Intl.DateTimeFormat('en-CA', {year: 'numeric', timeZone}).format(value);
  const instant = new Date(at);
  const showYear = year(instant) !== year(now);
  return new Intl.DateTimeFormat(locale, {month: 'short', day: 'numeric', ...(showYear ? {year: 'numeric'} : {}), hour: 'numeric', minute: '2-digit', timeZone}).format(instant);
}

/** The label of an hour row ("2 AM", "02:00"). */
export const formatHourLabel = (hour: number, locale: string): string => new Intl.DateTimeFormat(locale, {hour: 'numeric', ...(locale.startsWith('pt') ? {minute: '2-digit'} : {}), timeZone: 'UTC'}).format(new Date(Date.UTC(2000, 0, 1, hour)));
