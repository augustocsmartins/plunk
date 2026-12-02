import type {ChannelSettingsDto, ChannelSettingsInput, InstagramAutomationMode, InstagramConnectionOffer, InstagramLoginMethod, SocialChannelDto, TelegramConnectStart, TelegramConnectStatus} from '@plunk/types';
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

interface ConnectOptions {
  accountId?: string;
  method?: InstagramLoginMethod;
  switchAccount?: boolean;
}

export function useSocialChannels(workspaceId: string) {
  const path = `/workspaces/${encodeURIComponent(workspaceId)}/social-channels`;
  const instagramPath = `${path}/instagram`;
  const {data, error, isLoading, mutate} = useSWR<SocialChannelsResponse>(workspaceId ? path : null, {keepPreviousData: false});

  return {
    channels: data?.data ?? [],
    error,
    isLoading,
    mutate,
    connect: (options: ConnectOptions) =>
      network.fetch<InstagramConnectResponse, ZodType<ConnectOptions>>('POST', `${instagramPath}/connect`, options),
    connectFacebook: (options: {accountId?: string; switchAccount?: boolean}) =>
      network.fetch<InstagramConnectResponse, ZodType<{accountId?: string; switchAccount?: boolean}>>('POST', `${path}/facebook/connect`, options),
    connectThreads: (options: {accountId?: string; switchAccount?: boolean}) =>
      network.fetch<InstagramConnectResponse, ZodType<{accountId?: string; switchAccount?: boolean}>>('POST', `${path}/threads/connect`, options),
    connectTikTok: (options: {accountId?: string; switchAccount?: boolean}) =>
      network.fetch<InstagramConnectResponse, ZodType<{accountId?: string; switchAccount?: boolean}>>('POST', `${path}/tiktok/connect`, options),
    connectYouTube: (options: {accountId?: string; switchAccount?: boolean}) =>
      network.fetch<InstagramConnectResponse, ZodType<{accountId?: string; switchAccount?: boolean}>>('POST', `${path}/youtube/connect`, options),
    connectPinterest: (options: {accountId?: string; switchAccount?: boolean}) =>
      network.fetch<InstagramConnectResponse, ZodType<{accountId?: string; switchAccount?: boolean}>>('POST', `${path}/pinterest/connect`, options),
    /** Issues the `/connect <code>` command for a Telegram channel or group; a reconnect names its card. */
    connectTelegram: async (accountId?: string) =>
      (await network.fetch<{success: true; data: TelegramConnectStart}, ZodType<{accountId?: string}>>('POST', `${path}/telegram/connect`, accountId ? {accountId} : {})).data,
    telegramStatus: async (nonce: string) =>
      (await network.fetch<{success: true; data: TelegramConnectStatus}>('GET', `${path}/telegram/connections/${encodeURIComponent(nonce)}`)).data,
    finishPinterestOffer: (ticket: string, identities: string[]) =>
      network.fetch<unknown, ZodType<{identities: string[]}>>('POST', `${path}/pinterest/connections/${encodeURIComponent(ticket)}`, {identities}),
    finishYouTubeOffer: (ticket: string, identities: string[]) =>
      network.fetch<unknown, ZodType<{identities: string[]}>>('POST', `${path}/youtube/connections/${encodeURIComponent(ticket)}`, {identities}),
    finishTikTokOffer: (ticket: string, identities: string[]) =>
      network.fetch<unknown, ZodType<{identities: string[]}>>('POST', `${path}/tiktok/connections/${encodeURIComponent(ticket)}`, {identities}),
    finishThreadsOffer: (ticket: string, identities: string[]) =>
      network.fetch<unknown, ZodType<{identities: string[]}>>('POST', `${path}/threads/connections/${encodeURIComponent(ticket)}`, {identities}),
    finishFacebookOffer: (ticket: string, identities: string[]) =>
      network.fetch<unknown, ZodType<{identities: string[]}>>('POST', `${path}/facebook/connections/${encodeURIComponent(ticket)}`, {identities}),
    finishOffer: (ticket: string, identities: string[]) =>
      network.fetch<unknown, ZodType<{identities: string[]}>>(
        'POST', `${instagramPath}/connections/${encodeURIComponent(ticket)}`, {identities},
      ),
    setAutomation: async (accountId: string, mode: InstagramAutomationMode) => {
      await network.fetch<unknown, ZodType<{mode: InstagramAutomationMode}>>(
        'PUT', `${path}/${encodeURIComponent(accountId)}/automation`, {mode},
      );
      await mutate();
    },
    /** Persists the order of the workspace's channels; a stale list is refused with 422 and nothing changes. */
    reorder: async (ids: string[]) => {
      const response = await network.fetch<{success: true; data: SocialChannelDto[]}, ZodType<{ids: string[]}>>('PUT', `${path}/order`, {ids});
      await mutate(response, {revalidate: false});
    },
    disconnect: (accountId: string) => network.fetch<void>('DELETE', `${path}/${encodeURIComponent(accountId)}`),
  };
}

export function useInstagramConnectionOffer(workspaceId: string, ticket: string | undefined, platform: 'instagram' | 'facebook' | 'threads' | 'tiktok' | 'youtube' | 'pinterest' = 'instagram') {
  const path = ticket && `/workspaces/${encodeURIComponent(workspaceId)}/social-channels/${platform}/connections/${encodeURIComponent(ticket)}`;
  return useSWR<{data: InstagramConnectionOffer}>(path || null, {shouldRetryOnError: false});
}

/** `load: false` only gives the actions (the goal flow saves without reading the settings first). */
export function useChannelSettings(workspaceId: string, accountId: string, load = true) {
  const path = `/workspaces/${encodeURIComponent(workspaceId)}/social-channels/${encodeURIComponent(accountId)}/settings`;
  const {data, error, isLoading, mutate} = useSWR<{success: true; data: ChannelSettingsDto}>(load ? path : null, {revalidateOnFocus: false});
  type Saved = {success: true; data: SocialChannelDto};

  return {
    settings: data?.data,
    error,
    isLoading,
    mutate,
    save: (input: ChannelSettingsInput) => network.fetch<Saved, ZodType<ChannelSettingsInput>>('PUT', path, input),
    generate: (mode: 'goal' | 'recommended', goal?: number) =>
      network.fetch<Saved, ZodType<{mode: string; goal?: number}>>('POST', `${path}/generate`, {mode, ...(goal !== undefined && {goal})}),
    copy: (from: string) => network.fetch<Saved, ZodType<{from: string}>>('POST', `${path}/copy`, {from}),
  };
}
