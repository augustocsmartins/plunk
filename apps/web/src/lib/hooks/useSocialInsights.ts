import {parseAsArrayOf, parseAsBoolean, parseAsString, parseAsStringLiteral, useQueryStates} from 'nuqs';
import {useMemo} from 'react';
import useSWR from 'swr';

import {t} from '../i18n';
import {useActiveWorkspace} from '../contexts/ActiveWorkspaceProvider';

export const SOCIAL_PERIODS = [
  {value: '7d', label: t('7 days')},
  {value: '30d', label: t('30 days')},
  {value: 'mtd', label: t('Month to date')},
] as const;
export type SocialPeriod = (typeof SOCIAL_PERIODS)[number]['value'] | 'custom';
const PERIODS = [...SOCIAL_PERIODS.map(p => p.value), 'custom'] as const;

/**
 * Filter state of the "Social networks" tab, kept in the URL next to the email tabs' own (their period and stream do not apply here).
 * The channel filter is inside the tab, as in TryPost's insights.
 */
export function useSocialInsightsFilters() {
  const [state, setState] = useQueryStates(
    {
      period: parseAsStringLiteral(PERIODS).withDefault('30d'),
      start: parseAsString,
      end: parseAsString,
      channel: parseAsString,
      labels: parseAsArrayOf(parseAsString).withDefault([]),
      untagged: parseAsBoolean.withDefault(false),
    },
    {history: 'replace'},
  );

  const query = useMemo(() => {
    const parameters = new URLSearchParams({range: state.period});
    if (state.period === 'custom' && state.start && state.end) {
      parameters.set('start', state.start);
      parameters.set('end', state.end);
    }
    if (state.labels.length > 0) parameters.set('labels', state.labels.join(','));
    if (state.untagged) parameters.set('untagged', '1');
    return parameters.toString();
  }, [state.period, state.start, state.end, state.labels, state.untagged]);

  return {...state, setState, query};
}
export type SocialInsightsFilters = ReturnType<typeof useSocialInsightsFilters>;

interface Envelope<T> {
  success: true;
  data: T;
}

/** One dataset of the tab. Waits for the active workspace; the workspace is part of the key so each caches separately. */
export function useSocialInsightsData<T>(path: string | null, query: string, refreshMs = 5 * 60 * 1000) {
  const {activeWorkspace} = useActiveWorkspace();
  const key = activeWorkspace && path ? `/workspaces/${encodeURIComponent(activeWorkspace.id)}${path}${path.includes('?') ? '&' : '?'}${query}` : null;
  const result = useSWR<Envelope<T>>(key, {keepPreviousData: true, revalidateOnFocus: false, refreshInterval: refreshMs});
  return {...result, data: result.data?.data, workspaceId: activeWorkspace?.id};
}
