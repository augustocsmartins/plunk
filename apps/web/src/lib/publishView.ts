import {useCallback, useState, useSyncExternalStore} from 'react';

/**
 * The Publish view (list, calendar or board) the user last opened, kept in the browser, so the Publish links of the menu and of
 * each channel open it again (TryPost `usePublishView`). The views are routes of this app: `/publish/queue|drafts|sent`,
 * `/publish/calendar` and `/publish/board`; a channel's page is the same route with `?channel=<id>`.
 */
export const PUBLISH_VIEWS = ['list', 'calendar', 'board'] as const;
export type PublishView = (typeof PUBLISH_VIEWS)[number];

export const PUBLISH_VIEW_KEY = 'plunk.publish.view';

export type OpeningCalendarView = 'days' | 'week';

export const isPublishView = (value: unknown): value is PublishView => (PUBLISH_VIEWS as readonly unknown[]).includes(value);

export function readPublishView(): PublishView {
  try {
    const stored = window.localStorage.getItem(PUBLISH_VIEW_KEY);
    return isPublishView(stored) ? stored : 'list';
  } catch {
    return 'list';
  }
}

export function writePublishView(view: PublishView): void {
  try {
    window.localStorage.setItem(PUBLISH_VIEW_KEY, view);
  } catch {
    // Storage unavailable (private mode): the list stays the default.
  }
}

/** The calendar view a Publish link opens: days on a phone, the week elsewhere. */
export const openingCalendarView = (phone: boolean): OpeningCalendarView => (phone ? 'days' : 'week');

export function publishHref(view: PublishView, options: {phone?: boolean; channelId?: string | null} = {}): string {
  const channel = options.channelId ? `channel=${encodeURIComponent(options.channelId)}` : '';
  if (view === 'calendar') return `/publish/calendar?view=${openingCalendarView(options.phone ?? false)}${channel ? `&${channel}` : ''}`;
  return `/publish/${view === 'board' ? 'board' : 'queue'}${channel ? `?${channel}` : ''}`;
}

const isPhone = (): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;

const listeners = new Set<() => void>();
function subscribeToPublishView(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function usePublishView() {
  // The remembered view lives in the browser: the server renders the list, the client reads storage once hydrated.
  const stored = useSyncExternalStore(subscribeToPublishView, readPublishView, () => 'list' as PublishView);
  const [chosen, setChosen] = useState<PublishView | null>(null);
  const publishView = chosen ?? stored;
  const rememberPublishView = useCallback((view: PublishView) => {
    writePublishView(view);
    setChosen(view);
    listeners.forEach(listener => listener());
  }, []);
  return {
    publishView,
    rememberPublishView,
    publishUrl: publishHref(publishView, {phone: isPhone()}),
    channelPublishUrl: (channelId: string) => publishHref(publishView, {phone: isPhone(), channelId}),
  };
}
