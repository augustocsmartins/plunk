import {isUuid} from '@plunk/shared';
import type {PublishFiltersDto, WeekStartValue} from '@plunk/types';

import {resolveZone} from './PublishRange.js';

type Query = Record<string, unknown>;

/** The values of a list parameter however the client wrote it: `name=a&name=b`, `name[]=a` or `name[0]=a` (`$request->collect()`). */
export function listParam(query: Query, name: string): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (key !== name && !new RegExp(`^${name}\\[\\d*\\]$`).test(key)) continue;
    for (const item of Array.isArray(value) ? value : [value]) if (typeof item === 'string') out.push(item);
  }
  return out;
}

/** The value when it is a uuid, else null: an id read from a link is ignored when malformed (`RequestIds::uuid`). */
export const uuidParam = (value: unknown): string | null => (typeof value === 'string' && isUuid(value) ? value : null);

/** The uuids among the values, in order, without repeats (`RequestIds::uuidList`). */
export const uuidList = (values: unknown[]): string[] => [...new Set(values.filter((value): value is string => typeof value === 'string' && isUuid(value)))];

/** A flag the way Laravel reads it: `1`, `true`, `on` and `yes` are on. */
export const flagParam = (value: unknown): boolean => typeof value === 'string' && ['1', 'true', 'on', 'yes'].includes(value.toLowerCase());

/** One string out of a scalar parameter; a list sent where a single value belongs is ignored. */
export const scalarParam = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * The filters every view of the Publish page (list, calendar, board) reads from the query string (TryPost `PublishFilters`):
 * labels, untagged, the requested channels on the all-channels page and the display time zone. TryPost falls back to the
 * user's zone and week start; Plunk has neither on the user, so the client sends `tz` and `week_starts_on` and the fallback is UTC and Monday.
 */
export interface PublishFilters {
  labelIds: string[];
  untagged: boolean;
  requestedChannelIds: string[];
  /** The channels posts are read from: the page's channel, else the ones asked for, else every channel (null). */
  scopedChannelIds: string[] | null;
  displayTimezone: string;
  weekStartsOn: WeekStartValue;
}

export function publishFilters(query: Query, channelId: string | null): PublishFilters {
  const requestedChannelIds = channelId ? [] : uuidList(listParam(query, 'channels'));
  return {
    labelIds: uuidList(listParam(query, 'labels')),
    untagged: flagParam(query.untagged),
    requestedChannelIds,
    scopedChannelIds: channelId ? [channelId] : requestedChannelIds.length > 0 ? requestedChannelIds : null,
    displayTimezone: resolveZone(scalarParam(query.tz), 'UTC'),
    weekStartsOn: scalarParam(query.week_starts_on) === 'sunday' ? 'sunday' : 'monday',
  };
}

export const filtersProp = (filters: PublishFilters): PublishFiltersDto => ({labels: filters.labelIds, untagged: filters.untagged, channels: filters.requestedChannelIds});
