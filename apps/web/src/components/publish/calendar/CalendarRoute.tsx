import type {CalendarPageDto, CursorPage, PostCardDto} from '@plunk/types';
import {useRouter} from 'next/router';
import {useCallback, useMemo, useSyncExternalStore} from 'react';
import {useSWRConfig} from 'swr';

import {useActiveWorkspace} from '../../../lib/contexts/ActiveWorkspaceProvider';
import {useUser} from '../../../lib/hooks/useUser';
import {findPost} from '../../../lib/calendar/cards';
import {type CalendarQuery, calendarPageSearch, readCalendarQuery} from '../../../lib/calendar/query';
import {timeZones, weekStartDay} from '../../../lib/channelSchedule';
import {useTranslation} from '../../../lib/i18n';
import {network} from '../../../lib/network';
import {readPublishQuery} from '../../../lib/publishFilters';
import {PostDetailsDialog} from '../board/PostDetailsDialog';
import {openPostComposer} from '../composer/composerStore';
import {CalendarPage} from './CalendarPage';

const SLOTS_KEY = 'plunk.calendar.showSlots';
const slotListeners = new Set<() => void>();
const readSlots = (): boolean => {
  try {
    return window.localStorage.getItem(SLOTS_KEY) === '1';
  } catch {
    return false;
  }
};
const writeSlots = (value: boolean): void => {
  try {
    window.localStorage.setItem(SLOTS_KEY, value ? '1' : '0');
  } catch {
    // Storage unavailable: the choice lasts until the page is left.
  }
  slotListeners.forEach(listener => listener());
};
/** "Show posting times" is kept in the browser (TryPost `useShowPostingSlots`); the calendar asks the API for them only while it is on. */
export function useShowPostingSlots(): [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(
    listener => {
      slotListeners.add(listener);
      return () => slotListeners.delete(listener);
    },
    readSlots,
    () => false,
  );
  return [value, writeSlots];
}

/** The zone the calendar displays: the one in the address, else the browser's. */
export const browserZone = (): string => timeZones().browser ?? 'UTC';
export const calendarWeekStart = (locale: string): 'monday' | 'sunday' => (weekStartDay(locale) === 0 ? 'sunday' : 'monday');

/** The calendar of the Publish page: reads its state from the address, shows the data the page loaded and writes the changes back to the address. */
export function CalendarRoute({data, swrKey, scopePath, search}: {data: CalendarPageDto; swrKey: string; scopePath: string; search: string}) {
  const router = useRouter();
  const {mutate} = useSWRConfig();
  const {locale} = useTranslation();
  const {activeWorkspace} = useActiveWorkspace();
  const {data: user} = useUser();
  const [showSlots, setShowSlots] = useShowPostingSlots();
  const state = readCalendarQuery(router.query as Record<string, string | string[] | undefined>, false);
  const filters = readPublishQuery(router.query as Record<string, string | string[] | undefined>);
  const timezone = state.tz ?? browserZone();
  const workspaceId = activeWorkspace?.id ?? '';

  const onState = useCallback(
    (patch: Partial<CalendarQuery>, options: {replace?: boolean} = {}) => {
      const next = {...state, ...patch};
      const query = calendarPageSearch(filters, next);
      void router[options.replace ? 'replace' : 'push'](`${router.pathname}${query ? `?${query}` : ''}`, undefined, {shallow: true});
    },
    [router, state, filters],
  );

  const send = useCallback((postId: string, body: unknown) => network.fetch('PUT', `/workspaces/${workspaceId}/posts/${postId}/schedule`, body as never), [workspaceId]);
  const reload = useCallback(async () => (await mutate<{success: true; data: CalendarPageDto}>(swrKey))?.data, [mutate, swrKey]);
  const guess = useCallback(
    (key: string, update: (page: CalendarPageDto) => CalendarPageDto) => void mutate<{success: true; data: CalendarPageDto}>(key, current => (current ? {...current, data: update(current.data)} : current), {revalidate: false}),
    [mutate],
  );
  const loadMoreUndated = useCallback(
    async (cursor: string): Promise<CursorPage<PostCardDto>> => {
      const response = await network.fetch<{success: true; data: CalendarPageDto}>('GET', `${scopePath}?${search}&undated_cursor=${encodeURIComponent(cursor)}`);
      return response.data.undatedDrafts ?? {data: [], nextCursor: null};
    },
    [scopePath, search],
  );
  const zones = useMemo(() => timeZones().all, []);

  return (
    <CalendarPage
      data={data}
      state={state}
      onState={onState}
      showSlots={showSlots}
      onShowSlots={value => {
        setShowSlots(value);
        if (value) void mutate(swrKey);
      }}
      timezone={timezone}
      timezones={zones}
      onTimezone={zone => onState({tz: zone}, {replace: true})}
      canCreatePost
      userId={user?.id}
      pageKey={swrKey}
      guess={guess}
      reload={reload}
      send={send}
      loadMoreUndated={loadMoreUndated}
      onCompose={options => openPostComposer({date: options.date ?? null, socialAccountIds: options.socialAccountIds, queueSlot: options.queueSlot ?? null})}
      manageSlotsHref={data.channel ? `/settings?tab=social&channel=${encodeURIComponent(data.channel.id)}` : null}
      // The details of a post are the Publish page's dialog, with its actions; it follows the post as the calendar reloads (a publish-now shows the new status).
      renderDetails={(post, close) => (post ? <PostDetailsDialog post={findPost(data.posts, post.id) ?? post} testKey={post.id} timezone={timezone} open onOpenChange={open => !open && close()} /> : null)}
    />
  );
}


