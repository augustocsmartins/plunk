import {describe, expect, it} from 'vitest';

import {emptySchedule, scheduleWithDayEnabled, scheduleWithTime} from '../posting-schedule.js';
import {hasSlotAt, MAX_SLOT_INSTANT, nextSlots, slotsBetween} from '../posting-schedule-slots.js';

const at = (iso: string) => new Date(iso);
const withTimes = (...entries: Array<[number, string]>) => entries.reduce((schedule, [day, time]) => scheduleWithTime(schedule, day, time), emptySchedule());
const local = (date: Date, zone: string) =>
  new Intl.DateTimeFormat('sv-SE', {timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).format(date).replace(',', '');
const utc = (date: Date) => date.toISOString().slice(0, 16).replace('T', ' ');

// Ported from TryPost: tests/Unit/Support/PostingScheduleNextSlotsTest.php and PostingScheduleSlotsBetweenTest.php.
describe('nextSlots', () => {
  it('comes after the given instant, skips disabled days and is ordered', () => {
    const schedule = scheduleWithTime(scheduleWithDayEnabled(withTimes([1, '09:00'], [1, '18:00'], [3, '12:00']), 3, false), 5, '08:30');
    const slots = nextSlots(schedule, at('2026-10-05T10:00:00-03:00'), 'America/Sao_Paulo', 4);
    expect(slots.map(slot => local(slot, 'America/Sao_Paulo'))).toEqual(['2026-10-05 18:00', '2026-10-09 08:30', '2026-10-12 09:00', '2026-10-12 18:00']);
  });

  it('respects half-hour offsets', () => {
    const [slot] = nextSlots(withTimes([2, '09:00']), at('2026-10-05T00:00:00Z'), 'Asia/Kolkata', 1);
    expect(utc(slot!)).toBe('2026-10-06 03:30');
  });

  it('moves a nonexistent local time forward on a spring-forward day', () => {
    const [slot] = nextSlots(withTimes([0, '02:30']), at('2026-03-28T12:00:00+01:00'), 'Europe/Warsaw', 1);
    expect(local(slot!, 'Europe/Warsaw')).toBe('2026-03-29 03:30');
  });

  it('uses the first occurrence of an ambiguous local time on a fall-back day', () => {
    const [slot] = nextSlots(withTimes([0, '02:30']), at('2026-10-24T12:00:00+02:00'), 'Europe/Warsaw', 1);
    expect(utc(slot!)).toBe('2026-10-25 00:30');
  });

  it('yields no slots for an empty or all-off schedule', () => {
    const now = new Date();
    expect(nextSlots(emptySchedule(), now, 'UTC', 3)).toEqual([]);
    expect(nextSlots(scheduleWithDayEnabled(withTimes([1, '09:00']), 1, false), now, 'UTC', 3)).toEqual([]);
  });

  it('never goes past the 2037 ceiling', () => {
    const slots = nextSlots(withTimes([4, '10:00']), at('2037-12-20T00:00:00Z'), 'UTC', 10);
    expect(slots).toHaveLength(2);
    expect(utc(slots[1]!).slice(0, 10)).toBe('2037-12-31');
  });

  it('keeps a time shifted by a spring-forward gap ordered with the times after it', () => {
    const slots = nextSlots(withTimes([0, '02:30'], [0, '03:15']), at('2026-03-07T12:00:00-05:00'), 'America/New_York', 2);
    expect(slots.map(slot => local(slot, 'America/New_York'))).toEqual(['2026-03-08 03:15', '2026-03-08 03:30']);
  });

  it('yields a single slot when a gap-shifted time lands on another time', () => {
    const slots = nextSlots(withTimes([0, '02:30'], [0, '03:30']), at('2026-03-07T12:00:00-05:00'), 'America/New_York', 2);
    expect(slots.map(slot => local(slot, 'America/New_York'))).toEqual(['2026-03-08 03:30', '2026-03-15 02:30']);
  });

  it('knows whether an instant is a slot', () => {
    const schedule = withTimes([1, '09:00']);
    expect(hasSlotAt(schedule, at('2026-10-05T09:00:00Z'), 'UTC')).toBe(true);
    expect(hasSlotAt(schedule, at('2026-10-05T09:01:00Z'), 'UTC')).toBe(false);
  });
});

describe('slotsBetween', () => {
  const mondayWednesday = () => withTimes([1, '09:00'], [3, '09:00']);

  it('returns every slot inside the range in ascending UTC order', () => {
    const slots = slotsBetween(mondayWednesday(), at('2026-10-05T00:00:00Z'), at('2026-10-18T23:59:00Z'), 'America/Sao_Paulo');
    expect(slots.map(utc)).toEqual(['2026-10-05 12:00', '2026-10-07 12:00', '2026-10-12 12:00', '2026-10-14 12:00']);
  });

  it('returns nothing when until is before after, or the schedule is empty', () => {
    expect(slotsBetween(mondayWednesday(), at('2026-10-10T00:00:00Z'), at('2026-10-05T00:00:00Z'), 'UTC')).toEqual([]);
    expect(slotsBetween(emptySchedule(), at('2026-10-05T00:00:00Z'), at('2026-10-18T00:00:00Z'), 'UTC')).toEqual([]);
  });

  it('stops at the 2037 ceiling for a far future until', () => {
    const slots = slotsBetween(withTimes([1, '09:00']), at('2026-10-05T00:00:00Z'), at('2040-01-01T00:00:00Z'), 'UTC');
    expect(slots.length).toBeGreaterThan(0);
    expect(slots[slots.length - 1]!.getTime()).toBeLessThanOrEqual(MAX_SLOT_INSTANT);
  });

  it('includes a slot exactly at until and excludes one exactly at after', () => {
    const slots = slotsBetween(mondayWednesday(), at('2026-10-05T09:00:00Z'), at('2026-10-07T09:00:00Z'), 'UTC');
    expect(slots.map(utc)).toEqual(['2026-10-07 09:00']);
  });
});
