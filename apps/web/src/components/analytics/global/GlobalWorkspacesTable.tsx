import type {GlobalAnalyticsAlert, GlobalAnalyticsWorkspaceRow} from '@plunk/types';
import {Badge, Input} from '@plunk/ui';
import {Search} from 'lucide-react';
import {useMemo} from 'react';

import {type Column, RateTable} from '../RateTable';
import {computeDelta, formatCount, formatRate, metric, thresholdTone} from '../metrics';
import {DeltaLabel, Panel, PanelEmpty, PanelError, RowsSkeleton} from '../primitives';
import {t} from '../../../lib/i18n';

/** Rates below this volume are greyed out and sorted last, as on the per-workspace tables */
const MIN_VOLUME = 100;

const rateColumn = (key: 'deliveryRate' | 'openRate' | 'clickRate' | 'bounceRate', label: string) => {
  const def = metric(key);
  return {
    key,
    label,
    render: (row: GlobalAnalyticsWorkspaceRow) => (row.current.sent > 0 ? formatRate(row.current[key]) : '—'),
    sortValue: (row: GlobalAnalyticsWorkspaceRow) => row.current[key],
    tone: (row: GlobalAnalyticsWorkspaceRow) => thresholdTone(def, row.current[key], row.current.sent),
  } satisfies Column<GlobalAnalyticsWorkspaceRow>;
};

/**
 * Every workspace side by side for the period. Searchable by name and sortable by any
 * figure; a row opens that workspace's own analytics.
 */
export function GlobalWorkspacesTable({
  rows,
  alerts,
  search,
  onSearch,
  narrowed,
  error,
  onRetry,
  onOpen,
}: {
  rows: GlobalAnalyticsWorkspaceRow[] | undefined;
  alerts: GlobalAnalyticsAlert[] | undefined;
  search: string;
  onSearch: (value: string) => void;
  /** Whether the page is narrowed to selected workspaces, which may since have become inaccessible */
  narrowed: boolean;
  error: boolean;
  onRetry: () => void;
  onOpen: (workspaceId: string) => void;
}) {
  const flagged = useMemo(() => {
    const worst = new Map<string, GlobalAnalyticsAlert['severity']>();
    for (const alert of alerts ?? []) {
      if (alert.severity !== 'info' && worst.get(alert.workspaceId) !== 'critical') {
        worst.set(alert.workspaceId, alert.severity);
      }
    }
    return worst;
  }, [alerts]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return term ? (rows ?? []).filter(row => row.name.toLowerCase().includes(term)) : (rows ?? []);
  }, [rows, search]);

  const columns: Column<GlobalAnalyticsWorkspaceRow>[] = [
    {
      key: 'name',
      label: t('Workspace'),
      align: 'left',
      // Fills the spare width but never squeezes the name below a readable size
      className: 'w-full min-w-[14rem] max-w-0',
      tone: () => 'text-neutral-900',
      render: row => {
        const severity = flagged.get(row.id);
        return (
          <span className="flex min-w-0 items-center gap-2">
            {severity && (
              <span
                className={
                  severity === 'critical'
                    ? 'h-2 w-2 shrink-0 rounded-full bg-red-500'
                    : 'h-2 w-2 shrink-0 rounded-full bg-amber-500'
                }
                aria-label={severity === 'critical' ? t('Critical issue') : t('Needs attention')}
              />
            )}
            <span className="truncate font-medium">{row.name}</span>
            {row.disabled && <Badge variant="destructive">{t('Disabled')}</Badge>}
          </span>
        );
      },
    },
    {
      key: 'sent',
      label: t('Sent'),
      render: row => (
        <span className="inline-flex flex-col items-end">
          <span>{formatCount(row.current.sent)}</span>
          <DeltaLabel
            delta={computeDelta(metric('sent'), row.current.sent, row.previous.sent, row.previous.sent)}
            neutral
            fallback=""
          />
        </span>
      ),
      sortValue: row => row.current.sent,
    },
    rateColumn('deliveryRate', t('Delivery')),
    rateColumn('bounceRate', t('Bounce')),
    {
      key: 'complained',
      label: t('Complaints'),
      render: row => formatCount(row.current.complained),
      sortValue: row => row.current.complained,
      tone: row => thresholdTone(metric('complaintRate'), row.current.complaintRate, row.current.sent),
    },
    rateColumn('openRate', t('Open')),
    rateColumn('clickRate', t('Click')),
    {
      key: 'failed',
      label: t('Failed'),
      render: row => formatCount(row.current.failed),
      sortValue: row => row.current.failed,
      tone: row => (row.current.failed > 0 ? 'text-amber-600' : 'text-neutral-400'),
    },
  ];

  return (
    <Panel
      title={t('Workspaces')}
      description={
        rows
          ? t('{value} {value2}. Select one to open its analytics.', {value: visible.length === rows.length ? rows.length : `${visible.length} of ${rows.length}`, value2: rows.length === 1 ? 'workspace' : 'workspaces'})
          : undefined
      }
      actions={
        <div className="relative w-full sm:w-56">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400"
            aria-hidden
          />
          <Input
            type="search"
            value={search}
            onChange={event => onSearch(event.target.value)}
            placeholder={t('Search workspaces')}
            aria-label={t('Search workspaces by name')}
            className="h-8 pl-8 text-sm"
          />
        </div>
      }
    >
      {error && !rows ? (
        <PanelError onRetry={onRetry} />
      ) : !rows ? (
        <RowsSkeleton />
      ) : visible.length === 0 ? (
        <PanelEmpty>
          {search
            ? t('No workspace matches “{search}”.', {search: search})
            : narrowed
              ? t('None of the selected workspaces are available to you. Clear the workspace filter to see all of them.')
              : t('No workspaces to show.')}
        </PanelEmpty>
      ) : (
        <div className="overflow-x-auto border-t border-neutral-100">
          <RateTable
            columns={columns}
            rows={visible}
            rowKey={row => row.id}
            volume={row => row.current.sent}
            minVolume={MIN_VOLUME}
            defaultSort={{key: 'sent', direction: 'desc'}}
            onRowClick={row => onOpen(row.id)}
          />
        </div>
      )}
    </Panel>
  );
}
