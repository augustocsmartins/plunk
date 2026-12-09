import {describe, expect, it} from 'vitest';

import {advanceRecurrence, lastOccurrence, recurrenceViolations} from '../post-recurrence.js';

const at = (iso: string) => new Date(iso);

describe('post recurrence math', () => {
  it('multiplies the step by the interval and keeps the local time across daylight saving', () => {
    const first = at('2030-03-08T12:00:00Z'); // 09:00 in Sao Paulo (-03) and 07:00 in New York (EST)
    expect(advanceRecurrence(first, 'day', 3, 'UTC').toISOString()).toBe('2030-03-11T12:00:00.000Z');
    expect(advanceRecurrence(first, 'week', 2, 'UTC').toISOString()).toBe('2030-03-22T12:00:00.000Z');
    // New York springs forward on 2030-03-10: 07:00 local stays 07:00 local (11:00 UTC).
    expect(advanceRecurrence(first, 'day', 3, 'America/New_York').toISOString()).toBe('2030-03-11T11:00:00.000Z');
  });

  it('counts months and years from the origin so a month-end or leap-day series never drifts', () => {
    const jan31 = at('2030-01-31T10:00:00Z');
    expect(advanceRecurrence(jan31, 'month', 1, 'UTC').toISOString()).toBe('2030-02-28T10:00:00.000Z');
    expect(advanceRecurrence(jan31, 'month', 2, 'UTC').toISOString()).toBe('2030-03-31T10:00:00.000Z');
    const leap = at('2028-02-29T10:00:00Z');
    expect(advanceRecurrence(leap, 'year', 1, 'UTC').toISOString()).toBe('2029-02-28T10:00:00.000Z');
    expect(advanceRecurrence(leap, 'year', 4, 'UTC').toISOString()).toBe('2032-02-29T10:00:00.000Z');
  });

  it('finds the last occurrence of a rule and validates its fields', () => {
    expect(lastOccurrence(at('2030-01-01T00:00:00Z'), {interval: 2, frequency: 'day', times: 3}, 'UTC').toISOString()).toBe('2030-01-07T00:00:00.000Z');
    expect(recurrenceViolations({interval: 1, frequency: 'day', times: 1})).toEqual([]);
    expect(recurrenceViolations({}).map((item: {field: string; code: string}) => item.field)).toEqual(['interval', 'frequency', 'times']);
    expect(recurrenceViolations({interval: 366, frequency: 'hour', times: 101}).map((item: {field: string; code: string}) => item.code)).toEqual(['validation.in', 'validation.in', 'validation.in']);
  });
});
