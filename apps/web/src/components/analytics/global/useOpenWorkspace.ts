import {useRouter} from 'next/router';
import {useCallback} from 'react';

import {useActiveWorkspace} from '../../../lib/contexts/ActiveWorkspaceProvider';
import {useWorkspaces} from '../../../lib/hooks/useWorkspace';
import type {GlobalAnalyticsFilters} from '../../../lib/hooks/useGlobalAnalytics';

/**
 * Switches to a workspace and opens its own analytics on the same period and stream, so
 * drilling down from the global view keeps the context it was looking at.
 */
export function useOpenWorkspace(filters: Pick<GlobalAnalyticsFilters, 'range' | 'from' | 'to' | 'stream'>) {
  const router = useRouter();
  const {data: workspaces} = useWorkspaces();
  const {setActiveWorkspace} = useActiveWorkspace();

  return useCallback(
    (workspaceId: string) => {
      const workspace = workspaces?.find(p => p.id === workspaceId);
      if (!workspace) return;

      // Workspace analytics are scoped to the active workspace, so opening one switches to it,
      // exactly as picking it in the sidebar would
      setActiveWorkspace(workspace);
      const query: Record<string, string> = {range: filters.range, stream: filters.stream.value};
      if (filters.range === 'custom' && filters.from && filters.to) {
        query.from = filters.from;
        query.to = filters.to;
      }
      void router.push({pathname: '/analytics', query});
    },
    [workspaces, setActiveWorkspace, router, filters.range, filters.from, filters.to, filters.stream.value],
  );
}
