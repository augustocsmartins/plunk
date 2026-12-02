import type {CalendarStatusFilter, CalendarView} from '@plunk/types';

import {type PublishQuery, publishSearch} from '../publishFilters';
import type {WeekStart} from './dates';

/** The state of the calendar kept in the address (TryPost keeps it in the Inertia query): view, period, status, No Date panel, channels, display zone. */
export interface CalendarQuery {
  view: CalendarView;
  day: string | null;
  week: string | null;
  month: string | null;
  status: CalendarStatusFilter;
  undated: boolean;
  channels: string[];
  tz: string | null;
}

type Query = Record<string, string | string[] | undefined>;
export const CALENDAR_VIEWS: readonly CalendarView[] = ['days', 'week', 'month'];
export const CALENDAR_STATUSES: readonly CalendarStatusFilter[] = ['all', 'drafts', 'scheduled', 'sent'];
const KEY = /^\d{4}-\d{2}-\d{2}$/;

const one = (value: string | string[] | undefined): string | null => (typeof value === 'string' ? value : null);

export function readCalendarQuery(query: Query, phone = false): CalendarQuery {
  const view = one(query.view);
  const status = one(query.status);
  const key = (name: string): string | null => {
    const value = one(query[name]);
    return value && KEY.test(value) ? value : null;
  };
  const channels: string[] = [];
  for (const [name, value] of Object.entries(query)) {
    if (name !== 'channels' && !/^channels\[\d*\]$/.test(name)) continue;
    for (const item of Array.isArray(value) ? value : [value]) if (item) channels.push(item);
  }
  return {
    view: CALENDAR_VIEWS.includes(view as CalendarView) ? (view as CalendarView) : phone ? 'days' : 'week',
    day: key('day'),
    week: key('week'),
    month: key('month'),
    status: CALENDAR_STATUSES.includes(status as CalendarStatusFilter) ? (status as CalendarStatusFilter) : 'all',
    undated: one(query.undated) === '1',
    channels,
    tz: one(query.tz),
  };
}

/** The parameters of the calendar's own state, as the API and the address read them (`all` status, an empty panel and no channels write nothing). */
export function calendarParams(state: CalendarQuery, slots: boolean): Record<string, string | undefined> {
  return {
    view: state.view,
    day: state.view === 'days' ? (state.day ?? undefined) : undefined,
    week: state.view === 'week' ? (state.week ?? undefined) : undefined,
    month: state.view === 'month' ? (state.month ?? undefined) : undefined,
    status: state.status !== 'all' ? state.status : undefined,
    undated: state.undated ? '1' : undefined,
    slots: slots ? '1' : undefined,
  };
}

/** The query string of `GET publish/calendar`: the shared filters, the channels asked for, the zone and week start, and the calendar's own state. */
export function calendarApiSearch(filters: PublishQuery, state: CalendarQuery, options: {slots: boolean; timezone: string; weekStartsOn: WeekStart}): string {
  const params = new URLSearchParams(publishSearch(filters, {...calendarParams(state, options.slots), tz: options.timezone, week_starts_on: options.weekStartsOn}));
  if (!filters.channel) for (const id of state.channels) params.append('channels[]', id);
  return params.toString();
}

/** The address of the calendar page for a state: what `calendarApiSearch` sends minus the zone it already defaults to and the slots switch, which lives in the browser. */
export function calendarPageSearch(filters: PublishQuery, state: CalendarQuery): string {
  const params = new URLSearchParams(publishSearch(filters, {...calendarParams(state, false), tz: state.tz ?? undefined}, {withChannel: true}));
  for (const id of state.channels) params.append('channels[]', id);
  return params.toString();
}
