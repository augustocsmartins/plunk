import {localTimeToUtc, zoneOffsetMinutes} from './posting-schedule-slots.js';

/** Recurrence of a scheduled post (TryPost `RecurrenceFrequency`, `UpdatePostRecurrenceRequest`). */
export const RECURRENCE_FREQUENCIES = ['day', 'week', 'month', 'year'] as const;
export type RecurrenceFrequencyValue = (typeof RECURRENCE_FREQUENCIES)[number];
export const RECURRENCE_MAX_INTERVAL = 365;
export const RECURRENCE_MAX_TIMES = 100;
/** The last instant a recurring series may reach (`PostingSchedule::MAX_INSTANT`): 2037-12-31 23:59:59 UTC. */
export const RECURRENCE_CEILING = Date.UTC(2037, 11, 31, 23, 59, 59);

/** One recurrence rule as a post stores it. */
export interface RecurrenceRule {
  interval: number;
  frequency: RecurrenceFrequencyValue;
  remaining: number;
}

const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * `from` moved by `steps` of the frequency, on the wall clock of `timeZone` (so a daily 09:00 stays 09:00 across a
 * daylight saving change). A month or year step that lands on a day the month lacks clamps to its last day
 * (`addMonthsNoOverflow`); counting always from the series origin keeps a month-end or leap-day series from drifting.
 */
export function advanceRecurrence(from: Date, frequency: RecurrenceFrequencyValue, steps: number, timeZone: string): Date {
  const offset = zoneOffsetMinutes(from.getTime(), timeZone);
  const local = new Date(from.getTime() + offset * 60_000);
  const rest = local.getUTCSeconds() * 1000 + local.getUTCMilliseconds();
  let year = local.getUTCFullYear();
  let month = local.getUTCMonth() + 1;
  let day = local.getUTCDate();
  if (frequency === 'day' || frequency === 'week') {
    const moved = new Date(Date.UTC(year, month - 1, day + steps * (frequency === 'week' ? 7 : 1)));
    year = moved.getUTCFullYear();
    month = moved.getUTCMonth() + 1;
    day = moved.getUTCDate();
  } else {
    const total = year * 12 + (month - 1) + steps * (frequency === 'year' ? 12 : 1);
    year = Math.floor(total / 12);
    month = (total % 12) + 1;
    day = Math.min(day, daysInMonth(year, month));
  }
  return new Date(localTimeToUtc(year, month, day, local.getUTCHours(), local.getUTCMinutes(), timeZone) + rest);
}

/** The last occurrence of a rule starting at `from`: `interval * times` steps ahead. */
export const lastOccurrence = (from: Date, rule: {interval: number; frequency: RecurrenceFrequencyValue; times: number}, timeZone: string): Date =>
  advanceRecurrence(from, rule.frequency, rule.interval * rule.times, timeZone);

export interface RecurrenceInput {
  interval?: unknown;
  frequency?: unknown;
  times?: unknown;
}

const wholeNumber = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

/** Field violations of a recurrence rule (translation keys), the same for the web, the API and MCP. */
export function recurrenceViolations(input: RecurrenceInput): Array<{field: string; code: string}> {
  const errors: Array<{field: string; code: string}> = [];
  if (input.interval === undefined || input.interval === null || input.interval === '') errors.push({field: 'interval', code: 'validation.required'});
  else if (!wholeNumber(input.interval) || input.interval < 1 || input.interval > RECURRENCE_MAX_INTERVAL) errors.push({field: 'interval', code: 'validation.in'});
  if (input.frequency === undefined || input.frequency === null || input.frequency === '') errors.push({field: 'frequency', code: 'validation.required'});
  else if (!(RECURRENCE_FREQUENCIES as readonly unknown[]).includes(input.frequency)) errors.push({field: 'frequency', code: 'validation.in'});
  if (input.times === undefined || input.times === null || input.times === '') errors.push({field: 'times', code: 'validation.required'});
  else if (!wholeNumber(input.times) || input.times < 1 || input.times > RECURRENCE_MAX_TIMES) errors.push({field: 'times', code: 'validation.in'});
  return errors;
}
