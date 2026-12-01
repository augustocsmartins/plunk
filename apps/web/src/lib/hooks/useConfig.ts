import type {InstagramLoginMethod} from '@plunk/types';
import useSWR from 'swr';

export interface ConfigResponse {
  environment: string;
  urls: {
    api: string;
    dashboard: string;
    landing: string;
    wiki: string | null;
  };
  features: {
    billing: {enabled: boolean};
    storage: {s3Enabled: boolean; mediaTransformBaseUrl?: string | null; heic?: boolean};
    authProviders: {github: boolean; google: boolean};
    signup: {signupsDisabled: boolean};
    email: {trackingToggleEnabled: boolean};
    ai?: {enabled: boolean};
    sponsor: {enabled: boolean};
    whatsapp: {enabled: boolean};
    socialChannels?: {enabled: boolean; facebookEnabled?: boolean; threadsEnabled?: boolean; tiktokEnabled?: boolean; youtubeEnabled?: boolean; pinterestEnabled?: boolean; telegramEnabled?: boolean; instagramMethods?: InstagramLoginMethod[]};
    smtp: {
      enabled: boolean;
      domain: string | null;
      ports: {secure: number; submission: number} | null;
    };
  };
  aws: {
    sesRegion: string;
    mailFromSubdomain: string;
  };
}

/**
 * Fetch global instance configuration and feature flags.
 *
 * - `data` is undefined while loading, then a ConfigResponse on success.
 * - Errors do not retry by default.
 */
export function useConfig() {
  return useSWR<ConfigResponse>('/config', {shouldRetryOnError: false});
}
