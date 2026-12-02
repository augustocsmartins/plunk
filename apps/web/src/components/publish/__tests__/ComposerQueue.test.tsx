import {act, renderHook} from '@testing-library/react';
import {beforeEach, describe, expect, it} from 'vitest';

import {account} from '../../../lib/composer/__fixtures__';
import {readDefaultPostAction, composerTimezone, nextFullHour, startingMode, useComposerSchedule, utcToWallClock, wallClockToUtc} from '../../../lib/composer/schedule';

const withSlots = account('ig1', 'INSTAGRAM');
const noSlots = account('ig2', 'INSTAGRAM', {has_posting_schedule: false});
const SP = 'America/Sao_Paulo';

function schedule(accounts = [withSlots], options: {userId?: string; initialPost?: Parameters<typeof useComposerSchedule>[0]['initialPost']; scheduledAt?: string; tz?: string} = {}) {
  let scheduledAt = options.scheduledAt ?? '';
  return renderHook(
    (props: {accounts: typeof accounts}) =>
      useComposerSchedule({accounts: props.accounts, userId: options.userId ?? 'u1', initialPost: options.initialPost, scheduledAt, setScheduledAt: value => void (scheduledAt = value), userTimezone: options.tz ?? 'UTC'}),
    {initialProps: {accounts}},
  );
}

beforeEach(() => window.localStorage.clear());

// Ported from TryPost: tests/Browser/ComposerQueueTest.php and ComposerTimezoneTest.php (the schedule rules; the picker is in PostComposerDialog.test.tsx).
describe('composer schedule: queue', () => {
  it('a channel with slots defaults to the queue and takes its first slot', () => {
    const {result} = schedule();
    expect(result.current.mode).toBe('next');
    expect(result.current.queueAvailable).toBe(true);
  });

  it('the default posting action preference picks the composer initial mode', () => {
    window.localStorage.setItem('plunk:u1', JSON.stringify({version: 1, user: {'composer.defaultPostAction': 'top'}, workspaces: {}}));
    expect(schedule().result.current.mode).toBe('top');
    window.localStorage.setItem('plunk:u1', JSON.stringify({version: 1, user: {'composer.defaultPostAction': 'now'}, workspaces: {}}));
    expect(schedule().result.current.mode).toBe('now');
  });

  it('a custom default opens on the next full hour of the channel zone', () => {
    window.localStorage.setItem('plunk:u1', JSON.stringify({version: 1, user: {'composer.defaultPostAction': 'custom'}, workspaces: {}}));
    const {result} = schedule();
    expect(result.current.defaultAction).toBe('custom');
    expect(readDefaultPostAction('u1')).toBe('custom');
  });

  it('a queue default falls back when the channel has no posting times', () => {
    const {result} = schedule([noSlots]);
    expect(result.current.mode).toBe('now');
    expect(result.current.queueBlocked).toBe(true);
    expect(result.current.selectMode('next')).toBe(false);
    expect(result.current.selectMode('top')).toBe(false);
    expect(startingMode('next', [noSlots], false, 'next')).toBe('custom');
  });

  it('a channel without posting times keeps immediate publishing and an explicit date and time selectable', () => {
    const {result} = schedule([noSlots]);
    expect(result.current.selectMode('now')).toBe(true);
    act(() => void result.current.selectMode('custom'));
    expect(result.current.mode).toBe('custom');
  });

  it('adding a channel without posting times moves a queue mode to a custom time', () => {
    const {result, rerender} = schedule([withSlots]);
    expect(result.current.mode).toBe('next');
    rerender({accounts: [withSlots, noSlots]});
    expect(result.current.mode).toBe('custom');
  });

  it('the star saves the default posting action without selecting the option', () => {
    const {result} = schedule();
    act(() => result.current.setDefaultPostAction('top'));
    expect(result.current.defaultAction).toBe('top');
    expect(result.current.mode).toBe('next');
    expect(readDefaultPostAction('u1')).toBe('top');
  });

  it('rapid star clicks keep only the last default posting action', () => {
    const {result} = schedule();
    act(() => {
      result.current.setDefaultPostAction('now');
      result.current.setDefaultPostAction('custom');
      result.current.setDefaultPostAction('top');
    });
    expect(readDefaultPostAction('u1')).toBe('top');
  });

  it('a chosen mode is not replaced when the channels change', () => {
    const {result, rerender} = schedule([withSlots]);
    act(() => void result.current.selectMode('now'));
    rerender({accounts: [withSlots, account('ig3', 'INSTAGRAM')]});
    expect(result.current.mode).toBe('now');
  });

  it('editing a queued post opens on the queue, and one with a custom time on custom', () => {
    expect(schedule([withSlots], {initialPost: {schedule_mode: 'queue', status: 'scheduled'}}).result.current.mode).toBe('next');
    expect(schedule([withSlots], {initialPost: {schedule_mode: 'custom', status: 'scheduled'}, scheduledAt: '2031-01-01T09:00'}).result.current.mode).toBe('custom');
  });
});

describe('composer schedule: timezone', () => {
  it('one channel shows and takes times in its own zone, several zones fall back to the user zone', () => {
    expect(composerTimezone([withSlots], 'UTC')).toBe(SP);
    expect(composerTimezone([withSlots, account('x', 'INSTAGRAM', {timezone: 'Asia/Tokyo'})], 'Europe/Lisbon')).toBe('Europe/Lisbon');
    expect(composerTimezone([withSlots, account('y', 'INSTAGRAM')], 'UTC')).toBe(SP);
    expect(composerTimezone([], 'Europe/Lisbon')).toBe('Europe/Lisbon');
  });

  it('a wall clock and its instant convert in both directions through the zone', () => {
    expect(wallClockToUtc('2031-01-01T09:00', SP)).toBe('2031-01-01T12:00:00.000Z');
    expect(utcToWallClock('2031-01-01T12:00:00.000Z', SP)).toBe('2031-01-01T09:00');
    expect(utcToWallClock('2031-07-01T12:00:00.000Z', 'Europe/Lisbon')).toBe('2031-07-01T13:00');
  });

  it('a calendar hour opens the composer at the same moment, shown in the channel zone', () => {
    // 09:00 in São Paulo is 12:00 UTC: the date the calendar hands over is an instant, the composer shows it in the channel zone.
    expect(utcToWallClock('2031-03-10T12:00:00.000Z', SP)).toBe('2031-03-10T09:00');
  });

  it('changing the channels keeps the picked instant and shows it in the new zone', () => {
    let scheduledAt = '2031-01-01T09:00';
    const tokyo = account('tk', 'INSTAGRAM', {timezone: 'Asia/Tokyo'});
    const view = renderHook((props: {accounts: typeof withSlots[]}) => useComposerSchedule({accounts: props.accounts, userId: 'u1', scheduledAt, setScheduledAt: value => void (scheduledAt = value), userTimezone: 'UTC'}), {initialProps: {accounts: [withSlots]}});
    expect(view.result.current.scheduledInstant).toBe('2031-01-01T12:00:00.000Z');
    view.rerender({accounts: [tokyo]});
    expect(scheduledAt).toBe('2031-01-01T21:00');
  });

  it('editing a scheduled post shows its time in the channel zone', () => {
    expect(utcToWallClock('2031-01-01T15:30:00.000Z', SP)).toBe('2031-01-01T12:30');
  });

  it('the next full hour is read in the channel zone, not in the browser zone', () => {
    const now = new Date('2031-01-01T12:20:00.000Z');
    expect(nextFullHour(SP, now)).toBe('2031-01-01T10:00');
    expect(nextFullHour('Asia/Tokyo', now)).toBe('2031-01-01T22:00');
  });
});
