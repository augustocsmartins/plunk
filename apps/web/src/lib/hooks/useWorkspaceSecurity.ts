import useSWR from 'swr';
import type {WorkspaceSecurityMetrics} from '@plunk/types';

export interface WorkspaceSecurityResponse {
  success: boolean;
  data: WorkspaceSecurityMetrics;
}

/**
 * Hook to fetch workspace security metrics
 * Auto-refreshes every 2 minutes to keep data current
 */
export function useWorkspaceSecurity(workspaceId: string | undefined) {
  const {data, error, isLoading, mutate} = useSWR<WorkspaceSecurityResponse>(
    workspaceId ? `/workspaces/${workspaceId}/security` : null,
    {
      refreshInterval: 120000, // 2 minutes
      revalidateOnFocus: false,
    },
  );

  return {
    securityMetrics: data?.data,
    isLoading,
    error,
    mutate,
  };
}
