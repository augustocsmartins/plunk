import type {NextFunction, Request, Response} from 'express';
import signale from 'signale';

import {
  RATE_LIMIT_CONTACTS_BURST,
  RATE_LIMIT_CONTACTS_PER_SECOND,
  RATE_LIMIT_ENABLED,
  RATE_LIMIT_MEDIA_UPLOADS_PER_MINUTE,
  RATE_LIMIT_SEND_BURST,
  RATE_LIMIT_SEND_PER_SECOND,
  RATE_LIMIT_TRACK_BURST,
  RATE_LIMIT_TRACK_PER_SECOND,
} from '../app/constants.js';
import {redis} from '../database/redis.js';
import {RateLimitError} from '../exceptions/index.js';
import {Keys} from '../services/keys.js';
import {mediaSourceSettings} from '../services/media/sources/MediaSources.js';

/**
 * A named request budget. Each bucket is tracked separately per workspace, so a
 * workspace saturating its contact-sync budget can still send transactional email.
 */
export interface RateLimitBucket {
  /** Identifies the bucket in Redis. Two routes sharing a name share a budget. */
  name: string;
  /** Sustained requests per second. `0` disables the bucket entirely. */
  refillPerSecond: number;
  /**
   * Maximum tokens held at once — how large a burst is absorbed before throttling.
   * Real-time sync integrations are bursty by nature (a backlog drains all at once,
   * then the stream idles), so this is deliberately larger than the sustained rate.
   */
  burst: number;
  /**
   * Resolves the workspace to charge when the route authenticates by session (JWT) and therefore has no
   * `res.locals.auth.workspaceId`; defaults to that value.
   */
  workspaceOf?: (req: Request, res: Response) => string | undefined;
}

/**
 * Token bucket, evaluated atomically so concurrent requests from the same workspace
 * can't each read a stale token count and collectively overspend the budget.
 *
 * The clock comes from `TIME` rather than the caller, because every API instance
 * shares these buckets and their wall clocks don't agree to the millisecond. Redis
 * has replicated script *effects* rather than the script itself since Redis 5, so
 * reading a non-deterministic value here is safe.
 *
 * Returns [allowed, tokensRemaining, retryAfterMs]. Redis truncates Lua numbers to
 * integers on the way out, so each value is rounded explicitly in the direction that
 * errs toward the caller waiting slightly too long rather than retrying too early.
 */
const TOKEN_BUCKET_SCRIPT = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill = tonumber(ARGV[2])

local time = redis.call('TIME')
local now = tonumber(time[1]) + (tonumber(time[2]) / 1000000)

local stored = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(stored[1])
local ts = tonumber(stored[2])

if tokens == nil or ts == nil then
  tokens = capacity
  ts = now
end

-- A clock that moved backwards must not mint tokens.
tokens = math.min(capacity, tokens + math.max(0, now - ts) * refill)

local allowed = 0
local retryAfterMs = 0

if tokens >= 1 then
  allowed = 1
  tokens = tokens - 1
else
  retryAfterMs = math.ceil(((1 - tokens) / refill) * 1000)
end

redis.call('HSET', key, 'tokens', tokens, 'ts', now)

-- Expire once a bucket could only have refilled to full anyway: recreating it from
-- scratch then yields the same answer, so idle workspaces cost no memory.
redis.call('EXPIRE', key, math.ceil(capacity / refill) + 60)

return {allowed, math.floor(tokens), retryAfterMs}
`;

interface TokenBucketCommand {
  rateLimitTokenBucket(key: string, capacity: string, refillPerSecond: string): Promise<[number, number, number]>;
}

redis.defineCommand('rateLimitTokenBucket', {numberOfKeys: 1, lua: TOKEN_BUCKET_SCRIPT});

const client = redis as unknown as TokenBucketCommand;

/**
 * Rejects a workspace's requests to this route once it outruns `bucket`.
 *
 * Must run *after* an auth middleware: the budget is keyed on
 * `res.locals.auth.workspaceId` so limits follow the customer rather than an IP.
 * Sync integrations all arrive from one address, and browser traffic to
 * `/v1/track` arrives from thousands that are shared by NAT — in both cases the
 * IP is the wrong unit. A request with no resolved workspace is passed through,
 * since auth has already refused anything that shouldn't reach the handler.
 *
 * If Redis is unreachable the request is allowed. A limiter that converts a Redis
 * blip into an ingestion outage causes more damage than the abuse it prevents.
 */
export const rateLimit = (bucket: RateLimitBucket) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!RATE_LIMIT_ENABLED || bucket.refillPerSecond <= 0) {
      return next();
    }

    const workspaceId =
      bucket.workspaceOf?.(req, res) ?? (res.locals.auth as {workspaceId?: string} | undefined)?.workspaceId;

    if (!workspaceId) {
      return next();
    }

    let exceeded: RateLimitError | undefined;

    try {
      const [allowed, remaining, retryAfterMs] = await client.rateLimitTokenBucket(
        Keys.RateLimit.bucket(bucket.name, workspaceId),
        String(bucket.burst),
        String(bucket.refillPerSecond),
      );

      // Seconds until the bucket is full again, so a client pacing itself off the
      // headers knows when its whole burst allowance is back rather than just the
      // next single token.
      const resetSeconds = Math.ceil((bucket.burst - remaining) / bucket.refillPerSecond);

      res.set({
        'RateLimit-Limit': String(bucket.burst),
        'RateLimit-Remaining': String(Math.max(0, remaining)),
        'RateLimit-Reset': String(Math.max(0, resetSeconds)),
      });

      if (!allowed) {
        // Never advertise a 0-second wait — that invites an immediate retry that is
        // certain to fail again.
        const retryAfter = Math.max(1, Math.ceil(retryAfterMs / 1000));

        res.set('Retry-After', String(retryAfter));

        exceeded = new RateLimitError(
          `Rate limit exceeded for this endpoint (${bucket.refillPerSecond}/second sustained, ${bucket.burst} burst). Retry in ${retryAfter}s.`,
          retryAfter,
        );
      }
    } catch (error) {
      signale.warn(`[RATE-LIMIT] Redis check failed for bucket "${bucket.name}", allowing request:`, error);
      return next();
    }

    return next(exceeded);
  };
};

/** POST /v1/track */
export const trackRateLimit = rateLimit({
  name: 'track',
  refillPerSecond: RATE_LIMIT_TRACK_PER_SECOND,
  burst: RATE_LIMIT_TRACK_BURST,
});

/** POST /v1/send */
export const sendRateLimit = rateLimit({
  name: 'send',
  refillPerSecond: RATE_LIMIT_SEND_PER_SECOND,
  burst: RATE_LIMIT_SEND_BURST,
});

/**
 * Contact writes. One shared budget across create/update/delete, because a sync
 * integration issues all three against the same upstream change feed — separate
 * budgets would let one runaway sync spend three times the intended allowance.
 */
export const contactWriteRateLimit = rateLimit({
  name: 'contacts:write',
  refillPerSecond: RATE_LIMIT_CONTACTS_PER_SECOND,
  burst: RATE_LIMIT_CONTACTS_BURST,
});

/**
 * Presigned upload requests, charged to the workspace in the path (the route is session-authenticated). The
 * budget is per minute like TryPost's `signed-uploads` limiter: the sustained rate is a sixtieth of it per
 * second and the whole minute can be spent at once.
 */
export const mediaUploadRateLimit = rateLimit({
  name: 'media:uploads',
  refillPerSecond: RATE_LIMIT_MEDIA_UPLOADS_PER_MINUTE / 60,
  burst: RATE_LIMIT_MEDIA_UPLOADS_PER_MINUTE,
  workspaceOf: req => (typeof req.params.workspaceId === 'string' ? req.params.workspaceId : undefined),
});

/**
 * The AI endpoints keep TryPost's `throttle:10,1` (ten requests a minute), charged to the workspace in the path (the model
 * is paid per call). Each endpoint has its own budget, like each TryPost route.
 */
const AI_PER_MINUTE = 10;
const workspaceInPath = (req: Request) => (typeof req.params.workspaceId === 'string' ? req.params.workspaceId : undefined);
const aiBucket = (name: string) => rateLimit({name, refillPerSecond: AI_PER_MINUTE / 60, burst: AI_PER_MINUTE, workspaceOf: workspaceInPath});

export const aiAssistRateLimit = aiBucket('ai:assist');
export const aiAltTextRateLimit = aiBucket('ai:alt-text');
export const aiIdeasRateLimit = aiBucket('ai:ideas');
export const aiMessagingRateLimit = aiBucket('ai:messaging');
export const aiInboxRateLimit = aiBucket('ai:inbox');
export const aiResultsRateLimit = aiBucket('ai:results');
export const aiCaptionRateLimit = aiBucket('ai:caption');

/**
 * The media sources are throttled per user, like TryPost's `giphy`, `unsplash`, `media-imports` and `google-photos-polling`
 * limiters (`user:<id>`): a user keeps their budget across workspaces and a teammate keeps theirs. Starting an import,
 * an Unsplash pick, the Google and Canva sign-ins and the Canva design routes share the `media:imports` budget.
 */
const perUser = (_req: Request, res: Response): string | undefined => {
  const userId = (res.locals.auth as {userId?: string} | undefined)?.userId;
  return userId ? `user:${userId}` : undefined;
};
const perMinuteBucket = (name: string, perMinute: number) => rateLimit({name, refillPerSecond: perMinute / 60, burst: perMinute, workspaceOf: perUser});
const sourceLimits = mediaSourceSettings();

export const giphyRateLimit = perMinuteBucket('media:giphy', sourceLimits.giphy.perMinute);
export const unsplashRateLimit = perMinuteBucket('media:unsplash', sourceLimits.unsplash.perMinute);
export const mediaImportRateLimit = perMinuteBucket('media:imports', sourceLimits.importsPerMinute);
export const googlePhotosPollRateLimit = perMinuteBucket('media:google-photos-polling', sourceLimits.googlePhotos.pollsPerMinute);
/** `throttle:60,1` of TryPost's return-claim routes. */
export const mediaReturnRateLimit = perMinuteBucket('media:returns', 60);
