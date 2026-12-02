import type {SocialNetwork} from '@plunk/shared';

export const PUBLISH_NETWORKS: readonly SocialNetwork[] = ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM'];

/** The network a channel publishes to, from its stored platform (the column is not normalized in older rows); null when no network claims it. */
export const networkOf = (platform: string): SocialNetwork | null => {
  const upper = platform.toUpperCase();
  return (PUBLISH_NETWORKS as readonly string[]).includes(upper) ? (upper as SocialNetwork) : null;
};
