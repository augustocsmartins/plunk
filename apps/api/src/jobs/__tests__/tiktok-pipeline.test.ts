import {randomUUID} from 'node:crypto';

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {MediaTransforms} from '../../services/media/MediaTransforms.js';
import {GraphClient} from '../../services/publishing/GraphClient.js';
import type {NetworkPublisherFactory} from '../../services/publishing/NetworkPublisher.js';
import {setSettledNotifier} from '../../services/publishing/PublicationState.js';
import {TokenExpiredError} from '../../services/publishing/PublishErrors.js';
import {PublisherRegistry} from '../../services/publishing/PublisherRegistry.js';
import {TIKTOK_FACTORY} from '../../services/publishing/TikTokFactory.js';
import {TikTokPublisher} from '../../services/publishing/TikTokPublisher.js';
import {fail, ok, type Reply, scriptedGraph} from '../../services/publishing/__tests__/harness.js';
import {type PublishProcessorDeps, runPostPublish} from '../post-publish-processor.js';

const queue = vi.hoisted(() => ({add: vi.fn(async () => undefined)}));
vi.mock('../../services/S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`}));
vi.mock('../../services/publishing/PostPublishQueue.js', async importOriginal => ({...(await importOriginal<typeof import('../../services/publishing/PostPublishQueue.js')>()), sharedPostPublishQueue: () => queue}));

const prisma = getPrismaClient();
const BASE = 'https://open.tiktokapis.com/v2';
const INIT = 'POST /post/publish/video/init/';
const STATUS = 'POST /post/publish/status/fetch/';
const NOW = new Date('2030-03-10T12:00:00Z');
let workspaceId: string;

type Script = Record<string, Reply | Reply[]>;

/** The real job, the real registry row and the real TikTok publisher over a scripted TikTok; only the token step, the queue and the clock are stubbed. */
function pipeline(script: Script) {
  const graph = scriptedGraph(script);
  const enqueue = vi.fn(async () => undefined);
  const verify = vi.fn(async () => undefined);
  let clock = NOW.getTime();
  const factory: NetworkPublisherFactory = {
    ...TIKTOK_FACTORY,
    config: () => ({}),
    resolveCredentials: async () => ({accessToken: 'tiktok-token', baseUrl: BASE}),
    verifyCredentials: verify as never,
    createPublisher: () => new TikTokPublisher({client: new GraphClient('tiktok-token', {fetch: graph.fetch as unknown as typeof globalThis.fetch, retryDelayMs: 0}), baseUrl: BASE, transforms: new MediaTransforms({transformBaseUrl: null, storyComposerUrl: null}), sleep: async ms => void (clock += ms), now: () => new Date(clock)}),
  };
  const deps: PublishProcessorDeps = {
    config: () => null,
    createPublisher: () => {
      throw new Error('Instagram is not part of these tests');
    },
    resolveCredentials: async () => ({accessToken: 'x', baseUrl: 'x'}),
    verifyCredentials: async () => undefined,
    registry: new PublisherRegistry([factory as NetworkPublisherFactory<never>]),
    enqueue,
    report: vi.fn(),
    now: () => NOW,
    log: {warn: () => undefined, error: () => undefined},
  };
  return {graph, deps, enqueue, verify};
}

async function seedPost(meta: Record<string, unknown> = {privacy_level: 'PUBLIC_TO_EVERYONE'}, errorContext: Record<string, unknown> | null = null) {
  const account = await prisma.socialAccount.create({data: {workspaceId, platform: 'TIKTOK', platformUserId: `tt-${randomUUID()}`, username: 'tiktoker', accessToken: 'enc', scopes: ['user.info.basic', 'video.publish']} as never});
  const item = {id: randomUUID(), path: `plunk/w/${randomUUID()}.mp4`, type: 'video', mime_type: 'video/mp4', original_filename: 'a.mp4', size: 1000, meta: {width: 1080, height: 1920, duration: 30}};
  const post = await prisma.post.create({
    data: {workspaceId, socialAccountId: account.id, platform: 'TIKTOK', contentType: 'tiktok_video', content: 'Hello', status: 'publishing', publishStatus: 'pending', media: [item] as never, meta: meta as never, ...(errorContext === null ? {} : {errorContext: errorContext as never})} as never,
  });
  await prisma.media.create({data: {workspaceId, postId: post.id, type: 'video', path: item.path, originalFilename: 'a.mp4', mimeType: 'video/mp4', size: BigInt(1000)}});
  return post;
}
const reload = (id: string) => prisma.post.findUniqueOrThrow({where: {id}});
const context = async (id: string) => (await reload(id)).errorContext as Record<string, unknown> | null;

beforeEach(async () => {
  queue.add.mockClear();
  setSettledNotifier(() => undefined);
  workspaceId = (await factories.createUserWithWorkspace()).workspace.id;
});
afterEach(() => vi.useRealTimers());

// Ported from TryPost: PublishToSocialPlatformTest (the TikTok cases), SocialPublishingPipelineTest ("the TikTok worker publishes through the
// real publisher") and the retry cases of TikTokPublisherTest, through the real job.
describe('a TikTok post through the publish job', () => {
  it('publishes through the real publisher, settles the post and asks for its video id a minute later', async () => {
    const post = await seedPost();
    const {graph, deps} = pipeline({[INIT]: ok({data: {publish_id: 'v_pub_url~v2-1.abc'}}), [STATUS]: ok({data: {status: 'PUBLISH_COMPLETE'}})});
    await runPostPublish(post.id, deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'published', status: 'published', platformPostId: 'v_pub_url~v2-1.abc', platformUrl: 'https://www.tiktok.com/@tiktoker', errorContext: null});
    expect(graph.count(INIT)).toBe(1);
    expect(queue.add).toHaveBeenCalledWith('tiktok-video-id', {postId: post.id}, expect.objectContaining({delay: 60_000}));
  });

  it('asks for no video id of a post that is not public, or whose id TikTok already gave', async () => {
    const privatePost = await seedPost({privacy_level: 'SELF_ONLY'});
    await runPostPublish(privatePost.id, pipeline({[INIT]: ok({data: {publish_id: 'v_pub_url~v2-1.x'}}), [STATUS]: ok({data: {status: 'PUBLISH_COMPLETE'}})}).deps);
    const resolved = await seedPost();
    await runPostPublish(resolved.id, pipeline({[INIT]: ok({data: {publish_id: 'p1'}}), [STATUS]: ok({data: {status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['7694860629638940686']}})}).deps);
    expect(queue.add).not.toHaveBeenCalled();
    expect(await reload(resolved.id)).toMatchObject({platformPostId: '7694860629638940686', platformUrl: 'https://www.tiktok.com/@tiktoker/video/7694860629638940686'});
  });

  it('waits for TikTok to process the publish, in 25 seconds, then checks the status without a second init', async () => {
    const post = await seedPost({privacy_level: 'SELF_ONLY'});
    const first = pipeline({[INIT]: ok({data: {publish_id: 'pub_slow'}}), [STATUS]: ok({data: {status: 'PROCESSING_DOWNLOAD'}})});
    await runPostPublish(post.id, first.deps);
    expect(first.enqueue).toHaveBeenCalledWith(post.id, 1, 25_000);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'retrying'});
    expect(await context(post.id)).toMatchObject({tiktok_publish_id: 'pub_slow', tiktok_status: 'PROCESSING_DOWNLOAD', processing_retry_count: 1, max_retries: 61, retry_delay_seconds: 25});

    const second = pipeline({[INIT]: ok({data: {publish_id: 'pub_other'}}), [STATUS]: ok({data: {status: 'PUBLISH_COMPLETE'}})});
    await runPostPublish(post.id, second.deps);
    expect(second.graph.count(INIT)).toBe(0);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'published', platformPostId: 'pub_slow'});
  });

  it('resumes after a status-fetch token expiry without a second init: the job verifies the token and asks the status again', async () => {
    const post = await seedPost({privacy_level: 'SELF_ONLY'});
    const run = pipeline({
      [INIT]: ok({data: {publish_id: 'pub_401'}}),
      [STATUS]: [fail(401, {error: {code: 'access_token_invalid', message: 'Access token is invalid'}}), ok({data: {status: 'PUBLISH_COMPLETE'}})],
    });
    await runPostPublish(post.id, run.deps);
    expect(run.verify).toHaveBeenCalledTimes(1);
    expect(run.graph.count(INIT)).toBe(1);
    expect(run.graph.count(STATUS)).toBe(2);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'published', platformPostId: 'pub_401'});
  });

  it('expires the channel when the token is dead for good, and keeps the publish id for the new connection', async () => {
    const post = await seedPost({privacy_level: 'SELF_ONLY'});
    const run = pipeline({[INIT]: ok({data: {publish_id: 'pub_dead'}}), [STATUS]: fail(401, {error: {code: 'access_token_invalid'}})});
    run.verify.mockRejectedValue(new TokenExpiredError('still dead'));
    await runPostPublish(post.id, run.deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'failed'});
    expect(await context(post.id)).toMatchObject({category: 'token_expired', tiktok_publish_id: 'pub_dead'});
  });

  it('keeps waiting for a status TikTok refuses right after accepting the publish, instead of failing it', async () => {
    const post = await seedPost({privacy_level: 'SELF_ONLY'});
    const run = pipeline({[INIT]: ok({data: {publish_id: 'pub_not_known_yet'}}), [STATUS]: fail(400, {error: {code: 'invalid_params', message: 'invalid_publish_id'}})});
    await runPostPublish(post.id, run.deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'retrying'});
    expect(run.enqueue).toHaveBeenCalledWith(post.id, 1, 25_000);
  });

  it('fails a publish TikTok still refuses to report five minutes after accepting it, without sending it again', async () => {
    const acceptedAt = new Date(NOW.getTime() - 300_000).toISOString();
    const post = await seedPost({privacy_level: 'SELF_ONLY'}, {tiktok_publish_id: 'pub_gone', tiktok_init_at: acceptedAt});
    const run = pipeline({[INIT]: ok({data: {publish_id: 'pub_other'}}), [STATUS]: fail(400, {error: {code: 'invalid_params', message: 'invalid_publish_id'}})});
    await runPostPublish(post.id, run.deps);
    expect(run.graph.count(INIT)).toBe(0);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'failed', errorMessage: 'TikTok did not confirm this post. Check your TikTok profile before publishing it again.'});
  });

  it('waits a day for a daily post cap instead of failing, and starts a fresh publish afterwards', async () => {
    const post = await seedPost({privacy_level: 'SELF_ONLY'});
    const run = pipeline({[INIT]: ok({data: {publish_id: 'pub_cap'}}), [STATUS]: ok({data: {status: 'FAILED', fail_reason: 'spam_risk_too_many_posts'}})});
    await runPostPublish(post.id, run.deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'retrying'});
    const stored = await context(post.id);
    expect(stored).not.toHaveProperty('tiktok_publish_id');
    expect(stored).not.toHaveProperty('tiktok_init_at');
  });

  it('is not sent again by a retry of a publish that already has its id, whatever the media says now', async () => {
    const post = await seedPost({privacy_level: 'SELF_ONLY'}, {tiktok_publish_id: 'pub_kept', tiktok_init_at: NOW.toISOString()});
    await prisma.post.update({where: {id: post.id}, data: {media: [{id: 'gone', path: 'plunk/w/gone.mp4', type: 'video', mime_type: 'video/mp4', meta: {duration: 99_999}}] as never}});
    const run = pipeline({[STATUS]: ok({data: {status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['7694860629638940686']}})});
    await runPostPublish(post.id, run.deps);
    expect(run.graph.count(INIT)).toBe(0);
    expect((await reload(post.id)).platformPostId).toBe('7694860629638940686');
  });
});
