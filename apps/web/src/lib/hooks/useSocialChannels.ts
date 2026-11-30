import type {InstagramAutomationMode, SocialChannelDto} from '@plunk/types';
import useSWR from 'swr';
import type {ZodType} from 'zod';

import {network} from '../network';

interface SocialChannelsResponse {
  success: true;
  data: SocialChannelDto[];
}

interface InstagramConnectResponse {
  success: true;
  data: {url: string};
}

export function useSocialChannels(workspaceId: string) {
  const path = `/workspaces/${encodeURIComponent(workspaceId)}/social-channels`;
  const {data, error, isLoading, mutate} = useSWR<SocialChannelsResponse>(path, {keepPreviousData: false});

  return {
    channels: data?.data ?? [],
    error,
    isLoading,
    mutate,
    connect: (accountId?: string) =>
      network.fetch<InstagramConnectResponse, ZodType<{accountId?: string}>>(
        'POST',
        `${path}/instagram/connect`,
        accountId ? {accountId} : {},
      ),
    setAutomation: async (accountId: string, mode: InstagramAutomationMode) => {
      await network.fetch<unknown, ZodType<{mode: InstagramAutomationMode}>>(
        'PUT', `${path}/${encodeURIComponent(accountId)}/automation`, {mode},
      );
      await mutate();
    },
    disconnect: (accountId: string) => network.fetch<void>('DELETE', `${path}/${encodeURIComponent(accountId)}`),
  };
}
