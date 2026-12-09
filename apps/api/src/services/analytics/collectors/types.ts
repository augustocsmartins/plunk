/**
 * The three roles a network collector plays (plan §4.1, TryPost `Collectors/{Followers,Publications,Metrics}`) and what they
 * exchange. A collector holds the network's endpoints and formulas; the credential and HTTP client come in with the call so a
 * test scripts the provider with a mocked `fetch`.
 */
import type {GraphClient} from '../../publishing/GraphClient.js';
import type {CollectorAccount} from '../CollectorRegistry.js';
import type {MetricMap, MetricPrecision} from '../metrics.js';

export interface CollectorContext {
  client: GraphClient;
  /** The network's API base (Graph host and version, `…/v2`, `…/v5`). */
  baseUrl: string;
  now: Date;
  /** A small cache (the YouTube uploads playlist); defaults to memory. */
  cache?: {get(key: string): Promise<string | null>; set(key: string, value: string, ttlSeconds: number): Promise<void>};
}

export interface FollowerReading {
  /** Null when the network hides the count (a hidden YouTube subscriber total): saved as unavailable, never as zero. */
  followers: number | null;
  precision: MetricPrecision;
  metrics?: MetricMap;
}

export interface FollowerCollector {
  collect(context: CollectorContext): Promise<FollowerReading>;
}

export type PublicationContentType = 'text' | 'image' | 'carousel' | 'video' | 'reel' | 'story' | 'short' | 'link' | 'poll' | 'unknown';

export interface DiscoveredPublication {
  remoteId: string;
  /** Null when the network row had no usable timestamp: the sync ends as provider limited. */
  publishedAt: Date | null;
  contentType: PublicationContentType;
  /** False when the network does not say the type (TikTok, YouTube): a post of ours keeps the type it was published with. */
  contentTypeReported?: boolean;
  providerContentType?: string | null;
  permalink?: string | null;
  excerpt?: string | null;
  previewMetadata?: Record<string, unknown> | null;
  providerMetadata?: Record<string, unknown> | null;
  /** Instagram stories are captured on the first page; they expire after 24 hours. */
  expiresAt?: Date | null;
}

export interface PublicationPage {
  publications: DiscoveredPublication[];
  nextCursor: string | null;
  exhausted: boolean;
  /** Rows the page skipped for lack of a parseable date. */
  undated: number;
  /** The page walked past the cutoff (older rows were omitted). */
  reachedCutoff: boolean;
}

export interface PublicationQuery {
  cursor: string | null;
  /** Posts older than this end the walk (Pinterest ignores it and walks everything). */
  cutoff: Date | null;
  firstPage: boolean;
}

export interface PublicationCollector {
  /** Pinterest cannot stop at the cutoff: its pins are not in date order. */
  readonly canStopAtTarget: boolean;
  page(context: CollectorContext, query: PublicationQuery): Promise<PublicationPage>;
}

export interface MeasuredPublication {
  id: string;
  remoteId: string;
  contentType: string;
  providerContentType?: string | null;
  providerPublishedAt: Date;
  providerMetadata?: unknown;
  /** Other videos of the same channel that still need today's read (YouTube reads up to 50 per call). */
  siblingRemoteIds?: string[];
}

export interface MetricsReading {
  metrics: MetricMap;
  /** Provider data to merge into the publication (a poll's result). */
  providerMetadata?: Record<string, unknown>;
  providerObservedAt?: Date | null;
  /** The public id when the post was tracked by its publish id (TikTok); the job stores it. */
  resolvedRemoteId?: string;
}

export interface MetricsCollector {
  collect(context: CollectorContext, publication: MeasuredPublication, observationDate: string): Promise<MetricsReading>;
}

export type {CollectorAccount};

/** A one-key-at-a-time lookup used by a collector that reads the same value on every page. */
export const memoryCache = (): NonNullable<CollectorContext['cache']> => {
  const store = new Map<string, string>();
  return {get: async key => store.get(key) ?? null, set: async (key, value) => void store.set(key, value)};
};
