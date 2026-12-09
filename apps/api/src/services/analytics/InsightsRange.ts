/**
 * Periods of the results screens (TryPost `DateRange`, `ResolveAnalyticsRangePreset`, `ResolveAnalyticsDateRange`, `PeriodBuckets`;
 * `INV-M 5.1`). A range is whole calendar days in the viewer's zone: publications are counted on the day their instant falls on
 * there, while follower snapshots keep the network's UTC date (`observedThrough`). Pure: no I/O.
 */
import {localTimeToUtc} from '@plunk/shared';

export const RANGE_PRESETS = ['7d', '30d', 'mtd', 'custom'] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];
export const DEFAULT_PRESET: RangePreset = '30d';

const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const dayMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);
export const addDays = (date: string, days: number): string => isoDay(dayMs(date) + days * DAY);
export const isDateString = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(dayMs(value)) && isoDay(dayMs(value)) === value;

/**
 * The installation's time zone: the server's configured zone (`TZ`, else the runtime's), UTC when neither is a valid IANA name.
 * Stage 6 reports count days in it, never in the browser's zone (the workspace has no screen to choose a zone).
 */
export function installationTimeZone(): string {
  const valid = (zone: string | undefined | null) => {
    if (!zone) return null;
    try {
      return new Intl.DateTimeFormat('en-CA', {timeZone: zone}).resolvedOptions().timeZone;
    } catch {
      return null;
    }
  };
  return valid(process.env.TZ) ?? valid(new Intl.DateTimeFormat().resolvedOptions().timeZone) ?? 'UTC';
}

/** The viewer's calendar date of an instant. */
export function localDate(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit'}).formatToParts(instant);
  const get = (type: string) => parts.find(part => part.type === type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The UTC instant a local calendar day begins. */
export function startOfLocalDay(date: string, timeZone: string): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(localTimeToUtc(year, month, day, 0, 0, timeZone));
}

export class DateRange {
  readonly observedThrough: string;

  constructor(readonly start: string, readonly end: string, readonly timeZone = 'UTC', observedThrough?: string) {
    if (start > end) throw new Error('The analytics date range must start before it ends.');
    this.observedThrough = observedThrough && observedThrough > end ? observedThrough : end;
  }

  get days(): number {
    return Math.round((dayMs(this.end) - dayMs(this.start)) / DAY) + 1;
  }

  /** The same number of days immediately before. */
  previous(): DateRange {
    return new DateRange(addDays(this.start, -this.days), addDays(this.start, -1), this.timeZone);
  }

  /** The instant the first day begins in the viewer's zone. */
  get startsAt(): Date {
    return startOfLocalDay(this.start, this.timeZone);
  }

  /** The instant the day after the last begins (exclusive end). */
  get endsBefore(): Date {
    return startOfLocalDay(addDays(this.end, 1), this.timeZone);
  }

  localDate(instant: Date): string {
    return localDate(instant, this.timeZone);
  }

  contains(instant: Date): boolean {
    const day = this.localDate(instant);
    return day >= this.start && day <= this.end;
  }

  toJSON(): {start: string; end: string} {
    return {start: this.start, end: this.end};
  }
}

export interface RangeInput {
  range?: unknown;
  start?: unknown;
  end?: unknown;
}

export interface RangeBounds {
  first: string | null;
  last: string | null;
}

/**
 * `7d` is today minus 6 through today, `30d` today minus 29, `mtd` the first of the month; `custom` needs both dates, is clamped to the
 * bounds of the data and falls back to the default preset when invalid. The default is 30 days.
 */
export function resolveRange(input: RangeInput, timeZone: string, now: Date, bounds: RangeBounds = {first: null, last: null}): {preset: RangePreset; range: DateRange} {
  const today = localDate(now, timeZone);
  // The follower snapshots of the network's UTC day that has already rolled over still belong to the viewer's today.
  const utcToday = isoDay(now.getTime());
  const observed = utcToday > today ? utcToday : today;
  const make = (start: string, end: string, preset: RangePreset) => ({preset, range: new DateRange(start, end, timeZone, end === today ? observed : undefined)});
  const preset = RANGE_PRESETS.includes(input.range as RangePreset) ? (input.range as RangePreset) : DEFAULT_PRESET;
  if (preset === '7d') return make(addDays(today, -6), today, '7d');
  if (preset === 'mtd') return make(`${today.slice(0, 7)}-01`, today, 'mtd');
  if (preset === 'custom' && isDateString(input.start) && isDateString(input.end) && input.start <= input.end) {
    let start = input.start;
    let end = input.end > today ? today : input.end;
    if (bounds.first && start < bounds.first) start = bounds.first;
    if (bounds.last && end > bounds.last) end = bounds.last;
    if (start <= end) return make(start, end, 'custom');
  }
  return make(addDays(today, -29), today, '30d');
}

export type Resolution = 'daily' | 'weekly' | 'monthly';
/** At most 14 days daily, at most 90 weekly, else monthly (`PeriodBuckets`). */
export const resolutionOf = (range: DateRange): Resolution => (range.days <= 14 ? 'daily' : range.days <= 90 ? 'weekly' : 'monthly');

export interface Bucket {
  start: string;
  end: string;
}

/** `weekStartsOn`: 0 Sunday .. 6 Saturday; a weekly bucket ends on the day before the week start. */
export function bucketsFor(range: DateRange, weekStartsOn = 0, resolution: Resolution = resolutionOf(range)): Bucket[] {
  const buckets: Bucket[] = [];
  let cursor = range.start;
  while (cursor <= range.end) {
    let boundary = cursor;
    if (resolution === 'weekly') {
      const weekday = new Date(dayMs(cursor)).getUTCDay();
      boundary = addDays(cursor, (weekStartsOn + 6 - weekday + 7) % 7);
    } else if (resolution === 'monthly') {
      const [year, month] = cursor.split('-').map(Number) as [number, number];
      boundary = `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
    }
    const last = boundary < range.end ? boundary : range.end;
    buckets.push({start: cursor, end: last});
    cursor = addDays(last, 1);
  }
  return buckets;
}

/** The bucket index of each day in the buckets. */
export function bucketIndex(buckets: Bucket[]): Map<string, number> {
  const index = new Map<string, number>();
  buckets.forEach((bucket, i) => {
    for (let day = bucket.start; day <= bucket.end; day = addDays(day, 1)) index.set(day, i);
  });
  return index;
}

/** Channel charts are daily up to 92 days, weekly beyond (`BuildChannelMetricSeries:27,52`). */
export const channelResolution = (range: DateRange): 'daily' | 'weekly' => (range.days <= 92 ? 'daily' : 'weekly');
