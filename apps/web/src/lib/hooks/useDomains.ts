import type {Domain} from '@plunk/db';
import {DomainSchemas} from '@plunk/shared';
import useSWR from 'swr';

import {network} from '../network';

export interface DomainVerificationStatus {
  domain: string;
  tokens: string[];
  status: string;
  verified: boolean;
}

/**
 * Hook to fetch domains for a workspace
 */
export function useDomains(workspaceId: string | undefined) {
  const {data, error, mutate, isLoading} = useSWR<Domain[]>(workspaceId ? `/domains/workspace/${workspaceId}` : null);

  return {
    domains: data,
    error,
    isLoading,
    mutate,
  };
}

/**
 * Hook to add a domain
 */
export function useAddDomain() {
  const addDomain = async (workspaceId: string, domain: string) => {
    return network.fetch<Domain, typeof DomainSchemas.create>('POST', '/domains', {
      workspaceId,
      domain,
    });
  };

  return {addDomain};
}

/**
 * Hook to check domain verification status
 */
export function useCheckDomainVerification() {
  const checkVerification = async (domainId: string) => {
    return network.fetch<DomainVerificationStatus>('GET', `/domains/${domainId}/verify`);
  };

  return {checkVerification};
}

/**
 * Hook to remove a domain
 */
export function useRemoveDomain() {
  const removeDomain = async (domainId: string) => {
    return network.fetch<{success: boolean}>('DELETE', `/domains/${domainId}`);
  };

  return {removeDomain};
}
