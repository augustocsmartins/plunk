import useSWR from 'swr';

export interface WorkspaceSetupState {
  hasSubscription: boolean;
  hasVerifiedDomain: boolean;
  contactCount: number;
  lastCampaignSentAt: string | null;
  hasEnabledWorkflow: boolean;
}

export interface SetupStateResponse {
  success: boolean;
  data: WorkspaceSetupState;
}

/**
 * Hook to fetch workspace setup state for dashboard quick start
 */
export function useWorkspaceSetupState(workspaceId: string | undefined) {
  const {data, error, isLoading} = useSWR<SetupStateResponse>(workspaceId ? `/workspaces/${workspaceId}/setup-state` : null);

  return {
    setupState: data?.data,
    isLoading,
    error,
  };
}
