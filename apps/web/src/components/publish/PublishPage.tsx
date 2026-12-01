import type {BoardPageDto, CalendarPageDto, PostCardDto, PostCardLabel, PublishPageDto, PublishTab} from '@plunk/types';
import {Button, EmptyState, Skeleton} from '@plunk/ui';
import {CalendarDays, Columns3, LayoutList, Plus} from 'lucide-react';
import Link from 'next/link';
import {useRouter} from 'next/router';
import {useEffect} from 'react';
import useSWR from 'swr';

import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {useTranslation} from '../../lib/i18n';
import {publishHref, type PublishView, usePublishView} from '../../lib/publishView';
import {publishSearch, readPublishQuery} from '../../lib/publishFilters';
import {calendarApiSearch, calendarPageSearch, readCalendarQuery} from '../../lib/calendar/query';
import {browserZone, calendarWeekStart, CalendarRoute, useShowPostingSlots} from './calendar/CalendarRoute';
import {LabelFilterPopover} from './LabelFilterPopover';

export type PublishKind = PublishTab | 'calendar' | 'board';

const VIEW_OF: Record<PublishKind, PublishView> = {queue: 'list', drafts: 'list', sent: 'list', calendar: 'calendar', board: 'board'};

/**
 * The layout of every Publish view (stage 4, task D1): header with the view switcher and the "New post" shortcut, the list tabs, the label
 * filter and the page data the API already returns (`publish/list`, `publish/calendar`, `publish/board`, per workspace or per channel with
 * `?channel=`). The calendar body is the real one (D7). PLACEHOLDER BODY: the list and the board replace the plain summary below in D8;
 * the composer behind "New post" (`?compose=1`) is the `GlobalPostComposer` that `DashboardLayout` mounts (D3). Everything around the body is final.
 */
export function PublishPage({kind}: {kind: PublishKind}) {
  const {t} = useTranslation();
  const router = useRouter();
  const {activeWorkspace} = useActiveWorkspace();
  const {rememberPublishView} = usePublishView();
  const filters = readPublishQuery(router.query as Record<string, string | string[] | undefined>);
  const workspaceId = activeWorkspace?.id;
  const what = kind === 'calendar' ? 'calendar' : kind === 'board' ? 'board' : 'list';
  const view = typeof router.query.view === 'string' ? router.query.view : undefined;
  const scope = filters.channel ? `/workspaces/${workspaceId}/social-channels/${encodeURIComponent(filters.channel)}/publish/${what}` : `/workspaces/${workspaceId}/publish/${what}`;
  const {locale} = useTranslation();
  const [showSlots] = useShowPostingSlots();
  const search =
    kind === 'calendar'
      ? calendarApiSearch(filters, readCalendarQuery(router.query as Record<string, string | string[] | undefined>, false), {slots: showSlots, timezone: typeof router.query.tz === 'string' ? router.query.tz : browserZone(), weekStartsOn: calendarWeekStart(locale)})
      : publishSearch(filters, {tab: what === 'list' ? kind : undefined, tz: Intl.DateTimeFormat().resolvedOptions().timeZone});
  const {data, error, isLoading} = useSWR<{success: true; data: PublishPageDto | CalendarPageDto | BoardPageDto}>(workspaceId && router.isReady ? `${scope}?${search}` : null, {keepPreviousData: true});

  useEffect(() => rememberPublishView(VIEW_OF[kind]), [kind, rememberPublishView]);

  const page = data?.data;
  const labels: PostCardLabel[] = page?.labels ?? [];
  const keep = (extra: Record<string, string | undefined> = {}) => publishSearch(filters, extra, {withChannel: true});
  const go = (next: Partial<{labels: string[]; untagged: boolean}>) => {
    const query = kind === 'calendar' ? calendarPageSearch(filters, readCalendarQuery(router.query as Record<string, string | string[] | undefined>, false)) : keep();
    const merged = kind === 'calendar' ? calendarPageSearch({...filters, ...next}, readCalendarQuery(router.query as Record<string, string | string[] | undefined>, false)) : publishSearch({...filters, ...next}, {}, {withChannel: true});
    if (query !== merged) void router.replace(`${router.pathname}${merged ? `?${merged}` : ''}`, undefined, {shallow: true});
  };

  const tabs: Array<{kind: PublishTab; label: string}> = [{kind: 'queue', label: t('Queue')}, {kind: 'drafts', label: t('Drafts')}, {kind: 'sent', label: t('Sent')}];
  const views: Array<{view: PublishView; label: string; icon: typeof LayoutList}> = [
    {view: 'list', label: t('List'), icon: LayoutList}, {view: 'calendar', label: t('Calendar'), icon: CalendarDays}, {view: 'board', label: t('Board'), icon: Columns3},
  ];
  const counts = (page as PublishPageDto | undefined)?.counts;

  return (
    <div className="space-y-6" data-testid={`publish-${kind}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 sm:text-3xl">{t('Publish')}</h1>
          <p className="mt-1 text-sm text-neutral-500">{t('Plan, schedule and review your posts.')}</p>
        </div>
        {kind !== 'calendar' && <Button data-testid="publish-new-post" onClick={() => void router.replace({pathname: router.pathname, query: {...router.query, compose: '1'}}, undefined, {shallow: true})}>
          <Plus className="size-4" />{t('New post')}
        </Button>}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex items-center gap-1" aria-label={t('View')}>
          {views.map(item => (
            <Link key={item.view} href={publishHref(item.view, {channelId: filters.channel})} aria-current={VIEW_OF[kind] === item.view ? 'page' : undefined} data-testid={`publish-view-${item.view}`}
              className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium ${VIEW_OF[kind] === item.view ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-600 hover:bg-neutral-50'}`}>
              <item.icon className="size-4" />{item.label}
            </Link>
          ))}
        </nav>
        {workspaceId && (
          <LabelFilterPopover
            workspaceId={workspaceId}
            labels={labels}
            selectedIds={filters.labels}
            onSelectedIdsChange={ids => go({labels: ids})}
            untagged={filters.untagged}
            onUntaggedChange={value => go({untagged: value})}
            onCreated={() => void router.replace(router.asPath, undefined, {shallow: true})}
          />
        )}
      </div>

      {VIEW_OF[kind] === 'list' && (
        <div className="flex gap-1 border-b border-neutral-200" role="tablist">
          {tabs.map(tab => (
            <Link key={tab.kind} role="tab" aria-selected={tab.kind === kind} href={`/publish/${tab.kind}${keep() ? `?${keep()}` : ''}`} data-testid={`publish-tab-${tab.kind}`}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${tab.kind === kind ? 'border-neutral-900 text-neutral-900' : 'border-transparent text-neutral-500 hover:text-neutral-900'}`}>
              {tab.label}{counts ? ` (${counts[tab.kind]})` : ''}
            </Link>
          ))}
        </div>
      )}

      {error ? (
        <EmptyState icon={CalendarDays} title={t('Could not load your posts. Try again.')} />
      ) : !page && isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : page && kind === 'calendar' && 'currentDay' in page ? (
        <div className="flex h-[calc(100dvh-16rem)] min-h-[560px] flex-col"><CalendarRoute data={page} swrKey={`${scope}?${search}`} scopePath={scope} search={search} /></div>
      ) : page ? (
        <Summary kind={kind} page={page} />
      ) : null}
    </div>
  );
}

const when = (post: PostCardDto) => post.scheduledAt ?? post.publishedAt ?? null;

/** The placeholder body: what the API sent, as plain rows. D7 and D8 replace it with the real views. */
function Summary({kind, page}: {kind: PublishKind; page: PublishPageDto | CalendarPageDto | BoardPageDto}) {
  const {t} = useTranslation();
  if ('boardColumns' in page) {
    return (
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" data-testid="publish-summary">
        {page.boardColumns.map(column => (
          <li key={column.key} className="rounded-lg border border-neutral-200 bg-white p-3 text-sm">
            <span className="font-medium text-neutral-900">{column.type === 'status' ? t(column.key) : column.type === 'label' ? column.label.name : column.type === 'channel' ? (column.channel.displayName ?? column.channel.username ?? column.key) : t('Untagged')}</span>
            <span className="ml-2 text-neutral-500">{page.columns[column.key]?.total ?? 0}</span>
          </li>
        ))}
      </ul>
    );
  }
  if ('currentDay' in page) {
    const days = Object.entries(page.posts);
    return days.length === 0 ? <EmptyState icon={CalendarDays} title={t('No posts in this period.')} /> : (
      <ul className="space-y-2" data-testid="publish-summary">
        {days.map(([day, cards]) => <li key={day} className="rounded-lg border border-neutral-200 bg-white p-3 text-sm"><span className="font-medium">{day}</span><span className="ml-2 text-neutral-500">{cards.length}</span></li>)}
      </ul>
    );
  }
  const list = page as PublishPageDto;
  const rows = list.posts?.data ?? (kind === 'queue' ? list.queue?.pending ?? [] : []);
  return rows.length === 0 ? <EmptyState icon={LayoutList} title={t('No posts here yet.')} /> : (
    <ul className="space-y-2" data-testid="publish-summary">
      {rows.map(post => (
        <li key={post.id} className="rounded-lg border border-neutral-200 bg-white p-3 text-sm">
          <p className="line-clamp-2 text-neutral-900">{post.content || t('Untitled post')}</p>
          <p className="mt-1 text-xs text-neutral-500">{post.status}{when(post) ? ` · ${new Date(when(post)!).toLocaleString()}` : ''}</p>
        </li>
      ))}
    </ul>
  );
}
