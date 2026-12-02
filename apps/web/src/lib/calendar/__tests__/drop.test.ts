import {describe, expect, it} from 'vitest';

import {addDaysKey, addMonthsKey, formatHourLabel, formatMonthDayTime, formatTime, monthWeeks, periodTitle, shortPeriodTitle, startOfWeekKey, weekdayName} from '../dates';
import {calendarTargetKey, canDragCalendarPost, type CalendarDropTarget, dropInstant, entersQueueSlot, needsCustomTimeConfirmation, wallClockIn, wallClockToUtc} from '../drop';
import {calendarItems, postStatusKey} from '../cards';
import {NOW, post} from './fixtures';

const at = (iso: string) => new Date(iso);
const hour = (iso: string): CalendarDropTarget => ({kind: 'hour', at: iso});
const day = (dayKey: string): CalendarDropTarget => ({kind: 'day', dayKey});

// Ported from TryPost: tests/Browser/CalendarDragAndDropTest.php (the cases that need a real pointer keep their rule here as a pure function).
describe('where a drop lands', () => {
  const p = post('p1');

  it('an hour takes the start of its hour', () => {
    expect(dropInstant(p, hour('2030-01-10T10:00:00Z'), 'UTC', NOW)).toBe('2030-01-10T10:00:00Z');
  });

  it('past hours and past days are not drop targets', () => {
    expect(dropInstant(p, hour('2030-01-07T09:00:00Z'), 'UTC', NOW)).toBeUndefined();
    expect(dropInstant(p, day('2030-01-06'), 'UTC', NOW)).toBeUndefined();
  });

  it('a drag that ends on its own cell sends nothing', () => {
    expect(dropInstant(p, hour('2030-01-09T15:00:00Z'), 'UTC', NOW)).toBeUndefined();
    expect(dropInstant(post('q', {scheduledAt: '2030-01-09T15:40:00Z'}), hour('2030-01-09T15:00:00Z'), 'UTC', NOW)).toBeUndefined();
    expect(dropInstant(p, day('2030-01-09'), 'UTC', NOW)).toBeUndefined();
  });

  it('the hour under way takes a drop five minutes from now while that is still inside the hour', () => {
    expect(dropInstant(p, hour('2030-01-07T12:00:00Z'), 'UTC', at('2030-01-07T12:20:30Z'))).toBe('2030-01-07T12:25:00Z');
    expect(dropInstant(p, hour('2030-01-07T12:00:00Z'), 'UTC', at('2030-01-07T12:56:00Z'))).toBeUndefined();
  });

  it('a month drop keeps the clock time', () => {
    expect(dropInstant(p, day('2030-01-12'), 'UTC', NOW)).toBe('2030-01-12T15:00:00Z');
  });

  it('a month drop on today after that time lands five minutes from now', () => {
    expect(dropInstant(post('q', {scheduledAt: '2030-01-09T09:00:00Z'}), day('2030-01-07'), 'UTC', NOW)).toBe('2030-01-07T12:05:00Z');
  });

  it('a month drop on today is refused when five minutes from now is already tomorrow', () => {
    expect(dropInstant(post('q', {scheduledAt: '2030-01-09T09:00:00Z'}), day('2030-01-07'), 'UTC', at('2030-01-07T23:57:00Z'))).toBeUndefined();
  });

  it('a draft from No Date dropped on a month day lands at nine', () => {
    expect(dropInstant(post('d', {status: 'draft', scheduledAt: null, scheduleMode: null}), day('2030-01-10'), 'UTC', NOW)).toBe('2030-01-10T09:00:00Z');
  });

  it('the drop uses the display zone', () => {
    // 15:00 UTC is 12:00 in São Paulo (UTC-3 in January): the clock kept is the one of that zone.
    expect(dropInstant(p, day('2030-01-12'), 'America/Sao_Paulo', NOW)).toBe('2030-01-12T15:00:00Z');
    expect(dropInstant(post('d', {status: 'draft', scheduledAt: null}), day('2030-01-12'), 'America/Sao_Paulo', NOW)).toBe('2030-01-12T12:00:00Z');
    expect(wallClockIn('2030-01-12T12:00:00Z', 'America/Sao_Paulo').clock).toBe('09:00:00');
  });

  it('a month drop in another display zone keeps the clock of that zone', () => {
    expect(dropInstant(post('k', {scheduledAt: '2030-01-09T13:30:00Z'}), day('2030-01-10'), 'Asia/Tokyo', NOW)).toBe('2030-01-10T13:30:00Z');
    expect(dropInstant(post('k', {scheduledAt: '2030-01-09T13:30:00Z'}), day('2030-07-10'), 'Asia/Tokyo', NOW)).toBe('2030-07-10T13:30:00Z');
  });

  it('a month drop across the end of daylight saving keeps the wall clock', () => {
    const early = at('2030-10-01T00:00:00Z');
    // 10:00 on Nov 2 is EDT (14:00 UTC); on Nov 4 the clock is EST, so the same wall time is 15:00 UTC.
    expect(dropInstant(post('k', {scheduledAt: '2030-11-02T14:00:00Z'}), day('2030-11-04'), 'America/New_York', early)).toBe('2030-11-04T15:00:00Z');
  });

  it('a month drop whose clock falls in the hour skipped by daylight saving is refused', () => {
    expect(dropInstant(post('k', {scheduledAt: '2030-03-09T07:30:00Z'}), day('2030-03-10'), 'America/New_York', at('2030-03-01T00:00:00Z'))).toBeUndefined();
  });

  it('the hour skipped by the start of daylight saving is not a real hour', () => {
    const start = wallClockToUtc('2030-03-10', '02:00:00', 'America/New_York');
    expect(wallClockIn(start, 'America/New_York').hour).toBe(3);
  });

  it('a post in the repeated hour of a daylight saving change dropped on its own cell sends nothing', () => {
    // 05:30 UTC and 06:30 UTC are both 01:30 on Nov 3 in New York (EDT then EST): both are the "01" cell.
    const repeated = post('k', {scheduledAt: '2030-11-03T06:30:00Z'});
    expect(dropInstant(repeated, hour('2030-11-03T05:00:00Z'), 'America/New_York', at('2030-10-01T00:00:00Z'))).toBeUndefined();
  });

  it('dropping on a free posting time takes its exact time', () => {
    expect(dropInstant(p, {kind: 'slot', at: '2030-01-10T15:25:00Z', channelId: 'c1', queueable: true}, 'UTC', NOW)).toBe('2030-01-10T15:25:00Z');
    expect(dropInstant(p, {kind: 'slot', at: '2030-01-09T15:00:00Z', channelId: 'c1', queueable: true}, 'UTC', NOW)).toBeUndefined();
  });

  it('No Date takes a dated post and refuses a draft already there', () => {
    expect(dropInstant(p, {kind: 'undated'}, 'UTC', NOW)).toBeNull();
    expect(dropInstant(post('d', {status: 'draft', scheduledAt: null}), {kind: 'undated'}, 'UTC', NOW)).toBeUndefined();
  });
});

describe('what can be dragged and what the queue asks', () => {
  it('published posts are not draggable', () => {
    expect(canDragCalendarPost(post('p', {status: 'published'}), NOW, true)).toBe(false);
    expect(canDragCalendarPost(post('p', {status: 'failed'}), NOW, true)).toBe(false);
    expect(canDragCalendarPost(post('p', {status: 'publishing'}), NOW, true)).toBe(false);
  });

  it('a recurring-style custom post, a queued post and a draft with a channel are draggable', () => {
    expect(canDragCalendarPost(post('p'), NOW, true)).toBe(true);
    expect(canDragCalendarPost(post('p', {scheduleMode: 'queue'}), NOW, true)).toBe(true);
    expect(canDragCalendarPost(post('d', {status: 'draft', scheduledAt: null}), NOW, true)).toBe(true);
  });

  it('a post due within a minute and a draft without a channel cannot be dragged', () => {
    expect(canDragCalendarPost(post('p', {scheduledAt: '2030-01-07T12:00:50Z'}), NOW, true)).toBe(false);
    expect(canDragCalendarPost(post('p', {scheduledAt: '2030-01-07T12:01:10Z'}), NOW, true)).toBe(true);
    expect(canDragCalendarPost(post('d', {status: 'draft', platform: null, socialAccount: null, socialAccountId: null, scheduledAt: null}), NOW, true)).toBe(false);
  });

  it('nobody who cannot create posts drags', () => {
    expect(canDragCalendarPost(post('p'), NOW, false)).toBe(false);
  });

  it('a queued post asks before leaving its queue time and not for a free slot of its own channel', () => {
    const queued = post('q', {scheduleMode: 'queue'});
    const own: CalendarDropTarget = {kind: 'slot', at: '2030-01-10T15:25:00Z', channelId: 'c1', queueable: true};
    expect(needsCustomTimeConfirmation(queued, own)).toBe(false);
    expect(needsCustomTimeConfirmation(queued, hour('2030-01-10T10:00:00Z'))).toBe(true);
    expect(needsCustomTimeConfirmation(queued, {...own, channelId: 'c2'})).toBe(true);
    expect(needsCustomTimeConfirmation(queued, {...own, queueable: false})).toBe(true);
    expect(needsCustomTimeConfirmation(post('c', {scheduleMode: 'custom'}), hour('2030-01-10T10:00:00Z'))).toBe(false);
    expect(needsCustomTimeConfirmation(post('d', {status: 'draft', scheduleMode: 'queue'}), hour('2030-01-10T10:00:00Z'))).toBe(false);
  });

  it('only a scheduled post enters a queue slot, and only of its own channel inside the window', () => {
    const own: CalendarDropTarget = {kind: 'slot', at: '2030-01-10T15:25:00Z', channelId: 'c1', queueable: true};
    expect(entersQueueSlot(post('p'), own)).toBe(true);
    expect(entersQueueSlot(post('d', {status: 'draft'}), own)).toBe(false);
    expect(entersQueueSlot(post('p'), {...own, queueable: false})).toBe(false);
  });

  it('two targets are the same cell when they share their key', () => {
    expect(calendarTargetKey(hour('x'))).toBe('hour-x');
    expect(calendarTargetKey(day('2030-01-10'))).toBe('day-2030-01-10');
    expect(calendarTargetKey({kind: 'undated'})).toBe('undated');
    expect(calendarTargetKey({kind: 'slot', at: 'a', channelId: 'c', queueable: false})).toBe('slot-c-a');
  });
});

describe('what a chip shows and the days of a period', () => {
  it('a post the network deleted reads deleted instead of published', () => {
    expect(postStatusKey(post('p', {status: 'published', publishStatus: 'deleted'}))).toBe('deleted');
    expect(postStatusKey(post('p', {status: 'published', publishStatus: 'published'}))).toBe('published');
    expect(postStatusKey(post('p', {scheduleMode: 'queue'}))).toBe('queue');
    expect(postStatusKey(post('p', {scheduleMode: 'custom'}))).toBe('custom');
    expect(postStatusKey(post('p', {status: 'draft'}))).toBe('draft');
  });

  it('posts and posting times in an hour are ordered by their time', () => {
    const items = calendarItems([post('b', {calendarAt: '2030-01-09T15:30:00Z'}), post('a', {calendarAt: '2030-01-09T15:10:00Z'})], [{at: '2030-01-09T15:20:00Z', channelId: 'c1', queueable: true}]);
    expect(items.map(item => item.key)).toEqual(['post-a', 'slot-c1-2030-01-09T15:20:00Z', 'post-b']);
  });

  it('the week starts on the day the user prefers', () => {
    expect(startOfWeekKey('2030-01-09', 'monday')).toBe('2030-01-07');
    expect(startOfWeekKey('2030-01-09', 'sunday')).toBe('2030-01-06');
    expect(startOfWeekKey('2030-01-06', 'monday')).toBe('2029-12-31');
  });

  it('a month grid holds whole weeks from the one with the 1st to the one with the last day', () => {
    const weeks = monthWeeks('2030-01-01', 'monday');
    expect(weeks[0]![0]).toBe('2029-12-31');
    expect(weeks.at(-1)!.at(-1)).toBe('2030-02-03');
    expect(weeks.every(week => week.length === 7)).toBe(true);
    expect(addMonthsKey('2030-01-15', -1)).toBe('2029-12-01');
    expect(addDaysKey('2030-01-31', 1)).toBe('2030-02-01');
  });

  it('in Portuguese the week columns show one-word weekday names', () => {
    expect(weekdayName('2030-01-07', 'pt-BR', 'long')).toBe('segunda-feira');
    expect(weekdayName('2030-01-07', 'pt-BR', 'short')).toMatch(/^seg/);
    expect(weekdayName('2030-01-07', 'en', 'long')).toBe('Monday');
  });

  it('the period title names the days, the month and the year', () => {
    expect(periodTitle('2030-01-07', 7, 'en').replace(/\s/g, ' ')).toBe('January 7 – 13, 2030');
    expect(periodTitle('2029-12-31', 7, 'en')).toContain('2030');
    expect(shortPeriodTitle('2030-01-07', 3, 'en')).toBe('January 2030');
    expect(shortPeriodTitle('2030-01-30', 3, 'en')).toBe('Jan – Feb 2030');
  });

  it('times and dates follow the language and the zone, and another year shows its year', () => {
    expect(formatTime('2030-01-10T15:00:00Z', 'UTC', 'en').replace(/\s/g, ' ')).toBe('3:00 PM');
    expect(formatTime('2030-01-10T15:00:00Z', 'UTC', 'pt-BR')).toBe('15:00');
    expect(formatTime('2030-01-10T15:00:00Z', 'America/Sao_Paulo', 'en').replace(/\s/g, ' ')).toBe('12:00 PM');
    expect(formatMonthDayTime('2030-01-10T15:00:00Z', 'UTC', 'en', NOW).replace(/\s/g, ' ')).toBe('Jan 10, 3:00 PM');
    expect(formatMonthDayTime('2031-01-10T15:00:00Z', 'UTC', 'en', NOW).replace(/\s/g, ' ')).toBe('Jan 10, 2031, 3:00 PM');
    expect(formatHourLabel(14, 'en').replace(/\s/g, ' ')).toBe('2 PM');
  });
});
