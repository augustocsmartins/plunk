import {useMemo} from 'react';

import {useActiveWorkspace} from '../contexts/ActiveWorkspaceProvider';
import {useDashboardStats} from './useDashboardStats';
import {useOnboardingComplete} from './useOnboardingComplete';

export type OnboardingStatus = 'loading' | 'show' | 'skip';

/**
 * Read-only onboarding status. "skip" means the user is already onboarded —
 * either they dismissed/finished explicitly, or their workspace has already
 * sent at least one email.
 */
export function useOnboardingStatus(): OnboardingStatus {
  const {activeWorkspace} = useActiveWorkspace();
  const {isComplete} = useOnboardingComplete(activeWorkspace?.id);
  const {totalEmailsSent, isLoading} = useDashboardStats();

  return useMemo<OnboardingStatus>(() => {
    if (isComplete === true) return 'skip';
    if (isComplete === null) return 'loading';
    if (isLoading) return 'loading';
    if (totalEmailsSent > 0) return 'skip';
    return 'show';
  }, [isComplete, isLoading, totalEmailsSent]);
}
