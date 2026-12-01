import {useCallback, useSyncExternalStore} from 'react';

const storageKey = (workspaceId: string) => `plunk-onboarded-${workspaceId}`;

function subscribe(callback: () => void) {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener('storage', callback);
  window.addEventListener('plunk:onboarding-changed', callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener('plunk:onboarding-changed', callback);
  };
}

/**
 * Per-workspace onboarding completion flag backed by localStorage.
 * `isComplete` is `null` on the server and during the first client render,
 * then resolves to `true`/`false` after hydration.
 */
export function useOnboardingComplete(workspaceId: string | undefined) {
  const getSnapshot = useCallback(() => {
    if (!workspaceId || typeof window === 'undefined') return null;
    return localStorage.getItem(storageKey(workspaceId)) === 'true';
  }, [workspaceId]);

  const isComplete = useSyncExternalStore(subscribe, getSnapshot, () => null);

  const markComplete = useCallback(() => {
    if (!workspaceId || typeof window === 'undefined') return;
    localStorage.setItem(storageKey(workspaceId), 'true');
    window.dispatchEvent(new Event('plunk:onboarding-changed'));
  }, [workspaceId]);

  return {isComplete, markComplete};
}
