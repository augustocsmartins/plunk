/**
 * Failures of a result read, in the categories TryPost's collectors raise (`AnalyticsCollectionException`, `MetaAnalyticsResponse`;
 * `INV-M 1.8`). The jobs decide from the category alone: retry later, record and stop, or end the sync.
 */
import {GraphConnectionError} from '../publishing/GraphClient.js';
import type {GraphResponse} from '../publishing/GraphResponse.js';
import {networkLimitReset} from '../publishing/NetworkLimitReset.js';
import {ChannelPermissions, type GatedFeature, type PermissionSubject} from '../social/ChannelPermissions.js';

export type AnalyticsErrorCategory =
  | 'rate_limited'
  | 'authentication'
  | 'permission'
  | 'transient'
  | 'malformed'
  | 'unsupported'
  | 'delayed'
  | 'invalid_cursor';

/** Categories a job retries later (TryPost `isTransient`). */
export const TRANSIENT_CATEGORIES: readonly AnalyticsErrorCategory[] = ['rate_limited', 'transient'];

export class AnalyticsCollectionError extends Error {
  constructor(
    readonly category: AnalyticsErrorCategory,
    message: string,
    readonly options: {retryAt?: Date | null; gone?: boolean; missingObject?: boolean; deletedOnNetwork?: boolean; status?: number | null} = {},
  ) {
    super(message);
    this.name = 'AnalyticsCollectionError';
  }

  get retryAt(): Date | null {
    return this.options.retryAt ?? null;
  }
  /** The network answered 404/410: the object is gone (confirmed by the collector before it sets `deletedOnNetwork`). */
  get gone(): boolean {
    return this.options.gone ?? false;
  }
  get missingObject(): boolean {
    return this.options.missingObject ?? false;
  }
  get deletedOnNetwork(): boolean {
    return this.options.deletedOnNetwork ?? false;
  }
  get isTransient(): boolean {
    return TRANSIENT_CATEGORIES.includes(this.category);
  }

  static unsupported(platform: string): AnalyticsCollectionError {
    return new AnalyticsCollectionError('unsupported', `${platform} has no results`);
  }

  /** Raises `permission` before any request when the stored grant lacks a scope of the feature (`unlessPermitted`). */
  static unlessPermitted(subject: PermissionSubject, feature: GatedFeature): void {
    if (!ChannelPermissions.permits(subject, feature)) {
      throw new AnalyticsCollectionError('permission', `The channel did not grant the ${feature.replace(/_/g, ' ')} permission`);
    }
  }
}

const META_RATE = new Set([4, 17, 32, 80001, 80002]);
const META_PERMISSION = new Set([10, 200]);
const META_TRANSIENT = new Set([1, 2]);

interface MetaError {
  code?: number;
  error_subcode?: number;
  message?: string;
}

const metaError = (response: GraphResponse): MetaError => {
  const error = response.get('error');
  return error !== null && typeof error === 'object' ? (error as MetaError) : {};
};

export const graphCode = (response: GraphResponse): number | null => (typeof metaError(response).code === 'number' ? metaError(response).code! : null);

/** Meta (Graph): the Graph code decides even on HTTP 400, then the status (`MetaAnalyticsResponse:18-34`). */
export function metaFailure(response: GraphResponse, label = 'Meta'): AnalyticsCollectionError {
  const {code, error_subcode: subcode, message} = metaError(response);
  const text = `${label} answered ${response.status}${message ? `: ${message}` : ''}`.slice(0, 300);
  const retryAt = networkLimitReset(response);
  const status = response.status;
  const missingObject = code === 100 && subcode === 33;
  const gone = status === 404 || status === 410;
  if (code !== undefined && META_RATE.has(code)) return new AnalyticsCollectionError('rate_limited', text, {retryAt, status});
  if (code === 190) return new AnalyticsCollectionError('authentication', text, {status});
  if (code !== undefined && META_PERMISSION.has(code)) return new AnalyticsCollectionError('permission', text, {status});
  if (code !== undefined && META_TRANSIENT.has(code)) return new AnalyticsCollectionError('transient', text, {status});
  if (status === 429) return new AnalyticsCollectionError('rate_limited', text, {retryAt, status});
  if (status === 401) return new AnalyticsCollectionError('authentication', text, {status});
  if (status === 403) return new AnalyticsCollectionError('permission', text, {status});
  if (status >= 500 || status === 408) return new AnalyticsCollectionError('transient', text, {status});
  return new AnalyticsCollectionError('malformed', text, {missingObject, gone, status});
}

const GOOGLE_RATE_REASONS = new Set(['quotaExceeded', 'rateLimitExceeded', 'userRateLimitExceeded']);

/** Every other network (`AnalyticsCollectionException:71-90`); YouTube quota reasons are rate limits, not permission failures. */
export function httpFailure(response: GraphResponse, label: string): AnalyticsCollectionError {
  const status = response.status;
  const errors = response.get('error.errors');
  const reasons = Array.isArray(errors) ? errors.map(e => (e as {reason?: string})?.reason) : [];
  const reason = response.get('error.status');
  const text = `${label} answered ${status}`;
  const retryAt = networkLimitReset(response);
  const gone = status === 404 || status === 410;
  if (status === 429 || reasons.some(r => r && GOOGLE_RATE_REASONS.has(r)) || (typeof reason === 'string' && reason === 'RESOURCE_EXHAUSTED')) return new AnalyticsCollectionError('rate_limited', text, {retryAt, status});
  if (status === 401) return new AnalyticsCollectionError('authentication', text, {status});
  if (status === 403) return new AnalyticsCollectionError('permission', text, {status});
  if (status >= 500 || status === 408) return new AnalyticsCollectionError('transient', text, {status});
  return new AnalyticsCollectionError('malformed', text, {gone, status});
}

/** TikTok answers HTTP 200 with `error.code`; `ok` means the envelope reports success (`TikTokPublicationMetricsCollector:26-38`). */
export function tiktokFailure(response: GraphResponse): AnalyticsCollectionError | null {
  const code = response.get('error.code');
  if (typeof code === 'string' && code !== '' && code !== 'ok') {
    const message = `TikTok answered ${code}`;
    if (code === 'rate_limit_exceeded') return new AnalyticsCollectionError('rate_limited', message, {retryAt: networkLimitReset(response)});
    if (code === 'access_token_invalid') return new AnalyticsCollectionError('authentication', message);
    if (code === 'internal_error') return new AnalyticsCollectionError('transient', message);
    return new AnalyticsCollectionError('permission', message);
  }
  return response.failed ? httpFailure(response, 'TikTok') : null;
}

/** A failure of a read as the jobs decide on it: a request that never got an answer is as transient as a 5xx; anything else is a bug. */
export function asCollectionError(error: unknown): AnalyticsCollectionError | null {
  if (error instanceof AnalyticsCollectionError) return error;
  if (error instanceof GraphConnectionError) return new AnalyticsCollectionError('transient', error.message);
  return null;
}
