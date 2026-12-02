/**
 * The public video id of a TikTok post (TryPost `ResolveTikTokVideoId` and the `social:resolve-tiktok-video-ids` command). TikTok
 * reports a post's video id only once it clears moderation, so a post that went out as its `publish_id` keeps asking: once a minute
 * after the publish, and then from a sweep every fifteen minutes (on every run through the first hour, hourly through the first day,
 * daily after that, for a month). A post only gets one if it is public to everyone (TikTok sends no id for the others). The check
 * runs on the TikTok queue as a named job; it never reschedules itself, the sweep does.
 */
import type {SocialAccount} from '@plunk/db';
import {Prisma} from '@plunk/db';
import type {Job} from 'bullmq';
import signale from 'signale';

import {prisma} from '../database/prisma.js';
import {redis} from '../database/redis.js';
import {MediaTransforms} from '../services/media/MediaTransforms.js';
import {AssignTikTokVideoId, VideoHeldByAnotherPostError} from '../services/posts/AssignTikTokVideoId.js';
import {GraphClient} from '../services/publishing/GraphClient.js';
import {TIKTOK_CREDENTIALS} from '../services/publishing/NetworkCredentials.js';
import type {PublishCredentials} from '../services/publishing/NetworkPublisher.js';
import {sharedPostPublishQueue} from '../services/publishing/PostPublishQueue.js';
import {writePublication} from '../services/publishing/PublicationState.js';
import {PlatformUnavailableError, TokenExpiredError} from '../services/publishing/PublishErrors.js';
import {TikTokPublisher} from '../services/publishing/TikTokPublisher.js';

export const TIKTOK_VIDEO_ID_JOB = 'tiktok-video-id';
export const TIKTOK_VIDEO_ID_SWEEP_JOB = 'tiktok-video-id-sweep';
export const TIKTOK_VIDEO_ID_SWEEP_SCHEDULER_ID = 'tiktok-video-id-sweep';
/** The sweep runs every fifteen minutes. */
export const TIKTOK_VIDEO_ID_SWEEP_EVERY_MS = 15 * 60_000;
/** TikTok moderation usually ends within a minute of the publish, so the publish asks once after that; the sweep covers slower reviews. */
export const FIRST_CHECK_AFTER_SECONDS = 60;
/** A check is unique per post for ten minutes (`$uniqueFor = 600`). */
const UNIQUE_FOR_SECONDS = 600;
/** TikTok has reported a video id weeks after the publish, so the sweep keeps asking for a month, less often as the post gets older. */
export const RESOLVE_WITHIN_DAYS = 30;
export const RECHECK_NEW_POST_AFTER_MINUTES = 10;
export const RECHECK_FIRST_DAY_AFTER_MINUTES = 60;
export const RECHECK_OLDER_POST_AFTER_MINUTES = 1440;
const PUBLIC = 'PUBLIC_TO_EVERYONE';
const MINUTE = 60_000;
const BATCH = 500;
const ACCOUNT_BATCH = 200;

export interface VideoIdPost {
  id: string;
  platform: string | null;
  origin: string;
  publishStatus: string;
  platformPostId: string | null;
  meta: unknown;
  publishedAt?: Date | null;
  lastReconciledAt?: Date | null;
}

const privacyOf = (meta: unknown): unknown => (meta !== null && typeof meta === 'object' && !Array.isArray(meta) ? (meta as Record<string, unknown>).privacy_level : undefined);

/**
 * `Post::awaitsTikTokVideoId`: a published TikTok post of ours whose id is still the Content Posting `publish_id` (not a string of
 * digits). TikTok reports the video id only after moderation and only for a post public to everyone.
 */
export const awaitsTikTokVideoId = (post: VideoIdPost): boolean =>
  post.platform === 'TIKTOK' &&
  post.origin === 'plunk' &&
  post.publishStatus === 'published' &&
  typeof post.platformPostId === 'string' &&
  post.platformPostId !== '' &&
  !/^\d+$/.test(post.platformPostId) &&
  privacyOf(post.meta) === PUBLIC;

/** Whether the sweep asks again for a post now (`ResolveTikTokVideoIds::isDue`). */
export function isDueForVideoId(post: Pick<VideoIdPost, 'publishedAt' | 'lastReconciledAt'>, now = new Date()): boolean {
  if (post.lastReconciledAt === null || post.lastReconciledAt === undefined) return true;
  const publishedAt = post.publishedAt ?? now;
  const recheckAfter = publishedAt > new Date(now.getTime() - 60 * MINUTE) ? RECHECK_NEW_POST_AFTER_MINUTES : publishedAt > new Date(now.getTime() - 1440 * MINUTE) ? RECHECK_FIRST_DAY_AFTER_MINUTES : RECHECK_OLDER_POST_AFTER_MINUTES;
  return post.lastReconciledAt <= new Date(now.getTime() - recheckAfter * MINUTE);
}

// The check -------------------------------------------------------------------------------------------------------------------------

export interface VideoIdCheckPost extends VideoIdPost {
  socialAccount: {status: string} | null;
}

export interface VideoIdDeps {
  loadPost(postId: string): Promise<VideoIdCheckPost | null>;
  /** The video id TikTok reports for the post's publish id, or null (not yet, or TikTok could not be asked). */
  videoId(post: VideoIdCheckPost): Promise<string | null>;
  assign(postId: string, videoId: string): Promise<void>;
  /** Records the check (`last_reconciled_at`), so the sweep spaces its next one. */
  recordCheck(postId: string): Promise<void>;
  /** True the first time a key is seen in a day. */
  firstToday(key: string): Promise<boolean>;
  log: {warn: (message: string, data?: unknown) => void};
}

/** `ResolveTikTokVideoId::handle`. */
export async function resolveTikTokVideoId(postId: string, deps: VideoIdDeps): Promise<void> {
  const post = await deps.loadPost(postId);
  // `deleteWhenMissingModels`: a post deleted while its check waited lets the job end quietly.
  if (post === null || !awaitsTikTokVideoId(post) || post.socialAccount?.status !== 'CONNECTED') return;

  const videoId = await deps.videoId(post);
  await deps.recordCheck(post.id);
  if (videoId === null || videoId.trim() === '') return;

  try {
    await deps.assign(post.id, videoId);
  } catch (error) {
    // A video discovered at the same moment (a unique index) leaves the post for the next check.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return;
    if (!(error instanceof VideoHeldByAnotherPostError)) throw error;
    if (await deps.firstToday(`tiktok-video-id:held-by-another-post:${post.id}`)) {
      deps.log.warn('TikTok reported a video another Plunk post holds; not assigned.', {post_id: post.id, video_id: videoId});
    }
  }
}

/**
 * `TikTokPublisher::publicVideoId` for a post: the credential is resolved first (renewed when it has ended); a token that cannot be
 * renewed or a TikTok that is down is no answer, not an error. Nothing is sent for a post without a channel or a publish id.
 */
export async function readPublicVideoId(
  post: {platformPostId: string | null; socialAccount: unknown | null},
  resolve: (account: SocialAccount) => Promise<PublishCredentials>,
  fetch?: typeof globalThis.fetch,
): Promise<string | null> {
  if (post.socialAccount === null || post.platformPostId === null || post.platformPostId === '') return null;
  let credentials: PublishCredentials;
  try {
    credentials = await resolve(post.socialAccount as SocialAccount);
  } catch (error) {
    if (error instanceof TokenExpiredError || error instanceof PlatformUnavailableError) return null;
    throw error;
  }
  const publisher = new TikTokPublisher({client: new GraphClient(credentials.accessToken, fetch === undefined ? {} : {fetch}), baseUrl: credentials.baseUrl, transforms: new MediaTransforms()});
  return publisher.publicVideoId(post.platformPostId);
}

export function defaultVideoIdDeps(fetch?: typeof globalThis.fetch): VideoIdDeps {
  return {
    loadPost: postId => prisma.post.findUnique({where: {id: postId}, include: {socialAccount: true}}) as Promise<VideoIdCheckPost | null>,
    videoId: post =>
      readPublicVideoId(
        post as VideoIdCheckPost & {socialAccount: unknown},
        async account => {
          const config = TIKTOK_CREDENTIALS.config();
          if (config === null) throw new PlatformUnavailableError('TikTok is not configured');
          return TIKTOK_CREDENTIALS.resolve(account, config);
        },
        fetch,
      ),
    assign: (postId, videoId) => new AssignTikTokVideoId().handle(postId, videoId),
    recordCheck: postId => writePublication(postId, {lastReconciledAt: new Date()}),
    firstToday: async key => (await redis.set(key, '1', 'EX', 86_400, 'NX').catch(() => null)) === 'OK',
    log: {warn: (message, data) => signale.warn(message, data)},
  };
}

// The queue -------------------------------------------------------------------------------------------------------------------------

/** Hands a check to the TikTok queue: unique per post while it waits or has just run. */
export async function enqueueTikTokVideoId(postId: string, delayMs = 0): Promise<void> {
  await sharedPostPublishQueue('TIKTOK').add(TIKTOK_VIDEO_ID_JOB, {postId}, {jobId: `${TIKTOK_VIDEO_ID_JOB}.${postId}`, delay: delayMs, attempts: 1, removeOnComplete: {age: UNIQUE_FOR_SECONDS}, removeOnFail: {age: UNIQUE_FOR_SECONDS}});
}

/** After a publish: the first check runs a minute later (`PublishToSocialPlatform`: only for a public post still on its publish id). */
export const scheduleTikTokVideoIdCheck = (postId: string): Promise<void> => enqueueTikTokVideoId(postId, FIRST_CHECK_AFTER_SECONDS * 1000);

/** The named jobs of the TikTok queue's worker (`NetworkPublisherFactory.jobs`). */
export const tiktokVideoIdJobs = (deps: () => VideoIdDeps = defaultVideoIdDeps): Record<string, (job: Job, token?: string) => Promise<void>> => ({
  [TIKTOK_VIDEO_ID_JOB]: async job => resolveTikTokVideoId((job.data as {postId: string}).postId, deps()),
});

// The sweep -------------------------------------------------------------------------------------------------------------------------

export interface SweepDeps {
  now: () => Date;
  enqueue: (postId: string) => Promise<void>;
}

/**
 * `ResolveTikTokVideoIds::handle`: queues a check for each public post of a connected channel still on its publish id that is due.
 * Walks the connected TikTok channels in batches and each one's posts of the month by its `[socialAccountId, publishStatus, publishedAt]`
 * index, a page of ids at a time, so a workspace with millions of posts is never loaded.
 */
export async function sweepTikTokVideoIds(deps: SweepDeps = {now: () => new Date(), enqueue: postId => enqueueTikTokVideoId(postId)}): Promise<number> {
  const now = deps.now();
  const since = new Date(now.getTime() - RESOLVE_WITHIN_DAYS * 1440 * MINUTE);
  let queued = 0;
  let accountCursor: string | undefined;
  for (;;) {
    const accounts = await prisma.socialAccount.findMany({where: {platform: 'TIKTOK', status: 'CONNECTED'}, select: {id: true}, orderBy: {id: 'asc'}, take: ACCOUNT_BATCH, ...(accountCursor === undefined ? {} : {cursor: {id: accountCursor}, skip: 1})});
    if (accounts.length === 0) break;
    accountCursor = accounts.at(-1)!.id;
    let postCursor: string | undefined;
    for (;;) {
      const posts = await prisma.post.findMany({
        where: {socialAccountId: {in: accounts.map(account => account.id)}, platform: 'TIKTOK', origin: 'plunk', publishStatus: 'published', publishedAt: {gte: since}, meta: {path: ['privacy_level'], equals: PUBLIC}},
        select: {id: true, platform: true, origin: true, publishStatus: true, platformPostId: true, meta: true, publishedAt: true, lastReconciledAt: true},
        orderBy: {id: 'asc'},
        take: BATCH,
        ...(postCursor === undefined ? {} : {cursor: {id: postCursor}, skip: 1}),
      });
      for (const post of posts) {
        if (!awaitsTikTokVideoId(post) || !isDueForVideoId(post, now)) continue;
        await deps.enqueue(post.id);
        queued++;
      }
      if (posts.length < BATCH) break;
      postCursor = posts.at(-1)!.id;
    }
    if (accounts.length < ACCOUNT_BATCH) break;
  }
  return queued;
}
