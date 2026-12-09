/**
 * Limits on result reads (TryPost `AnalyticsRateLimits`, `INV-M 1.7`): 30 jobs a minute per account for every network, and TikTok a
 * second, shared limit of 500 a minute for the whole app. Fixed one-minute windows in Redis; `delayMs` says how long a refused job
 * waits. YouTube has no shared guard: its quota errors arrive as `rate_limited`.
 */
import {redis} from '../../database/redis.js';

export const PER_ACCOUNT_PER_MINUTE = 30;
export const TIKTOK_APP_PER_MINUTE = 500;

export interface Limiter {
  /** Counts one use of the key in the current window and returns the count. */
  hit(key: string, windowSeconds: number): Promise<number>;
}

export const redisLimiter: Limiter = {
  async hit(key, windowSeconds) {
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, windowSeconds);
    return count;
  },
};

/** 0 when the read may go; else the milliseconds to the next minute. */
export async function analyticsDelayMs(account: {id: string; platform: string}, now = new Date(), limiter: Limiter = redisLimiter): Promise<number> {
  const minute = Math.floor(now.getTime() / 60_000);
  const toNextMinute = (minute + 1) * 60_000 - now.getTime();
  if ((await limiter.hit(`analytics:rate:account:${account.id}:${minute}`, 90)) > PER_ACCOUNT_PER_MINUTE) return toNextMinute;
  if (account.platform.toUpperCase() === 'TIKTOK' && (await limiter.hit(`analytics:rate:tiktok-app:${minute}`, 90)) > TIKTOK_APP_PER_MINUTE) return toNextMinute;
  return 0;
}
