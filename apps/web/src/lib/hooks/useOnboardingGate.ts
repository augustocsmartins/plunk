import {useRouter} from 'next/router';
import {useEffect} from 'react';

import {useActiveWorkspace} from '../contexts/ActiveWorkspaceProvider';
import {useOnboardingComplete} from './useOnboardingComplete';
import {useOnboardingStatus, type OnboardingStatus} from './useOnboardingStatus';

export type OnboardingGateState = OnboardingStatus;

/**
 * Gate helper for the /onboarding pages. Redirects to the dashboard when the
 * workspace is already onboarded (flag set or first email sent) and persists
 * the flag so future visits short-circuit immediately.
 */
export function useOnboardingGate() {
  const router = useRouter();
  const {activeWorkspace} = useActiveWorkspace();
  const {isComplete, markComplete} = useOnboardingComplete(activeWorkspace?.id);
  const state = useOnboardingStatus();

  useEffect(() => {
    if (state !== 'skip') return;
    if (!isComplete) markComplete();
    void router.replace('/');
  }, [state, isComplete, markComplete, router]);

  return {state, markComplete};
}
