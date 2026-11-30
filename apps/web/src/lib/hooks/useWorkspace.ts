import type {WorkspaceWithRole} from '@plunk/types';
import useSWR from 'swr';

/**
 * Fetch all workspaces for the current user
 */
export function useWorkspaces() {
  return useSWR<WorkspaceWithRole[]>('/users/@me/workspaces', {shouldRetryOnError: false});
}
