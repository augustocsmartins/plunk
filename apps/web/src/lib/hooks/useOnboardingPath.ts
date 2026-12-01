import {useCallback, useSyncExternalStore} from 'react';

export type OnboardingPath = 'developer' | 'marketing' | 'workflows';

const storageKey = (workspaceId: string) => `plunk-onboarding-path-${workspaceId}`;
const CHANGE_EVENT = 'plunk:onboarding-path-changed';

function subscribe(callback: () => void) {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener('storage', callback);
  window.addEventListener(CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener(CHANGE_EVENT, callback);
  };
}

function isPath(value: string | null): value is OnboardingPath {
  return value === 'developer' || value === 'marketing' || value === 'workflows';
}

/**
 * Per-workspace record of the onboarding path the user chose.
 * Drives the persistent onboarding banner so navigation doesn't lose the thread.
 */
export function useOnboardingPath(workspaceId: string | undefined) {
  const getSnapshot = useCallback(() => {
    if (!workspaceId || typeof window === 'undefined') return null;
    const value = localStorage.getItem(storageKey(workspaceId));
    return isPath(value) ? value : null;
  }, [workspaceId]);

  const path = useSyncExternalStore(subscribe, getSnapshot, () => null);

  const setPath = useCallback(
    (next: OnboardingPath) => {
      if (!workspaceId || typeof window === 'undefined') return;
      localStorage.setItem(storageKey(workspaceId), next);
      window.dispatchEvent(new Event(CHANGE_EVENT));
    },
    [workspaceId],
  );

  const clearPath = useCallback(() => {
    if (!workspaceId || typeof window === 'undefined') return;
    localStorage.removeItem(storageKey(workspaceId));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, [workspaceId]);

  return {path, setPath, clearPath};
}
