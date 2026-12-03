import type {BoardGroup} from '@plunk/types';

import {type PublishQuery, readPublishQuery} from '../publishFilters';
import {openingCalendarView, type PublishView} from '../publishView';
import {type Query, queryString} from './returnTo';

/** What the list and the board keep in the address: the shared filters, the channels asked for on the all-channels page, the zone, the grouping and a post to open. */
export interface ListQuery extends PublishQuery {
  channels: string[];
  tz: string | null;
  group: BoardGroup | null;
  post: string | null;
}

const first = (value: string | string[] | undefined): string | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null));

export function readListQuery(query: Query): ListQuery {
  const base = readPublishQuery(query);
  const channels: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (key !== 'channels' && !/^channels\[\d*\]$/.test(key)) continue;
    for (const item of Array.isArray(value) ? value : [value]) if (item) channels.push(item);
  }
  const group = first(query.group);
  const post = first(query.post);
  return {...base, channels: base.channel ? [] : channels, tz: first(query.tz), group: group === 'tag' || group === 'channel' ? group : null, post};
}

/** The filters as the address and the API read them: `labels[]`, `untagged=1`, `channels[]`, `channel`, `tz`. The grouping is written only when it is not Status. */
export function filterParams(query: ListQuery, options: {withZone?: boolean; withGroup?: boolean} = {}): URLSearchParams {
  const params = new URLSearchParams();
  for (const label of query.labels) params.append('labels[]', label);
  if (query.untagged) params.set('untagged', '1');
  if (query.channel) params.set('channel', query.channel);
  else for (const id of query.channels) params.append('channels[]', id);
  if (options.withZone !== false && query.tz) params.set('tz', query.tz);
  if (options.withGroup && query.group && query.group !== 'status') params.set('group', query.group);
  return params;
}

/** The address of a Publish view carrying the filters the user had (switching from the list to the calendar or the board keeps them all). */
export function viewHref(view: PublishView, query: ListQuery, options: {phone?: boolean} = {}): string {
  const params = filterParams(query);
  if (view === 'calendar') {
    params.set('view', openingCalendarView(options.phone ?? false));
    return `/publish/calendar?${params.toString()}`;
  }
  const search = filterParams(query, {withGroup: view === 'board'}).toString();
  return `${view === 'board' ? '/publish/board' : '/publish/queue'}${search ? `?${search}` : ''}`;
}

/** The address of a list tab with the filters kept and what only opened something dropped. */
export function tabHref(tab: 'queue' | 'drafts' | 'sent' | 'approvals', query: Query): string {
  const search = queryString(query, ['edit', 'post', 'compose', 'return', 'tab', 'cursor']);
  return `/publish/${tab}${search ? `?${search}` : ''}`;
}

/** The query string of `GET publish/list`: the filters, the tab, the display zone and the post a link asks to open. */
export function listSearch(query: ListQuery, tab: 'queue' | 'drafts' | 'sent' | 'approvals', zone: string): string {
  const params = filterParams(query, {withZone: false});
  params.set('tab', tab);
  params.set('tz', zone);
  if (query.post) params.set('post', query.post);
  return params.toString();
}

/** The query string of `GET publish/board`: the filters, the grouping and the display zone. */
export function boardSearch(query: ListQuery, zone: string): string {
  const params = filterParams(query, {withZone: false, withGroup: true});
  params.set('tz', zone);
  return params.toString();
}
