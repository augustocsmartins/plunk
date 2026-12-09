import type {BoardPageDto, CalendarPageDto, PostCardLabel, PublishPageDto, PublishTab} from '@plunk/types';
import {Button, EmptyState, Skeleton} from '@plunk/ui';
import {CalendarDays, Columns3, LayoutList, Plus} from 'lucide-react';
import Link from 'next/link';
import {useRouter} from 'next/router';
import {useCallback, useMemo} from 'react';
import useSWR from 'swr';

import {calendarApiSearch, calendarPageSearch, readCalendarQuery} from '../../lib/calendar/query';
import {timeZones} from '../../lib/channelSchedule';
import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {useIsDesktop} from '../../lib/hooks/useMediaQuery';
import {useTranslation} from '../../lib/i18n';
import {boardSearch, filterParams, listSearch, type ListQuery, readListQuery, tabHref, viewHref} from '../../lib/publish/listQuery';
import {formatCompactCount} from '../../lib/publish/postCard';
import {resolveDisplayZone, writeStoredZone} from '../../lib/publish/timezone';
import {readPublishQuery} from '../../lib/publishFilters';
import {type PublishView, usePublishView} from '../../lib/publishView';
import {browserZone, calendarWeekStart, CalendarRoute, useShowPostingSlots} from './calendar/CalendarRoute';
import {CalendarChannelFilter} from './calendar/CalendarToolbar';
import {BoardGroupMenu} from './board/BoardGroupMenu';
import {PublishActionsProvider, usePublishAbilities} from './board/PublishActionsProvider';
import {PublishBoardRoute} from './board/PublishBoardRoute';
import {PublishFilterMenu} from './board/PublishFilterMenu';
import {PublishHeader} from './board/PublishHeader';
import {PublishListRoute} from './board/PublishListRoute';
import {openPostComposer} from './composer/composerStore';
import {LabelFilterPopover} from './LabelFilterPopover';

export type PublishKind = PublishTab | 'calendar' | 'board';

const VIEW_OF: Record<PublishKind, PublishView> = {queue: 'list', drafts: 'list', sent: 'list', approvals: 'list', calendar: 'calendar', board: 'board'};

type PageData = PublishPageDto | CalendarPageDto | BoardPageDto;

/**
 * The Publish page: the header (All channels, or a channel with its weekly goal), the view switch (list, calendar, board; the one picked is
 * remembered), the tabs, the filters (channels, labels, time zone) and the body of the view: the list with its queue (`board/PublishList`),
 * the calendar (`calendar/*`) or the board (`board/PublishBoard`). `?compose=1` and `?edit=<id>` open the composer that `DashboardLayout` mounts.
 */
export function PublishPage({kind}: {kind: PublishKind}) {
  const {t, locale} = useTranslation();
  const router = useRouter();
  const {activeWorkspace} = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id;
  const {rememberPublishView} = usePublishView();
  const abilities = usePublishAbilities(workspaceId);
  const isDesktop = useIsDesktop();
  const [showSlots, setShowSlots] = useShowPostingSlots();
  const routerQuery = router.query as Record<string, string | string[] | undefined>;
  const query = readListQuery(routerQuery);
  const filters = readPublishQuery(routerQuery);
  const zone = resolveDisplayZone(query.tz);
  const what = kind === 'calendar' ? 'calendar' : kind === 'board' ? 'board' : 'list';
  const scopeBase = `/workspaces/${workspaceId}${query.channel ? `/social-channels/${encodeURIComponent(query.channel)}` : ''}`;
  const scope = `${scopeBase}/publish/${what}`;

  const search = kind === 'calendar' ? calendarApiSearch(filters, readCalendarQuery(routerQuery, false), {slots: showSlots, timezone: typeof routerQuery.tz === 'string' ? routerQuery.tz : browserZone(), weekStartsOn: calendarWeekStart(locale)}) : kind === 'board' ? boardSearch(query, zone) : listSearch(query, kind, zone);
  const {data, error, isLoading} = useSWR<{success: true; data: PageData}>(workspaceId && router.isReady ? `${scope}?${search}` : null, {keepPreviousData: true});
  const page = data?.data;
  const labels: PostCardLabel[] = page?.labels ?? [];
  const channel = page && 'channel' in page ? page.channel : null;
  const counts = (page as PublishPageDto | undefined)?.counts;
  const accounts = page && 'filterAccounts' in page ? (page.filterAccounts ?? []) : [];

  const apply = useCallback(
    (patch: Partial<ListQuery>) => {
      const next = {...query, ...patch};
      const address = filterParams(next, {withGroup: kind === 'board'}).toString();
      void router.replace(`${router.pathname}${address ? `?${address}` : ''}`, undefined, {shallow: true});
    },
    [query, router, kind],
  );
  const goCalendar = (next: Partial<{labels: string[]; untagged: boolean}>) => {
    const state = readCalendarQuery(routerQuery, false);
    const merged = calendarPageSearch({...filters, ...next}, state);
    void router.replace(`${router.pathname}${merged ? `?${merged}` : ''}`, undefined, {shallow: true});
  };
  const onLabels = (patch: Partial<{labels: string[]; untagged: boolean}>) => (kind === 'calendar' ? goCalendar(patch) : apply(patch));
  const setZone = (next: string) => {
    writeStoredZone(next);
    apply({tz: next});
  };

  const views: Array<{view: PublishView; label: string; icon: typeof LayoutList}> = [
    {view: 'list', label: t('List'), icon: LayoutList},
    {view: 'calendar', label: t('Calendar'), icon: CalendarDays},
    {view: 'board', label: t('Board'), icon: Columns3},
  ];
  const tabs: Array<{kind: PublishTab; label: string}> = [{kind: 'queue', label: t('Queue')}, {kind: 'drafts', label: t('Drafts')}, {kind: 'sent', label: t('Sent')}];
  // The Approvals tab appears once the workspace has requests (or while it is open), so a workspace that never uses approval keeps its three tabs.
  if (kind === 'approvals' || (counts?.approvals ?? 0) > 0) tabs.splice(1, 0, {kind: 'approvals', label: t('Approvals')});
  const timezones = useMemo(() => timeZones().all, []);
  const newPost = () => openPostComposer({socialAccountIds: query.channel ? [query.channel] : []});
  const manage = abilities.canManageAccounts && query.channel ? `/settings?tab=social&channel=${encodeURIComponent(query.channel)}` : null;

  return (
    <PublishActionsProvider workspaceId={workspaceId ?? ''} timezone={zone} labels={labels}>
      <div className="space-y-4" data-testid={`publish-${kind}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          {query.channel && !channel ? <Skeleton className="h-11 w-56" data-testid="publish-header-skeleton" /> : <PublishHeader channel={channel} canManageAccounts={abilities.canManageAccounts} />}
          <div className="flex items-center gap-2">
            <nav className="flex items-center gap-1" aria-label={t('Schedule view')} data-testid="publish-views">
              {views.map(item => (
                <Link key={item.view} href={viewHref(item.view, query, {phone: !isDesktop})} aria-current={VIEW_OF[kind] === item.view ? 'page' : undefined} data-testid={`publish-view-${item.view}`} onClick={() => rememberPublishView(item.view)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium ${VIEW_OF[kind] === item.view ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-600 hover:bg-neutral-50'}`}>
                  <item.icon className="size-4" />{item.label}
                </Link>
              ))}
            </nav>
            {kind !== 'calendar' && <Button data-testid="publish-new-post" onClick={newPost}><Plus className="size-4" />{t('New post')}</Button>}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200" data-testid="publish-toolbar">
          {VIEW_OF[kind] === 'list' ? (
            <nav className="flex gap-4" role="tablist" aria-label={t('Publish')} data-testid="posts-tabs">
              {tabs.map(tab => (
                <Link key={tab.kind} role="tab" aria-selected={tab.kind === kind} aria-current={tab.kind === kind ? 'page' : undefined} href={tabHref(tab.kind, routerQuery)} data-testid={`publish-tab-${tab.kind}`}
                  className={`-mb-px inline-flex h-11 items-center gap-2 border-b-2 px-2 text-sm font-medium ${tab.kind === kind ? 'border-neutral-900 text-neutral-900' : 'border-transparent text-neutral-500 hover:text-neutral-900'}`}>
                  {tab.label}
                  {counts && <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-neutral-100 px-1 text-xs font-medium" title={(counts[tab.kind] ?? 0) >= 1000 ? String(counts[tab.kind]) : undefined} data-testid={`publish-tab-count-${tab.kind}`}>{formatCompactCount(counts[tab.kind] ?? 0)}</span>}
                </Link>
              ))}
            </nav>
          ) : kind === 'board' ? (
            <BoardGroupMenu groups={(page as BoardPageDto | undefined)?.groups ?? ['status']} value={(page as BoardPageDto | undefined)?.group ?? 'status'} onChange={group => apply({group})} />
          ) : <span />}
          <div className="flex min-w-0 items-center gap-2 pb-1" data-testid="publish-filters">
            {kind !== 'calendar' && !query.channel && accounts.length > 0 && <CalendarChannelFilter channels={accounts} selected={query.channels} onChange={channels => apply({channels})} />}
            {kind !== 'calendar' && <PublishFilterMenu testId="publish" timezone={zone} timezones={timezones} onTimezone={setZone} showSlots={query.channel && kind === 'queue' ? showSlots : null} onShowSlots={setShowSlots} manageSlotsHref={query.channel && kind === 'queue' ? manage : null} />}
            {workspaceId && (
              <LabelFilterPopover workspaceId={workspaceId} labels={labels} selectedIds={filters.labels} onSelectedIdsChange={ids => onLabels({labels: ids})} untagged={filters.untagged} onUntaggedChange={value => onLabels({untagged: value})} onCreated={() => void router.replace(router.asPath, undefined, {shallow: true})} />
            )}
          </div>
        </div>

        {error && !page ? (
          <EmptyState icon={CalendarDays} title={t('Could not load your posts. Try again.')} />
        ) : kind === 'calendar' ? (
          page && 'currentDay' in page ? <div className="flex h-[calc(100dvh-16rem)] min-h-[560px] flex-col"><CalendarRoute data={page} swrKey={`${scope}?${search}`} scopePath={scope} search={search} /></div> : isLoading ? <Skeleton className="h-40 w-full" /> : null
        ) : kind === 'board' ? (
          <PublishBoardRoute scopeBase={scopeBase} timezone={zone} canInvite={abilities.canManageTeam} />
        ) : (
          <PublishListRoute tab={kind} scopeBase={scopeBase} timezone={zone} filtered={filters.labels.length > 0 || filters.untagged} canInvite={abilities.canManageTeam} />
        )}
      </div>
    </PublishActionsProvider>
  );
}
