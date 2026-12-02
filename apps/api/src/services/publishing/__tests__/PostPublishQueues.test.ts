import {randomUUID} from 'node:crypto';

import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {
  createPostControlQueue,
  enqueuePostPublishFor,
  publishJobId,
  sharedPostControlQueue,
  sharedPostPublishQueue,
  startManualRetry,
  startPublish,
} from '../PostPublishQueue.js';
import {PUBLISH_NETWORKS} from '../PublisherRegistry.js';

const prisma = getPrismaClient();
let workspaceId: string;

async function seed(platform: string) {
  const account = await prisma.socialAccount.create({data: {workspaceId, platform, platformUserId: `p-${randomUUID()}`, username: 'u', accessToken: 'enc', scopes: []} as never});
  return prisma.post.create({data: {workspaceId, socialAccountId: account.id, platform, contentType: 'threads_post', content: 'Hi', status: 'publishing', publishStatus: 'pending', meta: {}} as never});
}

const clean = async () => {
  for (const network of PUBLISH_NETWORKS) await sharedPostPublishQueue(network).obliterate({force: true}).catch(() => undefined);
  await sharedPostControlQueue().obliterate({force: true}).catch(() => undefined);
};

beforeEach(async () => {
  const {workspace} = await factories.createUserWithWorkspace();
  workspaceId = workspace.id;
  await clean();
});
afterEach(clean);

// Ported from TryPost: SocialPublishingPipelineTest (each network queue consumes scheduled posts and delayed retries) and
// PublishToSocialPlatformTest ("publish job unique id includes the platform and attempt").
describe('one publish queue per network', () => {
  it('queues a post on the queue of its channel network and on no other', async () => {
    for (const network of PUBLISH_NETWORKS) {
      const post = await seed(network);
      await startPublish(post.id);
      const jobs = await sharedPostPublishQueue(network).getJobs(['waiting', 'delayed']);
      expect(jobs.map(job => job.id), network).toEqual([publishJobId(post.id, 0)]);
      for (const other of PUBLISH_NETWORKS.filter(item => item !== network)) {
        expect((await sharedPostPublishQueue(other).getJobs(['waiting', 'delayed'])).some(job => job.data.postId === post.id)).toBe(false);
      }
    }
  });

  it('sends a delayed retry and a manual retry to the same network queue, under their own attempt numbers', async () => {
    const post = await seed('TIKTOK');
    await enqueuePostPublishFor(post.id, 3, 60_000);
    await startManualRetry(post);
    const jobs = await sharedPostPublishQueue('TIKTOK').getJobs(['waiting', 'delayed']);
    expect(jobs).toHaveLength(2);
    expect(jobs.map(job => job.data.uniqueAttempt).sort((a, b) => a - b)[0]).toBe(3);
    expect(jobs.every(job => String(job.id).startsWith(`${post.id}.`))).toBe(true);
    expect(await sharedPostPublishQueue('INSTAGRAM').getJobs(['waiting', 'delayed'])).toHaveLength(0);
  });

  it('drops a duplicate dispatch of the same attempt on a network queue', async () => {
    const post = await seed('YOUTUBE');
    await enqueuePostPublishFor(post.id, 0, 60_000);
    await enqueuePostPublishFor(post.id, 0, 60_000);
    expect(await sharedPostPublishQueue('YOUTUBE').getDelayedCount()).toBe(1);
  });

  it('keeps the sweep, the recovery and the upcoming checks on a control queue of their own', async () => {
    const control = createPostControlQueue();
    expect(control.name).toBe('social-publish-control');
    await control.close();
    expect(sharedPostControlQueue().name).toBe('social-publish-control');
  });
});
