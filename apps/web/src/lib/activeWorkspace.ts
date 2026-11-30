export interface ActiveWorkspaceChoice<T> {
  workspace: T;
  persist: boolean;
}

/**
 * Picks the workspace to activate once the user's workspaces have loaded.
 *
 * `persist` is true when the stored id is missing (e.g. after signing out, or in a new browser)
 * or no longer points at one of the user's workspaces. The caller then has to store the new id,
 * which network.ts sends as X-Workspace-Id, and fetch again whatever was requested without it.
 */
export function pickActiveWorkspace<T extends {id: string}>(
  workspaces: T[],
  storedWorkspaceId: string | null,
): ActiveWorkspaceChoice<T> | null {
  const fallback = workspaces[0];
  if (!fallback) return null;

  const stored = storedWorkspaceId ? workspaces.find(p => p.id === storedWorkspaceId) : undefined;
  if (stored) return {workspace: stored, persist: false};

  return {workspace: fallback, persist: true};
}
