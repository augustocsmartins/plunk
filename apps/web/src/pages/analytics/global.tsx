import type {GlobalAnalyticsOverview} from '@plunk/types';
import {NextSeo} from 'next-seo';

import {AnalyticsFilters} from '../../components/analytics/AnalyticsFilters';
import {GlobalAlerts} from '../../components/analytics/global/GlobalAlerts';
import {GlobalWorkspacesTable} from '../../components/analytics/global/GlobalWorkspacesTable';
import {GlobalSummary} from '../../components/analytics/global/GlobalSummary';
import {useOpenWorkspace} from '../../components/analytics/global/useOpenWorkspace';
import {DashboardLayout} from '../../components/DashboardLayout';
import {FilterPill} from '../../components/data-table';
import {useWorkspaces} from '../../lib/hooks/useWorkspace';
import {useGlobalAnalyticsData, useGlobalAnalyticsFilters} from '../../lib/hooks/useGlobalAnalytics';
import {t} from '../../lib/i18n';

/**
 * Analytics across every workspace the user is a member of: the totals, the workspaces that
 * need attention, and each workspace side by side.
 */
export default function GlobalAnalyticsPage() {
  const filters = useGlobalAnalyticsFilters();
  const {bounds} = filters;
  const {data: workspaces} = useWorkspaces();
  const overview = useGlobalAnalyticsData<GlobalAnalyticsOverview>('overview', filters);
  const openWorkspace = useOpenWorkspace(filters);

  const sameYear = bounds.first.year() === bounds.last.year();
  const period =
    bounds.days === 1
      ? t('{value}, compared with the day before.', {value: bounds.last.format('MMMM D, YYYY')})
      : t('{value} to {value2}, compared with the {days} days before.', {value: bounds.first.format(sameYear ? 'MMMM D' : 'MMMM D, YYYY'), value2: bounds.last.format('MMMM D, YYYY'), days: bounds.days});

  const retry = () => void overview.mutate();

  return (
    <>
      <NextSeo title={t('Global analytics')} />
      <DashboardLayout>
        <div className="space-y-6">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-neutral-900">{t('Global analytics')}</h1>
            <p className="mt-2 text-sm text-neutral-500">
              {/* Counted from the response: ids in a shared link may name workspaces you have since left */}
              {filters.workspaces.length === 0
                ? t('All your workspaces')
                : overview.data
                  ? t('{length} selected {value}', {length: overview.data.workspaces.length, value: overview.data.workspaces.length === 1 ? 'workspace' : 'workspaces'})
                  : t('Selected workspaces')}
              {' · '}
              {period}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <FilterPill
              title={t('Workspaces')}
              options={(workspaces ?? []).map(workspace => ({value: workspace.id, label: workspace.name}))}
              selected={filters.workspaces.filter(id => workspaces?.some(p => p.id === id) ?? true)}
              onChange={next => void filters.setScope({workspaces: next})}
            />
            <AnalyticsFilters filters={filters} showStream />
          </div>

          <GlobalSummary filters={filters} />

          {/* Problems first, then every workspace side by side, given the full width it needs */}
          <GlobalAlerts alerts={overview.data?.alerts} error={!!overview.error} onRetry={retry} onOpen={openWorkspace} />
          <GlobalWorkspacesTable
            rows={overview.data?.workspaces}
            alerts={overview.data?.alerts}
            search={filters.search}
            onSearch={q => void filters.setScope({q})}
            narrowed={filters.workspaces.length > 0}
            error={!!overview.error}
            onRetry={retry}
            onOpen={openWorkspace}
          />
        </div>
      </DashboardLayout>
    </>
  );
}
