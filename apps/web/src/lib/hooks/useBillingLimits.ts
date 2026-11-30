import type {BillingLimitsResponse, CategoryUsage} from '@plunk/types';
import useSWR from 'swr';

// Re-export for backward compatibility
export type CategoryLimit = CategoryUsage;
export type BillingLimitsData = BillingLimitsResponse;

/**
 * Hook to fetch billing limits for a workspace
 *
 * Free tier workspaces (no subscription): Shows total usage with 1000/month limit
 * Paid tier workspaces (with subscription): Shows per-category usage with custom limits
 */
export function useBillingLimits(workspaceId: string | undefined, billingEnabled: boolean) {
  const {data, error, mutate, isLoading} = useSWR<BillingLimitsResponse>(
    workspaceId && billingEnabled ? `/users/@me/workspaces/${workspaceId}/billing-limits` : null,
    {
      revalidateOnFocus: false,
      refreshInterval: 30000, // Refresh every 30 seconds to keep usage updated
    },
  );

  return {
    limitsData: data,
    error,
    isLoading,
    mutate,
  };
}
