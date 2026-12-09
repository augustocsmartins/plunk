/**
 * How often results are refreshed (TryPost `SyncCadence`, `INV-M 1.5`): each post is read for 30 days, the first read an hour after
 * it goes out; a deferred read lands on the next of five daily windows; sync pages back off on a fixed ladder.
 */
export const METRICS_WINDOW_DAYS = 30;
export const FIRST_READ_DELAY_MINUTES = 60;
export const MAX_METRIC_FAILURES = 3;
/** UTC hours of the windows a deferred read waits for (`06, 10, 14, 18, 22`). */
export const RETRY_WINDOW_HOURS = [6, 10, 14, 18, 22] as const;
/** Backoff of a failed sync page, in seconds (`AbstractPublicationSync:73-76`). */
export const SYNC_BACKOFF_SECONDS = [300, 3600, 7200, 10_800, 14_400] as const;
export const backoffLadder = (): number[] => [...SYNC_BACKOFF_SECONDS];
export const MAX_SYNC_RESCHEDULES = SYNC_BACKOFF_SECONDS.length;
export const BACKFILL_DAYS = 365;
/** A backfill left pending this long is resumed (`DispatchPublicationDiscovery:29`). */
export const STUCK_BACKFILL_HOURS = 2;
export const STORY_LIFETIME_HOURS = 24;

const DAY = 86_400_000;
export const startOfUtcDay = (date: Date): Date => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
export const endOfUtcDay = (date: Date): Date => new Date(startOfUtcDay(date).getTime() + DAY - 1);

/** The oldest publish time still inside the metrics window on that day. */
export const metricsWindowStart = (on: Date): Date => startOfUtcDay(new Date(on.getTime() - METRICS_WINDOW_DAYS * DAY));

/** `max(published + 60 min, now)`: a post just published has nothing to measure yet. */
export const firstReadAt = (publishedAt: Date, now: Date): Date => new Date(Math.max(publishedAt.getTime() + FIRST_READ_DELAY_MINUTES * 60_000, now.getTime()));

/**
 * The next window of the observation day after `now`, or null when none is left (the read ends for the day). A provider `retryAt`
 * later than the window wins, but never beyond the end of the day. Stories wait 30 minutes and never pass published + 24 h.
 */
export function nextReadWindow(now: Date, observationDay: Date, options: {retryAt?: Date | null; story?: {publishedAt: Date}} = {}): Date | null {
  const dayStart = startOfUtcDay(observationDay);
  const dayEnd = endOfUtcDay(observationDay);
  const ceiling = options.story ? new Date(Math.min(dayEnd.getTime(), options.story.publishedAt.getTime() + STORY_LIFETIME_HOURS * 3_600_000)) : dayEnd;
  let target: Date;
  if (options.story) target = new Date(now.getTime() + 30 * 60_000);
  else {
    const window = RETRY_WINDOW_HOURS.map(hour => new Date(dayStart.getTime() + hour * 3_600_000)).find(at => at > now);
    if (!window) return null;
    target = window;
  }
  if (options.retryAt && options.retryAt > target) target = options.retryAt;
  return target > ceiling ? null : target;
}

/** Seconds a sync page waits after its n-th transient failure (0-based); a provider `retryAt` wins when later, capped at the day's end. */
export function syncBackoff(attempt: number, now: Date, retryAt?: Date | null): number {
  const base = SYNC_BACKOFF_SECONDS[Math.min(attempt, SYNC_BACKOFF_SECONDS.length - 1)]!;
  if (!retryAt) return base;
  const capped = Math.min(retryAt.getTime(), endOfUtcDay(now).getTime());
  return Math.max(base, Math.ceil((capped - now.getTime()) / 1000));
}

/** The cron `0 *\/N * * *` of the discovery, N limited to 1..24 (`DiscoverySchedule`). */
export const discoveryCron = (hours: number): string => `0 */${Math.min(24, Math.max(1, Math.trunc(hours)))} * * *`;
