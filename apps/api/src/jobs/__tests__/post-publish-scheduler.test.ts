import {randomUUID} from 'node:crypto';

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {startPublish} from '../../services/publishing/PostPublishQueue.js';
import {UNIQUE_ATTEMPT_OFFSET} from '../../services/publishing/PublishCheckpoint.js';
import {setSettledNotifier} from '../../services/publishing/PublicationState.js';
import {
  claimDueScheduledPosts,
  PUBLISHING_TIMED_OUT_MESSAGE,
  recoverStuckPosts,
  releaseDueLimitRetries,
  STUCK_AFTER_MS,
  type SweepDeps,
  syncPostPublishSchedulers,
} from '../post-publish-scheduler.js';

const prisma = getPrismaClient();
const HOUR = 3_600_000;
let workspaceId: string;
let accountId: string;

const deps = (start = vi.fn(async () => undefined), enqueueRetry = vi.fn(async () => undefined)): SweepDeps & {start: typeof start; enqueueRetry: typeof enqueueRetry} => ({now: () => new Date(), start, enqueueRetry});

async function post(data: Record<string, unknown> = {}) {
  return prisma.post.create({
    data: {workspaceId, socialAccountId: accountId, platform: 'INSTAGRAM', contentType: 'instagram_feed', content: 'x', status: 'scheduled', scheduledAt: new Date(Date.now() - 1000), media: [], meta: {}, ...data} as never,
  });
}
const reload = (id: string) => prisma.post.findUniqueOrThrow({where: {id}});

beforeEach(async () => {
  const {workspace} = await factories.createUserWithWorkspace();
  workspaceId = workspace.id;
  accountId = (await prisma.socialAccount.create({data: {workspaceId, platform: 'INSTAGRAM', platformUserId: `ig-${randomUUID()}`, accessToken: 'enc'}})).id;
  setSettledNotifier(() => undefined);
});

afterEach(() => vi.useRealTimers());

// Ported from TryPost: tests/Feature/Jobs/PublishPostTest.php and the scheduler/recovery cases of PublishLimitRetryTest.php.
describe('the minute sweep of scheduled posts', () => {
  it('claims a due scheduled post, marks it publishing and hands it to the publisher', async () => {
    const due = await post();
    const d = deps();
    expect(await claimDueScheduledPosts(d)).toBeGreaterThanOrEqual(1);
    expect(d.start).toHaveBeenCalledWith(due.id);
    expect((await reload(due.id)).status).toBe('publishing');
  });

  it('leaves a post that is not due, a draft and a post already publishing alone', async () => {
    const later = await post({scheduledAt: new Date(Date.now() + HOUR)});
    const draft = await post({status: 'draft'});
    const busy = await post({status: 'publishing'});
    const d = deps();
    await claimDueScheduledPosts(d);
    for (const id of [later.id, draft.id, busy.id]) expect(d.start).not.toHaveBeenCalledWith(id);
    expect((await reload(later.id)).status).toBe('scheduled');
  });

  it('starts a post once even when two sweeps race for it', async () => {
    const due = await post();
    const a = deps();
    const b = deps();
    await Promise.all([claimDueScheduledPosts(a), claimDueScheduledPosts(b)]);
    const starts = [...a.start.mock.calls, ...b.start.mock.calls].filter(([id]) => id === due.id);
    expect(starts).toHaveLength(1);
  });

  it('keeps sweeping after one post cannot be started', async () => {
    const first = await post({scheduledAt: new Date(Date.now() - 2000)});
    const second = await post({scheduledAt: new Date(Date.now() - 1000)});
    const start = vi.fn(async (id: string) => {
      if (id === first.id) throw new Error('queue down');
    });
    await claimDueScheduledPosts(deps(start));
    expect(start).toHaveBeenCalledWith(second.id);
  });
});

describe('starting a publish (PublishPost)', () => {
  it('marks the post publishing and queues exactly one publish for its channel', async () => {
    const due = await post();
    const enqueue = vi.fn(async () => undefined);
    await startPublish(due.id, enqueue);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(due.id);
    expect((await reload(due.id)).status).toBe('publishing');
  });

  it('sends nothing to a network for a post without a channel and fails it right away', async () => {
    const orphan = await post({socialAccountId: null, status: 'publishing'});
    const enqueue = vi.fn(async () => undefined);
    await startPublish(orphan.id, enqueue);
    expect(enqueue).not.toHaveBeenCalled();
    expect(await reload(orphan.id)).toMatchObject({status: 'failed', publishStatus: 'failed', errorMessage: 'Choose a channel before scheduling or publishing this post.'});
  });

  it('leaves the post open while the publication is unfinished when the queue refuses it', async () => {
    const due = await post({status: 'publishing'});
    await startPublish(due.id, async () => { throw new Error('redis down'); });
    expect((await reload(due.id)).status).toBe('publishing');
  });

  it('settles the post when the queue refuses it but its publication already finished', async () => {
    const done = await post({status: 'publishing', publishStatus: 'published', publishedAt: new Date()});
    await startPublish(done.id, async () => { throw new Error('redis down'); });
    expect((await reload(done.id)).status).toBe('published');
  });
});

describe('limit retries survive a worker restart', () => {
  it('dispatches a due retry once from the database, under the scheduler attempt number', async () => {
    const waiting = await post({status: 'publishing', publishStatus: 'retrying', retryAt: new Date(Date.now() - 1000), errorContext: {limit_retries: 2}});
    const a = deps();
    const b = deps();
    await Promise.all([releaseDueLimitRetries(a), releaseDueLimitRetries(b)]);
    const calls = [...a.enqueueRetry.mock.calls, ...b.enqueueRetry.mock.calls].filter(([id]) => id === waiting.id);
    expect(calls).toEqual([[waiting.id, 1002]]);
    expect((await reload(waiting.id)).retryAt).toBeNull();
  });

  it('does not release a retry that is not due, and never collides with outage attempts', async () => {
    const later = await post({status: 'publishing', publishStatus: 'retrying', retryAt: new Date(Date.now() + HOUR)});
    const d = deps();
    await releaseDueLimitRetries(d);
    expect(d.enqueueRetry).not.toHaveBeenCalledWith(later.id, expect.anything());
    // an outage attempt is retry_count + processing_retry_count: at most 6 + 120
    expect(UNIQUE_ATTEMPT_OFFSET).toBeGreaterThan(6 + 120);
  });
});

describe('recovering stuck posts', () => {
  it('fails a post stuck in publishing for more than an hour as timed out, and settles it', async () => {
    const stuck = await post({status: 'publishing', publishStatus: 'publishing', publicationUpdatedAt: new Date(Date.now() - 2 * HOUR), errorContext: {instagram_workflow: {stage: 'final_container', container_id: 'c'}}});
    await prisma.$executeRaw`UPDATE "posts" SET "updatedAt" = now() - interval '2 hours' WHERE id = ${stuck.id}`;
    expect(await recoverStuckPosts()).toBeGreaterThanOrEqual(1);
    const failed = await reload(stuck.id);
    expect(failed).toMatchObject({status: 'failed', publishStatus: 'failed', errorMessage: PUBLISHING_TIMED_OUT_MESSAGE});
    expect(failed.errorContext).toMatchObject({category: 'timeout', instagram_workflow: {container_id: 'c'}});
  });

  it('says the comment was not confirmed when the stuck post has an unconfirmed comment', async () => {
    const stuck = await post({status: 'publishing', publishStatus: 'publishing', publicationUpdatedAt: new Date(Date.now() - 2 * HOUR), errorContext: {instagram_comment_pending: true, thread_progress: [{hash: 'a', id: 'm'}]}});
    await prisma.$executeRaw`UPDATE "posts" SET "updatedAt" = now() - interval '2 hours' WHERE id = ${stuck.id}`;
    await recoverStuckPosts();
    expect((await reload(stuck.id)).errorMessage).toBe("Instagram didn't confirm the comment. Check the post on Instagram before trying again.");
  });

  it('times a stuck post out when its comment was already checkpointed, instead of asking to check the comment', async () => {
    const stuck = await post({status: 'publishing', publishStatus: 'publishing', publicationUpdatedAt: new Date(Date.now() - 2 * HOUR), errorContext: {instagram_comment_pending: true, thread_progress: [{hash: 'a', id: 'm'}, {hash: 'b', id: 'c'}]}});
    await prisma.$executeRaw`UPDATE "posts" SET "updatedAt" = now() - interval '2 hours' WHERE id = ${stuck.id}`;
    await recoverStuckPosts();
    expect((await reload(stuck.id)).errorMessage).toBe(PUBLISHING_TIMED_OUT_MESSAGE);
  });

  it('never fails a target waiting for a limit, nor one whose delayed retry keeps a fresh clock', async () => {
    const waiting = await post({status: 'publishing', publishStatus: 'retrying', retryAt: new Date(Date.now() + HOUR), publicationUpdatedAt: new Date(Date.now() - 3 * HOUR)});
    const live = await post({status: 'publishing', publishStatus: 'retrying', publicationUpdatedAt: new Date()});
    await prisma.$executeRaw`UPDATE "posts" SET "updatedAt" = now() - interval '3 hours' WHERE id IN (${waiting.id}, ${live.id})`;
    await recoverStuckPosts();
    expect((await reload(waiting.id)).publishStatus).toBe('retrying');
    expect((await reload(live.id)).publishStatus).toBe('retrying');
    expect((await reload(live.id)).status).toBe('publishing');
  });

  it('times out a claimed retry whose worker died, after an hour', async () => {
    const claimed = await post({status: 'publishing', publishStatus: 'retrying', retryAt: null, publicationUpdatedAt: new Date(Date.now() - 2 * HOUR), errorContext: {limit_retries: 1}});
    await prisma.$executeRaw`UPDATE "posts" SET "updatedAt" = now() - interval '2 hours' WHERE id = ${claimed.id}`;
    await recoverStuckPosts();
    expect(await reload(claimed.id)).toMatchObject({publishStatus: 'failed', status: 'failed'});
  });

  it('leaves a post that has been publishing for less than an hour', async () => {
    const fresh = await post({status: 'publishing', publishStatus: 'publishing', publicationUpdatedAt: new Date()});
    await recoverStuckPosts();
    expect((await reload(fresh.id)).publishStatus).toBe('publishing');
  });

  it('uses the same one hour as TryPost (`now()->subHour()`): 59 minutes is left alone, exactly an hour and more is failed', async () => {
    const now = new Date('2030-03-10T12:00:00Z');
    const aged = async (minutes: number) => {
      const at = new Date(now.getTime() - minutes * 60_000);
      const created = await post({status: 'publishing', publishStatus: 'publishing', publicationUpdatedAt: at});
      await prisma.$executeRaw`UPDATE "posts" SET "updatedAt" = ${at} WHERE id = ${created.id}`;
      return created.id;
    };
    const [young, boundary, old] = [await aged(59), await aged(60), await aged(61)];
    expect(STUCK_AFTER_MS).toBe(3_600_000);
    await recoverStuckPosts(now);
    expect((await reload(young!)).publishStatus).toBe('publishing');
    expect((await reload(boundary!)).publishStatus).toBe('failed');
    expect((await reload(old!)).publishStatus).toBe('failed');
  });

  it('settles a post whose publication finished but whose status never moved', async () => {
    const done = await post({status: 'publishing', publishStatus: 'published', publishedAt: new Date()});
    await prisma.$executeRaw`UPDATE "posts" SET "updatedAt" = now() - interval '2 hours' WHERE id = ${done.id}`;
    await recoverStuckPosts();
    expect((await reload(done.id)).status).toBe('published');
  });
});

describe('scheduler registration', () => {
  it('registers the minute sweep, the 30 minute recovery, the 15 minute connection check and the 15 minute TikTok video id sweep under fixed ids, and removes them when disabled', async () => {
    const queue = {upsertJobScheduler: vi.fn(async () => undefined), removeJobScheduler: vi.fn(async () => true)};
    await syncPostPublishSchedulers(queue as never, true);
    expect(queue.upsertJobScheduler.mock.calls.map(call => [call[0], (call[1] as {every: number}).every])).toEqual([['post-publish-sweep', 60_000], ['post-publish-recover', 1_800_000], ['post-upcoming-connections', 900_000], ['tiktok-video-id-sweep', 900_000]]);
    await syncPostPublishSchedulers(queue as never, false);
    expect(queue.removeJobScheduler.mock.calls.map(call => call[0])).toEqual(['post-publish-sweep', 'post-publish-recover', 'post-upcoming-connections', 'tiktok-video-id-sweep']);
  });
});
