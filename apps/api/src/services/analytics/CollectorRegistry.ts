/**
 * Which channels have result collectors (stage 6, plan §4.1). One factory per network and role; eligibility comes from the
 * adapter's `capabilityScopes.insights`, and Telegram stays out as in TryPost (`isIncludedInAnalytics`, `INV-M 1.3`).
 * The blocks D2 to D4 register the factories; this file only holds the contract.
 */
import type {SocialPlatform} from '@plunk/types';

import type {SocialAdapter} from '../social/SocialAdapter.js';

export const COLLECTOR_ROLES = ['followers', 'publications', 'metrics'] as const;
export type CollectorRole = (typeof COLLECTOR_ROLES)[number];

export interface CollectorAccount {
  id: string;
  workspaceId: string;
  platform: string;
  platformUserId: string;
  scopes: readonly string[];
  /** Instagram only: which login the connection used (`UNIFIED` is Facebook Login). */
  metaLogin?: string | null;
  /** The channel's own meta (a Telegram chat id, a YouTube uploads playlist...). */
  meta?: unknown;
}

export type CollectorFactory<T> = (account: CollectorAccount) => T;

const EXCLUDED_NETWORKS: readonly string[] = ['telegram'];

const factories = new Map<string, CollectorFactory<unknown>>();
const key = (role: CollectorRole, platform: string) => `${role}:${platform.toLowerCase()}`;

export function isIncludedInAnalytics(platform: string): boolean {
  return !EXCLUDED_NETWORKS.includes(platform.toLowerCase());
}

/** The channel was granted the insights permission and its network has results (Telegram does not). */
export function isEligibleForResults(adapter: Pick<SocialAdapter, 'platform' | 'capabilityScopes'>, scopes: readonly string[]): boolean {
  const scope = adapter.capabilityScopes?.insights;
  return isIncludedInAnalytics(adapter.platform) && scope !== undefined && scopes.includes(scope);
}

export function registerCollector<T>(role: CollectorRole, platform: SocialPlatform | string, factory: CollectorFactory<T>): void {
  factories.set(key(role, platform), factory as CollectorFactory<unknown>);
}

/** The collector of a role for the account's network, or null when none is registered. */
export function collectorFor<T>(role: CollectorRole, account: CollectorAccount): T | null {
  if (!isIncludedInAnalytics(account.platform)) return null;
  const factory = factories.get(key(role, account.platform));
  return factory ? (factory(account) as T) : null;
}

export function clearCollectors(): void {
  factories.clear();
}
