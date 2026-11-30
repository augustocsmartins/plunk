import {type Job, Queue, Worker} from 'bullmq';
import type {RedisOptions} from 'ioredis';
import signale from 'signale';

import {REDIS_URL} from '../app/constants.js';
import {loadInstagramConfig} from '../app/instagramConfig.js';
import {prisma} from '../database/prisma.js';
import {
  INSTAGRAM_RECONCILIATION_EVERY_MS,
  reconcileInstagramComments,
} from '../services/social/InstagramCommentReconciler.js';
import {bindInstagramNextReels, type InstagramReconciliationScope} from '../services/social/InstagramNextReelService.js';
import {parseRedisUrl} from '../utils/redis.js';

export {INSTAGRAM_RECONCILIATION_EVERY_MS};
export const INSTAGRAM_RECONCILIATION_QUEUE = 'instagram-reconciliation';
export const INSTAGRAM_RECONCILIATION_SWEEP_JOB = 'sweep';
export const INSTAGRAM_RECONCILIATION_SCHEDULER_ID = 'instagram-reconciliation-sweep';
const ACCOUNT_JOB = 'account';
const ACCOUNT_BATCH_SIZE = 100;
const JOB_OPTIONS = {attempts: 1, removeOnComplete: 100, removeOnFail: 200} as const;

type Producer = Pick<Queue, 'addBulk'>;

export async function runInstagramReconciliation(scope: InstagramReconciliationScope, now = new Date()) {
  let bound = 0;
  try {
    bound = await bindInstagramNextReels(scope);
  } catch (error) {
    // The next tick retries binding. Existing POST and ANY scopes can still be scanned.
    signale.warn('[INSTAGRAM-RECONCILIATION] Reel lookup failed:', error instanceof Error ? error.name : 'unknown');
  }
  return {bound, admitted: await reconcileInstagramComments(scope, now)};
}

async function scheduleAccounts(queue: Producer, tick: string): Promise<number> {
  if (!loadInstagramConfig()) return 0;
  let after: string | undefined;
  let queued = 0;
  for (;;) {
    const channels = await prisma.instagramAutomationChannel.findMany({
      where: {
        mode: {in: ['ACTIVE', 'SHADOW']}, socialAccountId: {not: null}, workspaceId: {not: null},
        ...(after ? {platformUserId: {gt: after}} : {}),
      },
      orderBy: {platformUserId: 'asc'},
      take: ACCOUNT_BATCH_SIZE,
      select: {id: true, platformUserId: true, socialAccountId: true, workspaceId: true, epoch: true},
    });
    if (!channels.length) return queued;
    after = channels[channels.length - 1]!.platformUserId;
    await queue.addBulk(channels.map(channel => ({
      name: ACCOUNT_JOB,
      data: {
        platformUserId: channel.platformUserId, socialAccountId: channel.socialAccountId!,
        workspaceId: channel.workspaceId!, ownerEpoch: channel.epoch,
      } satisfies InstagramReconciliationScope,
      opts: {...JOB_OPTIONS, jobId: `account-${channel.id}-${tick}`},
    })));
    queued += channels.length;
  }
}

export async function processInstagramReconciliationJob(
  job: Pick<Job, 'name' | 'timestamp' | 'data'>,
  queue: Producer,
) {
  if (job.name === ACCOUNT_JOB) return runInstagramReconciliation(job.data as InstagramReconciliationScope);
  if (job.name === INSTAGRAM_RECONCILIATION_SWEEP_JOB) return {queued: await scheduleAccounts(queue, String(job.timestamp))};
  throw new Error(`Unknown Instagram reconciliation job: ${job.name}`);
}

function connection(): RedisOptions {
  return {maxRetriesPerRequest: null, enableReadyCheck: false, ...parseRedisUrl(REDIS_URL)};
}

export function createInstagramReconciliationQueue(): Queue {
  return new Queue(INSTAGRAM_RECONCILIATION_QUEUE, {connection: connection(), defaultJobOptions: JOB_OPTIONS});
}

export function createInstagramReconciliationWorker(queue: Producer): Worker {
  const worker = new Worker(INSTAGRAM_RECONCILIATION_QUEUE, job => processInstagramReconciliationJob(job, queue), {
    connection: connection(),
    concurrency: 4,
  });
  worker.on('failed', (job, err) => signale.error('[INSTAGRAM-RECONCILIATION] Job failed:', job?.name, err.name));
  worker.on('error', err => signale.error('[INSTAGRAM-RECONCILIATION] Worker error:', err.name));
  return worker;
}
