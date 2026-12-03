/**
 * The vocabulary of results (TryPost `MetricValue`, `MetricKey`, `EngagementRate`, `MetricComparison`; `INV-M 2-5`). Pure: no I/O.
 * Metrics are accumulated since publication (`lifetime`) and stored once per publication per day.
 */

export type MetricUnit = 'count' | 'milliseconds' | 'percent';
export type MetricTimeBasis = 'lifetime' | 'range' | 'rolling_90_days' | 'snapshot';
export type MetricPrecision = 'exact' | 'approximate' | 'estimated' | 'experimental';
export type MetricAvailability = 'available' | 'unsupported' | 'unavailable' | 'delayed' | 'privacy_limited';
export type ExposureKind = 'reach' | 'impressions' | 'views';

export interface MetricValue {
  value: number | null;
  unit: MetricUnit;
  timeBasis: MetricTimeBasis;
  precision: MetricPrecision;
  availability: MetricAvailability;
  providerMetric: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
}

export type MetricMap = Record<string, MetricValue>;

/** `MetricValue` of a measured count; `multiplier` turns a provider unit into ours (minutes to milliseconds). */
export function metricValue(raw: unknown, providerMetric: string | null, options: {unit?: MetricUnit; timeBasis?: MetricTimeBasis; multiplier?: number; precision?: MetricPrecision} = {}): MetricValue | null {
  const number = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof number !== 'number' || !Number.isFinite(number)) return null;
  const unit = options.unit ?? 'count';
  const scaled = number * (options.multiplier ?? 1);
  return {
    value: unit === 'count' || unit === 'milliseconds' ? Math.round(scaled) : scaled,
    unit,
    timeBasis: options.timeBasis ?? 'lifetime',
    precision: options.precision ?? 'exact',
    availability: 'available',
    providerMetric,
  };
}

/** Sets `map[key]` when the raw value is a number; a missing value leaves the key out (it is never a measured zero). */
export function put(map: MetricMap, key: string, raw: unknown, providerMetric: string | null, options?: Parameters<typeof metricValue>[2]): void {
  const value = metricValue(raw, providerMetric, options);
  if (value) map[key] = value;
}

const isAvailable = (value: MetricValue | undefined): value is MetricValue & {value: number} => value?.availability === 'available' && typeof value.value === 'number';
export const valueOf = (map: MetricMap | null | undefined, key: string): number | null => {
  const found = map?.[key];
  return isAvailable(found) ? found.value : null;
};

/** What the engagement is derived from when the network did not report it (`AbstractPublicationMetricsCollector:269-311`). */
const INTERACTIONS = ['reactions', 'comments', 'shares', 'saves', 'quotes', 'bookmarks', 'clicks', 'link_clicks', 'pin_clicks', 'outbound_clicks'] as const;

/** Adds `engagements`: the reported one, else `total_interactions`, else the sum of the interactions present. */
export function withEngagements(map: MetricMap): MetricMap {
  if (isAvailable(map.engagements)) return map;
  const total = map.total_interactions;
  if (isAvailable(total)) return {...map, engagements: {...total, providerMetric: total.providerMetric}};
  const present = INTERACTIONS.map(key => valueOf(map, key)).filter((v): v is number => v !== null);
  if (present.length === 0) return map;
  return {...map, engagements: {value: present.reduce((sum, v) => sum + v, 0), unit: 'count', timeBasis: 'lifetime', precision: 'exact', availability: 'available', providerMetric: 'derived_interactions'}};
}

/** The first available of reach, impressions, views (`WritePublicationDailySnapshot:187-202`). */
export function exposureOf(map: MetricMap): {kind: ExposureKind; count: number} | null {
  for (const kind of ['reach', 'impressions', 'views'] as const) {
    const value = valueOf(map, kind);
    if (value !== null) return {kind, count: value};
  }
  return null;
}

/** `EngagementRate`: percent with 2 decimals; null without engagement or with no exposure. */
export function engagementRate(engagement: number | null | undefined, exposure: number | null | undefined): number | null {
  if (engagement === null || engagement === undefined || exposure === null || exposure === undefined || exposure <= 0) return null;
  return Math.round((engagement / exposure) * 10000) / 100;
}

/** `MetricComparison`: change in percent against the earlier period; null when either is missing or the earlier is 0. */
export function metricChange(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (current === null || current === undefined || previous === null || previous === undefined || previous === 0) return null;
  return Math.round(((current - previous) / previous) * 10000) / 100;
}

/** The columns a snapshot projects out of its metrics JSON, set only for available numeric values. */
export interface ProjectedColumns {
  reactionsCount: bigint | null;
  commentsCount: bigint | null;
  sharesCount: bigint | null;
  savesCount: bigint | null;
  viewsCount: bigint | null;
  impressionsCount: bigint | null;
  reachCount: bigint | null;
  engagementCount: bigint | null;
  exposureCount: bigint | null;
  exposureKind: ExposureKind | null;
  watchTimeMilliseconds: bigint | null;
  averageWatchTimeMilliseconds: bigint | null;
}

const big = (map: MetricMap, key: string): bigint | null => {
  const value = valueOf(map, key);
  return value === null ? null : BigInt(Math.round(value));
};

export function projectColumns(map: MetricMap): ProjectedColumns {
  const exposure = exposureOf(map);
  return {
    reactionsCount: big(map, 'reactions'),
    commentsCount: big(map, 'comments'),
    sharesCount: big(map, 'shares'),
    savesCount: big(map, 'saves'),
    viewsCount: big(map, 'views'),
    impressionsCount: big(map, 'impressions'),
    reachCount: big(map, 'reach'),
    engagementCount: big(map, 'engagements'),
    exposureCount: exposure ? BigInt(exposure.count) : null,
    exposureKind: exposure?.kind ?? null,
    watchTimeMilliseconds: big(map, 'watch_time_milliseconds'),
    averageWatchTimeMilliseconds: big(map, 'average_watch_time_milliseconds'),
  };
}

/**
 * Same-day merge (`WritePublicationDailySnapshot:128-157`): a reading never erases a measured value, and a lifetime count never
 * goes down within the day (a partial read must not undo a fuller one). Keys only one side has are kept.
 */
export function mergeMetrics(existing: MetricMap | null | undefined, incoming: MetricMap): MetricMap {
  const merged: MetricMap = {...(existing ?? {})};
  for (const [key, next] of Object.entries(incoming)) {
    const current = merged[key];
    if (!current || !isAvailable(current)) {
      merged[key] = next;
      continue;
    }
    if (!isAvailable(next)) continue;
    const countsDown = current.unit === 'count' && current.timeBasis === 'lifetime' && next.unit === 'count' && next.timeBasis === 'lifetime' && next.value < current.value;
    if (!countsDown) merged[key] = next;
  }
  return merged;
}

/** Networks that call `shares` "reposts" in the interface (`publicationMetrics.ts:6-22`); of ours only Threads. */
export const SHARES_ARE_REPOSTS: readonly string[] = ['THREADS'];
