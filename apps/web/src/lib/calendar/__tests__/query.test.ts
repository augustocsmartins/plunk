import {describe, expect, it} from 'vitest';

import {calendarApiSearch, calendarPageSearch, readCalendarQuery} from '../query';

const filters = {labels: ['l1'], untagged: false, channel: null};

describe('the calendar address', () => {
  it('reads the view, the period, the status, the panel, the channels and the zone, and ignores what it does not know', () => {
    const state = readCalendarQuery({view: 'month', month: '2030-02-01', status: 'sent', undated: '1', 'channels[]': ['a', 'b'], tz: 'America/Sao_Paulo'});
    expect(state).toEqual({view: 'month', day: null, week: null, month: '2030-02-01', status: 'sent', undated: true, channels: ['a', 'b'], tz: 'America/Sao_Paulo'});
    expect(readCalendarQuery({view: 'year', status: 'x', week: 'soon'})).toMatchObject({view: 'week', status: 'all', week: null});
    expect(readCalendarQuery({}, true).view).toBe('days');
  });

  it('hiding posting times keeps the page address in the form the server answers with', () => {
    const state = readCalendarQuery({view: 'week', week: '2030-01-07'});
    expect(calendarPageSearch(filters, state)).toBe('labels%5B%5D=l1&view=week&week=2030-01-07');
    const on = new URLSearchParams(calendarApiSearch(filters, state, {slots: true, timezone: 'UTC', weekStartsOn: 'monday'}));
    const off = new URLSearchParams(calendarApiSearch(filters, state, {slots: false, timezone: 'UTC', weekStartsOn: 'monday'}));
    expect(on.get('slots')).toBe('1');
    expect(off.has('slots')).toBe(false);
    expect(off.get('tz')).toBe('UTC');
    expect(off.get('week_starts_on')).toBe('monday');
  });

  it('keeps only the date of the view it shows and writes the default status as nothing', () => {
    const state = readCalendarQuery({view: 'days', day: '2030-01-08', week: '2030-01-07', status: 'all'});
    const params = new URLSearchParams(calendarPageSearch({labels: [], untagged: false, channel: null}, state));
    expect(params.get('day')).toBe('2030-01-08');
    expect(params.has('week')).toBe(false);
    expect(params.has('status')).toBe(false);
  });

  it('a channel page asks for its own channel and never for a channel filter', () => {
    const state = readCalendarQuery({channels: ['x']});
    const api = new URLSearchParams(calendarApiSearch({labels: [], untagged: false, channel: 'c1'}, state, {slots: false, timezone: 'UTC', weekStartsOn: 'sunday'}));
    expect(api.getAll('channels[]')).toEqual([]);
    expect(new URLSearchParams(calendarPageSearch({labels: [], untagged: false, channel: 'c1'}, state)).get('channel')).toBe('c1');
  });

  it('asks the server for the channels ticked on the all-channels page', () => {
    const api = new URLSearchParams(calendarApiSearch({labels: [], untagged: true, channel: null}, readCalendarQuery({'channels[]': ['a']}), {slots: false, timezone: 'UTC', weekStartsOn: 'monday'}));
    expect(api.getAll('channels[]')).toEqual(['a']);
    expect(api.get('untagged')).toBe('1');
  });
});
