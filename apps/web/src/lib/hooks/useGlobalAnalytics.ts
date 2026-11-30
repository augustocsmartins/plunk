import {parseAsArrayOf, parseAsString, useQueryStates} from 'nuqs';
import useSWR from 'swr';

import {network} from '../network';
import {useAnalyticsFilters} from './useAnalytics';

/**
 * Filter state for the cross-workspace analytics page: the per-workspace filters (period and
 * stream), plus the workspaces to include and a search over their names, all kept in the URL.
 * An empty workspace list means every workspace the user is a member of.
 */
export function useGlobalAnalyticsFilters() {
  const filters = useAnalyticsFilters();
  const [scope, setScope] = useQueryStates(
    {
      workspaces: parseAsArrayOf(parseAsString).withDefault([]),
      q: parseAsString.withDefault(''),
    },
    {history: 'replace'},
  );

  const workspaces = scope.workspaces.length > 0 ? `&workspaces=${scope.workspaces.map(encodeURIComponent).join(',')}` : '';
  return {...filters, workspaces: scope.workspaces, search: scope.q, setScope, globalQuery: `${filters.query}${workspaces}`};
}

export type GlobalAnalyticsFilters = ReturnType<typeof useGlobalAnalyticsFilters>;

/**
 * One global analytics dataset. Unlike the per-workspace data this does not wait for an
 * active workspace: the API scopes it to the signed-in user's memberships.
 */
export function useGlobalAnalyticsData<T>(path: string, filters: Pick<GlobalAnalyticsFilters, 'globalQuery'>) {
  return useSWR<T>(`/analytics/global/${path}?${filters.globalQuery}`, (url: string) => network.fetch<T>('GET', url), {
    keepPreviousData: true,
    revalidateOnFocus: false,
    refreshInterval: 5 * 60 * 1000,
  });
}
