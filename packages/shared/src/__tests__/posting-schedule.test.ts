import {describe, expect, it} from 'vitest';

import {
  canonicalTimeZone,
  clearedSchedule,
  DEFAULT_POSTING_GOAL,
  emptySchedule,
  generatePostingSchedule,
  isValidTimeZone,
  MAX_POSTING_GOAL,
  MAX_TIMES_PER_DAY,
  PostingScheduleError,
  recommendedPostingWindows,
  scheduleFromArray,
  scheduleWithDayEnabled,
  scheduleWithoutTime,
  scheduleWithTime,
  slotCount,
} from '../posting-schedule.js';

const times = (schedule: ReturnType<typeof emptySchedule>) => schedule.flatMap(day => day.times);

describe('PostingSchedule', () => {
  it('empty has seven enabled days without times', () => {
    const days = emptySchedule();
    expect(days).toHaveLength(7);
    expect(days.map(day => day.day)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect([...new Set(days.map(day => day.enabled))]).toEqual([true]);
    expect(times(days)).toEqual([]);
  });

  it('fromArray sorts and dedupes times and orders days', () => {
    const input = emptySchedule().reverse();
    input[5] = {day: 1, enabled: true, times: ['18:00', '09:30', '18:00']};
    input[1] = {day: 5, enabled: true, times: []};
    const schedule = scheduleFromArray(input);
    expect(schedule.map(day => day.day)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(schedule[1]!.times).toEqual(['09:30', '18:00']);
  });

  it.each([
    ['six days', emptySchedule().slice(0, 6)],
    ['bad time', emptySchedule().map(day => (day.day === 2 ? {...day, times: ['25:00']} : day))],
    ['single digit time', emptySchedule().map(day => (day.day === 2 ? {...day, times: ['9:07']} : day))],
    ['duplicate day', emptySchedule().map(day => (day.day === 3 ? {...day, day: 2} : day))],
    ['too many times', emptySchedule().map(day => (day.day === 1 ? {...day, times: ['01:00', '02:00', '03:00', '04:00', '05:00']} : day))],
    ['not a list', 'nope'],
    ['times not a list', emptySchedule().map(day => (day.day === 1 ? {...day, times: 'x'} : day))],
    ['day not an integer', emptySchedule().map(day => (day.day === 1 ? {...day, day: 1.5} : day))],
  ])('fromArray rejects malformed input: %s', (_name, input) => {
    expect(() => scheduleFromArray(input)).toThrow(PostingScheduleError);
  });

  it('withTime adds sorted, ignores duplicates and enforces the daily limit', () => {
    const schedule = scheduleWithTime(scheduleWithTime(scheduleWithTime(emptySchedule(), 1, '18:00'), 1, '09:00'), 1, '09:00');
    expect(schedule[1]!.times).toEqual(['09:00', '18:00']);
    const full = scheduleWithTime(scheduleWithTime(schedule, 1, '10:00'), 1, '11:00');
    expect(full[1]!.times).toHaveLength(MAX_TIMES_PER_DAY);
    expect(() => scheduleWithTime(full, 1, '12:00')).toThrow(PostingScheduleError);
    expect(() => scheduleWithTime(full, 9, '12:00')).toThrow(PostingScheduleError);
    expect(() => scheduleWithTime(schedule, 1, '24:00')).toThrow(PostingScheduleError);
  });

  it('withoutTime, withDayEnabled, cleared and slotCount', () => {
    const schedule = scheduleWithTime(scheduleWithTime(scheduleWithTime(emptySchedule(), 0, '10:00'), 1, '09:00'), 1, '18:00');
    expect(slotCount(schedule)).toBe(3);
    expect(scheduleWithoutTime(schedule, 1, '09:00')[1]!.times).toEqual(['18:00']);
    expect(slotCount(scheduleWithDayEnabled(schedule, 1, false))).toBe(1);
    expect(scheduleWithDayEnabled(schedule, 1, false)[1]!.times).toEqual(['09:00', '18:00']);
    expect(slotCount(clearedSchedule(schedule))).toBe(0);
    expect(clearedSchedule(scheduleWithDayEnabled(schedule, 1, false))[1]!.enabled).toBe(false);
  });

  it('operations never mutate the original', () => {
    const original = emptySchedule();
    scheduleWithTime(original, 2, '08:00');
    scheduleWithDayEnabled(original, 2, false);
    expect(slotCount(original)).toBe(0);
    expect(original[2]!.enabled).toBe(true);
  });
});

describe('generatePostingSchedule', () => {
  const minute = () => 17;

  it.each([1, 3, 7, 10, 28])('the goal decides how many times are generated: %i', goal => {
    expect(slotCount(generatePostingSchedule('INSTAGRAM', goal, minute))).toBe(goal);
  });

  it('up to seven posts land on distinct days', () => {
    expect(generatePostingSchedule('FACEBOOK', 7, minute).map(day => day.times.length)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  it('times follow the best windows with the random minute', () => {
    const windows = recommendedPostingWindows('TIKTOK');
    const schedule = generatePostingSchedule('TIKTOK', 3, minute);
    for (const [day, hour] of windows.slice(0, 3)) expect(schedule[day]!.times).toContain(`${String(hour).padStart(2, '0')}:17`);
  });

  it('goals outside 1..28 are clamped, and a missing goal is the default', () => {
    expect(slotCount(generatePostingSchedule('YOUTUBE', 0, minute))).toBe(1);
    expect(slotCount(generatePostingSchedule('YOUTUBE', 99, minute))).toBe(MAX_POSTING_GOAL);
    expect(slotCount(generatePostingSchedule('PINTEREST', undefined, minute))).toBe(DEFAULT_POSTING_GOAL);
  });

  it('every network has 28 distinct windows and the random minute defaults to a valid minute', () => {
    for (const platform of ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM'] as const) {
      const windows = recommendedPostingWindows(platform);
      expect(new Set(windows.map(([day, hour]) => `${day}-${hour}`)).size).toBe(28);
    }
    for (const day of generatePostingSchedule('TELEGRAM', 28)) for (const time of day.times) expect(time).toMatch(/^\d\d:[0-5]\d$/);
  });
});

describe('time zones', () => {
  it('accepts IANA zones and rejects anything else', () => {
    expect(isValidTimeZone('Europe/Warsaw')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Base')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(42)).toBe(false);
  });

  it('canonicalises a legacy alias and passes a canonical zone through', () => {
    expect(canonicalTimeZone('Canada/East-Saskatchewan')).toBe('America/Regina');
    expect(canonicalTimeZone('Europe/Warsaw')).toBe('Europe/Warsaw');
    expect(canonicalTimeZone('Mars/Base')).toBeNull();
  });
});
