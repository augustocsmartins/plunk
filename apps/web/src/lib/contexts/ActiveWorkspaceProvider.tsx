import type {Workspace} from '@plunk/db';
import {createContext, type ReactNode, use, useEffect, useState} from 'react';
import {useSWRConfig} from 'swr';

import {pickActiveWorkspace} from '../activeWorkspace';
import {useWorkspaces} from '../hooks/useWorkspace';

interface ActiveWorkspaceContextValue {
  activeWorkspace: Workspace | null;
  setActiveWorkspace: (workspace: Workspace) => void;
  updateActiveWorkspace: (workspace: Workspace) => void;
  availableWorkspaces: Workspace[];
  isLoading: boolean;
}

const ActiveWorkspaceContext = createContext<ActiveWorkspaceContextValue | undefined>(undefined);

export function ActiveWorkspaceProvider({children}: {children: ReactNode}) {
  const {data: workspaces, isLoading} = useWorkspaces();
  const {mutate} = useSWRConfig();

  // State is null until workspaces load. network.ts reads the id from localStorage on every request,
  // so requests made before the effect below stores one go out without X-Workspace-Id, or with a stale one
  const [activeWorkspace, setActiveWorkspaceState] = useState<Workspace | null>(null);

  // Initialize active workspace from localStorage or use first workspace
  useEffect(() => {
    if (!workspaces) return;

    const choice = pickActiveWorkspace(workspaces, localStorage.getItem('activeWorkspaceId'));
    if (!choice) return;

    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActiveWorkspaceState(choice.workspace);

    if (choice.persist) {
      localStorage.setItem('activeWorkspaceId', choice.workspace.id);

      // Pages mount and fetch before this effect runs, so on a fresh session (e.g. after signing
      // out and back in) their requests went out without X-Workspace-Id, or with a stale one, and failed.
      // SWR does not retry errors here, so fetch everything again now that the id is stored.
      void mutate(() => true);
    }
  }, [workspaces, mutate]);

  const setActiveWorkspace = (workspace: Workspace) => {
    setActiveWorkspaceState(workspace);
    localStorage.setItem('activeWorkspaceId', workspace.id);

    // Invalidate all SWR cache to refetch data for new workspace
    void mutate(() => true, undefined, {revalidate: true});
  };

  // Updates the active workspace's data in-place without invalidating the SWR cache.
  // Use this when saving settings for the current workspace, not when switching workspaces.
  const updateActiveWorkspace = (workspace: Workspace) => {
    setActiveWorkspaceState(workspace);
  };

  const value: ActiveWorkspaceContextValue = {
    activeWorkspace,
    setActiveWorkspace,
    updateActiveWorkspace,
    availableWorkspaces: workspaces ?? [],
    isLoading,
  };

  return <ActiveWorkspaceContext.Provider value={value}>{children}</ActiveWorkspaceContext.Provider>;
}

export function useActiveWorkspace() {
  const context = use(ActiveWorkspaceContext);
  if (context === undefined) {
    throw new Error('useActiveWorkspace must be used within an ActiveWorkspaceProvider');
  }
  return context;
}
