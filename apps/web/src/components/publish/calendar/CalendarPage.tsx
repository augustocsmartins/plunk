import type {CalendarPageDto, CalendarView, PostCardDto} from '@plunk/types';
import {Button} from '@plunk/ui';
import {PanelRightClose, PanelRightOpen, Plus} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {toast} from 'sonner';

import {createAnnouncer} from '../../../lib/calendar/announcer';
import {addDaysKey, addMonthsKey, DAYS_SPAN, monthTitle, monthWeeks, periodKeys, periodTitle, shortPeriodTitle, startOfMonthKey, startOfWeekKey, type WeekStart} from '../../../lib/calendar/dates';
import {CalendarDragEngine} from '../../../lib/calendar/dragEngine';
import {entersQueueSlot, wallClockIn} from '../../../lib/calendar/drop';
import {CalendarMoves} from '../../../lib/calendar/moves';
import type {CalendarQuery} from '../../../lib/calendar/query';
import {useTranslation} from '../../../lib/i18n';
import {useIsDesktop} from '../../../lib/hooks/useMediaQuery';
import {CalendarContextProviders} from './CalendarProviders';
import {CalendarCustomTimeDialogHost} from './CalendarProviders';
import {CalendarMonthGrid, CalendarTimeGrid} from './CalendarGrids';
import {CalendarPostDetails} from './CalendarPostDetails';
import {CalendarChannelFilter, CalendarFilterMenu, CalendarPeriodPicker, CalendarStatusMenu} from './CalendarToolbar';
import {CalendarUndatedPanel} from './CalendarUndatedPanel';
import {DRAG_HINT_ID} from '../../../lib/calendar/dragEngine';

export interface CalendarPageProps {
  data: CalendarPageDto;
  state: CalendarQuery;
  onState: (patch: Partial<CalendarQuery>, options?: {replace?: boolean}) => void;
  showSlots: boolean;
  onShowSlots: (value: boolean) => void;
  timezone: string;
  timezones: string[];
  onTimezone: (zone: string) => void;
  canCreatePost: boolean;
  userId?: string;
  /** The key of the data shown (a change of filter or period is another key). */
  pageKey: string;
  /** Puts a guess into the cache of a page key without asking the server. */
  guess: (key: string, update: (page: CalendarPageDto) => CalendarPageDto) => void;
  /** Reloads the page on screen and gives what the server shows. */
  reload: () => Promise<CalendarPageDto | undefined>;
  send: (postId: string, body: {action: 'reschedule'; scheduled_at: string | null; queue_slot: boolean}) => Promise<unknown>;
  /** The next page of the No Date drafts (cursor from the last one). */
  loadMoreUndated: (cursor: string) => Promise<{data: PostCardDto[]; nextCursor: string | null}>;
  onCompose: (options: {date?: string; socialAccountIds: string[]; queueSlot?: string}) => void;
  manageSlotsHref?: string | null;
  isDesktop?: boolean;
  now?: () => Date;
  /** Replaces the dialog a click on a post opens (the Publish page's details dialog, D8). */
  renderDetails?: (post: PostCardDto | null, close: () => void) => React.ReactNode;
}

const localInput = (at: string, zone: string): string => {
  const clock = wallClockIn(at, zone);
  return `${clock.date}T${clock.clock.slice(0, 5)}`;
};

/**
 * The calendar (TryPost `pages/posts/Calendar.vue`): the days, week and month views, the filters (channels, status, labels from the page),
 * the No Date panel, free posting times, and drag to reschedule with a hint and a live region. E-mail campaigns are read-only cards.
 */
export function CalendarPage(props: CalendarPageProps) {
  const {data, state, onState, timezone, canCreatePost} = props;
  const {t, locale} = useTranslation();
  const desktop = useIsDesktop();
  const isDesktop = props.isDesktop ?? desktop;
  const [clock, setClock] = useState(() => (props.now ?? (() => new Date()))());
  useEffect(() => {
    const timer = setInterval(() => setClock((props.now ?? (() => new Date()))()), 60_000);
    return () => clearInterval(timer);
  }, [props.now]);

  const latest = useRef(props);
  latest.current = props;
  const nowRef = useRef(clock);
  nowRef.current = props.now ? props.now() : clock;
  const customTime = useRef<{confirm: (from: string, to: string, timezone: string) => Promise<boolean>}>({confirm: () => Promise.resolve(false)});

  const announcer = useMemo(() => createAnnouncer({timezone: () => latest.current.timezone, locale, t}), [locale, t]);
  const announcerRef = useRef(announcer);
  announcerRef.current = announcer;

  const moves = useMemo(
    () =>
      new CalendarMoves({
        t,
        timezone: () => latest.current.timezone,
        canCreatePost: () => latest.current.canCreatePost,
        now: () => (latest.current.now ? latest.current.now() : nowRef.current),
        pageKey: () => latest.current.pageKey,
        guess: (key, update) => latest.current.guess(key, update),
        reload: () => latest.current.reload(),
        send: (postId, body) => latest.current.send(postId, body),
        confirmCustomTime: (from, to) => customTime.current.confirm(from, to, latest.current.timezone),
        describeInstant: (at, target, previous) => announcerRef.current.describeInstant(at, target, previous),
        toastSuccess: message => void toast.success(message),
        toastError: message => void toast.error(message),
        onConfirmed: (post, target, at) => announcerRef.current.hooks.onConfirmed(post, target, at),
        onRejected: post => announcerRef.current.hooks.onRejected(post),
        onCancel: post => announcerRef.current.hooks.onCancel(post),
      }),
    [t],
  );
  const engine = useMemo(
    () =>
      new CalendarDragEngine({
        isDraggable: post => moves.isDraggable(post as PostCardDto),
        instantFor: (post, target) => moves.instantFor(post as PostCardDto, target),
        entersQueueSlot,
        onDragStart: post => announcerRef.current.hooks.onDragStart(post as never),
        onOver: (post, target, accepts) => announcerRef.current.hooks.onOver(post as never, target, accepts),
        onCancel: post => announcerRef.current.hooks.onCancel(post as never),
        onDrop: (post, target, at) => void moves.move(post as never, target, at),
      }),
    [moves],
  );
  useEffect(() => () => engine.destroy(), [engine]);
  const movingIds = useSyncExternalStore(moves.subscribe, moves.getMoving, moves.getMoving);
  const announcement = useSyncExternalStore(announcer.subscribe, announcer.getMessage, announcer.getMessage);

  const view: CalendarView = data.view;
  const weekStartsOn: WeekStart = data.weekStartsOn;
  const weekStart = data.currentWeekStart;
  const periodStart = view === 'days' ? data.currentDay : weekStart;
  const periodLength = view === 'days' ? DAYS_SPAN : 7;
  const days = useMemo(() => periodKeys(periodStart, periodLength), [periodStart, periodLength]);
  const weeks = useMemo(() => monthWeeks(data.currentMonth, weekStartsOn), [data.currentMonth, weekStartsOn]);
  const headerTitle = view === 'month' ? monthTitle(data.currentMonth, locale) : periodTitle(periodStart, periodLength, locale);
  const title = isDesktop ? headerTitle : view === 'month' ? monthTitle(data.currentMonth, locale) : shortPeriodTitle(periodStart, periodLength, locale);

  const channelsById = useMemo(() => Object.fromEntries((data.channel ? [data.channel] : data.filterAccounts).map(channel => [channel.id, channel])), [data.channel, data.filterAccounts]);
  const [openPost, setOpenPost] = useState<PostCardDto | null>(null);
  const todayKey = wallClockIn(nowRef.current, timezone).date;
  const periodDayKeys = view === 'month' ? weeks.flat().filter(key => key.startsWith(data.currentMonth.slice(0, 7))) : days;
  const [selectedDay, setSelectedDay] = useState(periodDayKeys.includes(todayKey) ? todayKey : (periodDayKeys[0] ?? todayKey));
  useEffect(() => {
    if (!periodDayKeys.includes(selectedDay)) setSelectedDay(periodDayKeys.includes(todayKey) ? todayKey : (periodDayKeys[0] ?? todayKey));
  }, [periodDayKeys.join(','), todayKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const navigate = (direction: number) => {
    if (view === 'month') onState({month: addMonthsKey(data.currentMonth, direction)});
    else if (view === 'days') onState({day: addDaysKey(data.currentDay, direction * DAYS_SPAN)});
    else onState({week: addDaysKey(weekStart, direction * 7)});
  };
  const switchView = (next: CalendarView) => onState({view: next, day: null, week: null, month: null});
  const goToToday = () => {
    setSelectedDay(todayKey);
    onState({day: null, week: null, month: null});
  };
  const goToDay = (key: string) => {
    if (periodDayKeys.includes(key)) {
      setSelectedDay(key);
      return;
    }
    setSelectedDay(key);
    if (view === 'month') onState({month: startOfMonthKey(key)});
    else if (view === 'days') onState({day: key});
    else onState({week: startOfWeekKey(key, weekStartsOn)});
  };

  // Undated drafts: the first page comes with the calendar, the next ones are read as asked and dropped when the page is reloaded.
  const [extra, setExtra] = useState<{key: string; items: PostCardDto[]; cursor: string | null} | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const first = data.undatedDrafts;
  const sameExtra = extra && extra.key === props.pageKey && first && extra.items.every(item => !first.data.some(draft => draft.id === item.id)) ? extra : null;
  const undatedList = first ? [...first.data, ...(sameExtra?.items.filter(item => item.scheduledAt === null && !Object.values(data.posts).flat().some(card => card.type === 'post' && card.id === item.id)) ?? [])] : null;
  const undatedCursor = sameExtra ? sameExtra.cursor : (first?.nextCursor ?? null);
  const loadMore = async () => {
    if (!undatedCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await props.loadMoreUndated(undatedCursor);
      setExtra({key: props.pageKey, items: [...(sameExtra?.items ?? []), ...page.data], cursor: page.nextCursor});
    } finally {
      setLoadingMore(false);
    }
  };

  const composerAccounts = data.channel ? [data.channel.id] : [];
  const env = useMemo(
    () => ({
      timezone,
      locale,
      now: nowRef.current,
      canCreatePost,
      isDesktop,
      channels: channelsById,
      onOpenPost: setOpenPost,
      onCompose: (at: string) => props.onCompose({date: localInput(at, timezone), socialAccountIds: composerAccounts}),
      onComposeSlot: (channelId: string, at: string) => props.onCompose({socialAccountIds: [channelId], queueSlot: at}),
    }),
    [timezone, locale, clock, canCreatePost, isDesktop, channelsById], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // A swipe moves to the previous or next period; a touch that dragged a post is not one.
  const swipe = useRef<{x: number; y: number; dragged: boolean} | null>(null);
  const grabbed = useSyncExternalStore(engine.subscribe, () => engine.getState().draggingPostId, () => null);
  useEffect(() => {
    if (grabbed && swipe.current) swipe.current.dragged = true;
  }, [grabbed]);
  const onTouchStart = useCallback((event: React.TouchEvent) => void (swipe.current = {x: event.touches[0]!.clientX, y: event.touches[0]!.clientY, dragged: false}), []);
  const onTouchEnd = (event: React.TouchEvent) => {
    const start = swipe.current;
    swipe.current = null;
    const end = event.changedTouches[0];
    if (!start || start.dragged || !end) return;
    const dx = end.clientX - start.x;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(end.clientY - start.y)) return;
    const rtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
    navigate((dx < 0) !== rtl ? 1 : -1);
  };

  const scope = data.scope;
  const status = data.filters.status;
  const visibleSlots = props.showSlots ? (data.slots ?? {}) : {};
  const undatedOpen = state.undated;
  const toggleUndated = () => onState({undated: !state.undated}, {replace: true});

  return (
    <CalendarContextProviders env={env} engine={engine} moving={movingIds}>
      <div className="flex min-h-0 flex-1 flex-col" data-testid="calendar-page">
        <div className="mt-2 flex h-12 shrink-0 items-center justify-between gap-2" data-testid="calendar-toolbar">
          <CalendarPeriodPicker view={view} title={title} phone={!isDesktop} selectedDay={selectedDay} onNavigate={navigate} onToday={goToToday} onChangeView={switchView} onPickDay={goToDay} />
          <div className="flex shrink-0 items-center gap-2 md:ms-auto md:gap-0" data-testid="calendar-filters">
            {scope === 'all' && data.filterAccounts.length > 0 && <CalendarChannelFilter channels={data.filterAccounts} selected={state.channels} onChange={ids => onState({channels: ids}, {replace: true})} />}
            <div className="shrink-0 max-md:hidden"><CalendarStatusMenu status={status} onChange={next => onState({status: next}, {replace: true})} /></div>
            <CalendarFilterMenu status={status} onStatus={next => onState({status: next}, {replace: true})} timezone={timezone} timezones={props.timezones} onTimezone={props.onTimezone} showSlots={props.showSlots} onShowSlots={props.onShowSlots} manageSlotsHref={props.manageSlotsHref ?? null}>
              {!isDesktop && (
                <button type="button" aria-pressed={undatedOpen} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-sm hover:bg-neutral-100" data-testid="calendar-no-date-menu" onClick={toggleUndated}>{t('Undated drafts')}</button>
              )}
            </CalendarFilterMenu>
            <Button type="button" variant="ghost" className={`shrink-0 max-xl:size-8 max-xl:px-0 max-md:hidden ${undatedOpen ? 'bg-neutral-100' : ''}`} aria-pressed={undatedOpen} data-testid="calendar-no-date" onClick={toggleUndated}>
              {undatedOpen ? <PanelRightClose className="size-4 text-neutral-500" data-testid="calendar-no-date-icon-open" /> : <PanelRightOpen className="size-4 text-neutral-500" data-testid="calendar-no-date-icon-closed" />}
              <span className="max-xl:sr-only">{t('No Date')}</span>
            </Button>
            {canCreatePost && (
              <Button type="button" variant="outline" className="max-sm:w-8 max-sm:px-0" aria-label={t('New Post')} data-testid="calendar-new-post" onClick={() => props.onCompose({socialAccountIds: composerAccounts})}>
                <Plus className="size-4" /><span className="max-sm:sr-only">{t('New Post')}</span>
              </Button>
            )}
          </div>
        </div>
        <div className="flex min-h-0 flex-1 gap-4">
          <div className={`mb-4 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border md:mb-6 ${undatedOpen ? 'max-md:hidden' : ''}`} aria-busy={movingIds.length > 0 || undefined} data-testid="calendar-grid" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
            {view !== 'month' ? <CalendarTimeGrid days={days} posts={data.posts} slots={visibleSlots} /> : <CalendarMonthGrid weeks={weeks} month={data.currentMonth} posts={data.posts} slots={visibleSlots} />}
          </div>
          {undatedOpen && (
            <div className="flex min-h-0 shrink-0 overflow-hidden transition-[width,margin,opacity] duration-200 ease-out motion-reduce:transition-none max-md:w-full md:w-[360px]" data-testid="calendar-undated-slide">
              <CalendarUndatedPanel drafts={undatedList} hasMore={undatedCursor !== null} loadingMore={loadingMore} onLoadMore={() => void loadMore()} onClose={toggleUndated} />
            </div>
          )}
        </div>
        <span id={DRAG_HINT_ID} hidden data-testid="calendar-drag-hint">{t('Drag to reschedule')}</span>
        <div role="status" aria-live="assertive" aria-atomic="true" className="sr-only" data-testid="calendar-drag-announcer">{announcement}</div>
        <CalendarCustomTimeDialogHost userId={props.userId} now={props.now} handle={customTime.current} />
        {props.renderDetails ? props.renderDetails(openPost, () => setOpenPost(null)) : <CalendarPostDetails post={openPost} timezone={timezone} onOpenChange={open => !open && setOpenPost(null)} />}
      </div>
    </CalendarContextProviders>
  );
}
