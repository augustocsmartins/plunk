import {randomUUID} from 'node:crypto';

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {setSettledNotifier} from '../../services/publishing/PublicationState.js';
import type {NetworkPublisherFactory, PublishContext, PublishablePost} from '../../services/publishing/NetworkPublisher.js';
import {PublisherRegistry} from '../../services/publishing/PublisherRegistry.js';
import {contextForRetry} from '../../services/posts/RetryFailedPost.js';
import {
  NetworkPublishError,
  PlatformUnavailableError,
  TokenExpiredError,
} from '../../services/publishing/PublishErrors.js';
import {type PublishProcessorDeps, runPostPublish} from '../post-publish-processor.js';

const storage = vi.hoisted(() => ({base: 'https://media.example.com'}));
vi.mock('../../services/S3Service.js', () => ({publicUrlFor: (key: string) => `${storage.base}/${key}`}));

const prisma = getPrismaClient();
type Network = 'FACEBOOK' | 'THREADS' | 'TIKTOK' | 'YOUTUBE' | 'PINTEREST' | 'TELEGRAM';
const CONTENT: Record<Network, string> = {FACEBOOK: 'facebook_post', THREADS: 'threads_post', TIKTOK: 'tiktok_video', YOUTUBE: 'youtube_short', PINTEREST: 'pinterest_pin', TELEGRAM: 'telegram_post'};
const LABEL: Record<Network, string> = {FACEBOOK: 'Facebook', THREADS: 'Threads', TIKTOK: 'TikTok', YOUTUBE: 'YouTube', PINTEREST: 'Pinterest', TELEGRAM: 'Telegram'};
const SCOPES: Record<Network, string[]> = {
  FACEBOOK: ['pages_manage_posts', 'pages_show_list', 'pages_read_engagement'],
  THREADS: ['threads_basic', 'threads_content_publish'],
  TIKTOK: ['user.info.basic', 'video.publish'],
  YOUTUBE: ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'],
  PINTEREST: ['boards:read', 'boards:write', 'pins:write', 'user_accounts:read'],
  TELEGRAM: [],
};
const NOW = new Date('2030-03-10T12:00:00Z');

let workspaceId: string;
let seeded = 0;

interface Spies {
  deps: PublishProcessorDeps;
  factory: NetworkPublisherFactory;
  publish: ReturnType<typeof vi.fn>;
  resolve: ReturnType<typeof vi.fn>;
  verify: ReturnType<typeof vi.fn>;
  enqueue: ReturnType<typeof vi.fn>;
  report: ReturnType<typeof vi.fn>;
  logged: Array<Record<string, unknown>>;
}

/** A network's factory the job reaches only through the registry: nothing in the job knows which network it is. */
function harness(network: Network, publish: (post: PublishablePost, ctx: PublishContext) => unknown = () => ({id: 'net-1', url: 'https://n.example/1'}), extra: Partial<NetworkPublisherFactory> = {}): Spies {
  const publishSpy = vi.fn(async (post: PublishablePost, ctx: PublishContext) => publish(post, ctx));
  const resolve = vi.fn(async () => ({accessToken: `token-${network}`, baseUrl: `https://${network.toLowerCase()}.example`}));
  const verify = vi.fn(async () => undefined);
  const factory: NetworkPublisherFactory = {
    network,
    label: LABEL[network],
    implemented: true,
    config: () => ({}),
    resolveCredentials: resolve as never,
    verifyCredentials: verify as never,
    createPublisher: (_credentials, _post, ctx) => ({publish: (post: PublishablePost) => publishSpy(post, ctx) as never}),
    resumeCheckpoints: [],
    discardOnLimitWait: [],
    ...extra,
  };
  const enqueue = vi.fn(async () => undefined);
  const report = vi.fn();
  const logged: Array<Record<string, unknown>> = [];
  const deps: PublishProcessorDeps = {
    config: () => null,
    createPublisher: () => {
      throw new Error('Instagram is not part of these tests');
    },
    resolveCredentials: async () => ({accessToken: 'x', baseUrl: 'x'}),
    verifyCredentials: async () => undefined,
    registry: new PublisherRegistry([factory as NetworkPublisherFactory<never>]),
    enqueue,
    report,
    now: () => NOW,
    log: {warn: () => undefined, error: (_m, data) => void logged.push(data as Record<string, unknown>)},
  };
  return {deps, factory, publish: publishSpy, resolve, verify, enqueue, report, logged};
}

async function seed(network: Network, overrides: {account?: Record<string, unknown>; post?: Record<string, unknown>; media?: Array<Record<string, unknown>>} = {}) {
  const account = await prisma.socialAccount.create({
    data: {workspaceId, platform: network, platformUserId: `${network}-${++seeded}-${randomUUID()}`, username: 'loja', accessToken: 'enc', scopes: SCOPES[network], ...overrides.account} as never,
  });
  const media = overrides.media ?? defaultMedia(network);
  const post = await prisma.post.create({
    data: {workspaceId, socialAccountId: account.id, platform: network, contentType: CONTENT[network], content: 'Hello', status: 'publishing', publishStatus: 'pending', media: media as never, meta: {}, ...overrides.post} as never,
  });
  for (const item of media) {
    await prisma.media.create({data: {workspaceId, postId: post.id, type: String(item.type), path: item.path as string, originalFilename: 'a', mimeType: String(item.mime_type), size: BigInt(1000)}});
  }
  return {account, post};
}

const image = () => ({id: randomUUID(), path: `plunk/w/${randomUUID()}.jpg`, type: 'image', mime_type: 'image/jpeg', original_filename: 'a.jpg', size: 1000, meta: {width: 1000, height: 1500}});
/** The media each network's type needs to pass the rules every save runs. */
const defaultMedia = (network: Network): Array<Record<string, unknown>> => (network === 'TIKTOK' || network === 'YOUTUBE' ? [video(30)] : network === 'PINTEREST' ? [image()] : []);
const reload = (id: string) => prisma.post.findUniqueOrThrow({where: {id}});
const context = async (id: string) => (await reload(id)).errorContext as Record<string, unknown> | null;
const video = (seconds: number) => ({id: randomUUID(), path: `plunk/w/${randomUUID()}.mp4`, type: 'video', mime_type: 'video/mp4', original_filename: 'a.mp4', size: 1000, meta: {width: 1080, height: 1920, duration: seconds}});

beforeEach(async () => {
  const {workspace} = await factories.createUserWithWorkspace();
  workspaceId = workspace.id;
  setSettledNotifier(() => undefined);
});
afterEach(() => vi.useRealTimers());

// Ported from TryPost: PublishToSocialPlatformTest (the network-neutral cases, over the other networks), PublishToSocialPlatformMediaRecheckTest,
// PublishLimitRetryTest, SocialPublishExceptionTest. The job reaches every network through the registry.
describe('the job publishes any network through its registry row', () => {
  it('publishes with the network credentials and its own publisher, and settles the post', async () => {
    for (const network of Object.keys(CONTENT) as Network[]) {
      const {post, account} = await seed(network);
      const h = harness(network);
      await runPostPublish(post.id, h.deps);
      expect(h.resolve).toHaveBeenCalledTimes(1);
      const seen = h.publish.mock.calls[0]![0] as PublishablePost;
      expect(seen).toMatchObject({id: post.id, contentType: CONTENT[network], account: {id: account.id, platform: network, username: 'loja'}});
      expect(await reload(post.id)).toMatchObject({publishStatus: 'published', status: 'published', platformPostId: 'net-1', platformUrl: 'https://n.example/1', errorContext: null});
    }
  });

  it('refuses a network whose publisher is still a skeleton, without calling anything', async () => {
    for (const network of Object.keys(CONTENT) as Network[]) {
      const {post} = await seed(network);
      const h = harness(network, undefined, {implemented: false});
      await runPostPublish(post.id, h.deps);
      expect(h.publish).not.toHaveBeenCalled();
      expect(h.resolve).not.toHaveBeenCalled();
      expect(await context(post.id)).toMatchObject({category: 'refused'});
      expect((await reload(post.id)).errorMessage).toBe('Publishing to this network is not available yet.');
    }
  });

  it('refuses a platform no network claims', async () => {
    const {post} = await seed('THREADS', {account: {platform: 'MYSPACE'}});
    const h = harness('THREADS');
    await runPostPublish(post.id, h.deps);
    expect(h.publish).not.toHaveBeenCalled();
    expect(await context(post.id)).toMatchObject({category: 'refused'});
  });

  it('fails a channel that lacks the publish scope of its own network, naming the network and the scope', async () => {
    const cases: Array<[Network, string, string]> = [
      ['THREADS', 'threads_content_publish', 'Threads'],
      ['FACEBOOK', 'pages_manage_posts', 'Facebook'],
      ['TIKTOK', 'video.publish', 'TikTok'],
      ['PINTEREST', 'pins:write', 'Pinterest'],
    ];
    for (const [network, scope, label] of cases) {
      const {post} = await seed(network, {account: {scopes: ['unrelated']}});
      const h = harness(network);
      await runPostPublish(post.id, h.deps);
      expect(h.publish).not.toHaveBeenCalled();
      expect(await context(post.id)).toMatchObject({category: 'permission', missing_scopes: expect.arrayContaining([scope])});
      expect((await reload(post.id)).errorMessage).toContain(label);
    }
  });

  it('asks Telegram for no scope: the bot is the administrator of the chat', async () => {
    const {post} = await seed('TELEGRAM', {account: {scopes: []}});
    const h = harness('TELEGRAM');
    await runPostPublish(post.id, h.deps);
    expect(h.publish).toHaveBeenCalledTimes(1);
  });

  it('logs the network of a failure and puts it in the error context', async () => {
    const {post} = await seed('THREADS');
    const h = harness('THREADS', () => {
      throw new NetworkPublishError({userMessage: 'Threads said no', category: 'server_error', platformErrorCode: '24'}, 'threads');
    });
    await runPostPublish(post.id, h.deps);
    expect(h.logged[0]).toMatchObject({platform: 'threads', post_id: post.id});
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'failed', errorMessage: 'Threads said no'});
  });

  it('verifies the credential with the network and publishes again when the token was refused once', async () => {
    const {post} = await seed('YOUTUBE');
    let calls = 0;
    const h = harness('YOUTUBE', () => {
      if (++calls === 1) throw new TokenExpiredError('refused', '401');
      return {id: 'v-1', url: null};
    });
    await runPostPublish(post.id, h.deps);
    expect(h.verify).toHaveBeenCalledTimes(1);
    expect(h.resolve).toHaveBeenCalledTimes(2);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'published', platformPostId: 'v-1'});
  });

  it('expires the channel when the refresh of its token fails too', async () => {
    const {post, account} = await seed('PINTEREST');
    const h = harness('PINTEREST', () => {
      throw new TokenExpiredError('refused', '401');
    });
    h.verify.mockRejectedValue(new TokenExpiredError('still dead'));
    await runPostPublish(post.id, h.deps);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: account.id}})).status).toBe('TOKEN_EXPIRED');
    expect(await context(post.id)).toMatchObject({category: 'token_expired'});
  });

  it('reschedules an outage on the network with its own retry policy', async () => {
    const {post} = await seed('TIKTOK');
    const h = harness('TIKTOK', () => {
      throw new PlatformUnavailableError('processing', {retryDelaySeconds: 30, maxRetries: 61, context: {tiktok_publish_id: 'p-1'}});
    });
    await runPostPublish(post.id, h.deps);
    expect(h.enqueue).toHaveBeenCalledWith(post.id, 1, 30_000);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'retrying'});
    expect(await context(post.id)).toMatchObject({tiktok_publish_id: 'p-1', processing_retry_count: 1, max_retries: 61, retry_delay_seconds: 30});
  });
});

describe('media is rechecked unless the network already holds the post', () => {
  const tooLong = () => [video(700)];

  it('fails media that became invalid without calling the network', async () => {
    const {post} = await seed('TIKTOK', {media: tooLong()});
    const h = harness('TIKTOK', undefined, {resumeCheckpoints: ['tiktok_publish_id']});
    await runPostPublish(post.id, h.deps);
    expect(h.publish).not.toHaveBeenCalled();
    expect(await context(post.id)).toMatchObject({reason: 'media_invalid', category: 'media_format'});
  });

  it('does not recheck a resume of a publish the network accepted (the TikTok publish id)', async () => {
    const {post} = await seed('TIKTOK', {media: tooLong(), post: {errorContext: {tiktok_publish_id: 'p-1'}}});
    const h = harness('TIKTOK', undefined, {resumeCheckpoints: ['tiktok_publish_id']});
    await runPostPublish(post.id, h.deps);
    expect(h.publish).toHaveBeenCalledTimes(1);
  });

  it('does not recheck a resume of a step of the D5 contract either, and an empty checkpoint is none', async () => {
    const {post} = await seed('YOUTUBE', {media: [video(700)], post: {contentType: 'youtube_short', errorContext: {publish_steps: {create: {id: 'v-9'}}}}});
    const h = harness('YOUTUBE');
    await runPostPublish(post.id, h.deps);
    expect(h.publish).toHaveBeenCalledTimes(1);
    const empty = await seed('YOUTUBE', {media: [video(700)], post: {contentType: 'youtube_short', errorContext: {publish_steps: {}}}});
    const h2 = harness('YOUTUBE');
    await runPostPublish(empty.post.id, h2.deps);
    expect(h2.publish).not.toHaveBeenCalled();
  });
});

describe('media a network could not fetch', () => {
  afterEach(() => {
    storage.base = 'https://media.example.com';
  });

  it('fails every network whose media is not on a public URL, without calling it', async () => {
    storage.base = 'http://localhost:9000/plunk';
    for (const network of Object.keys(CONTENT) as Network[]) {
      const {post} = await seed(network, {media: network === 'THREADS' || network === 'FACEBOOK' || network === 'TELEGRAM' ? [image()] : undefined});
      const h = harness(network);
      await runPostPublish(post.id, h.deps);
      expect(h.publish, network).not.toHaveBeenCalled();
      expect(await context(post.id), network).toMatchObject({reason: 'media_invalid', category: 'media_format'});
    }
  });
});

describe('a wait for a network limit', () => {
  const limit = () => new NetworkPublishError({userMessage: 'Slow down', category: 'rate_limit', platformErrorCode: '613'}, 'facebook');

  it('drops the TikTok and X checkpoints and the factory ones, keeps the thread progress and the D5 steps, and waits an hour', async () => {
    const errorContext = {
      tiktok_publish_id: 'p-1', tiktok_status: 'PROCESSING', tiktok_init_at: 'then', tiktok_derivative_paths: ['a'], x_media: ['1'], mine: 'drop me',
      thread_progress: [{hash: 'a', id: 'r-1'}], publish_steps: {create: {id: 'post-1'}},
    };
    const {post} = await seed('FACEBOOK', {post: {errorContext}});
    const h = harness('FACEBOOK', () => { throw limit(); }, {discardOnLimitWait: ['mine']});
    await runPostPublish(post.id, h.deps);
    const waiting = await reload(post.id);
    expect(waiting.publishStatus).toBe('retrying');
    expect(waiting.retryAt!.getTime()).toBe(NOW.getTime() + 3600_000);
    expect(waiting.errorContext).toEqual({
      thread_progress: [{hash: 'a', id: 'r-1'}], publish_steps: {create: {id: 'post-1'}},
      category: 'rate_limit', platform_error_code: '613', raw_response: null, limit_retries: 1, last_attempt_at: NOW.toISOString(),
    });
  });

  it('fails at once for a permanent refusal', async () => {
    const {post} = await seed('FACEBOOK');
    const h = harness('FACEBOOK', () => { throw new NetworkPublishError({userMessage: 'No', category: 'content_policy'}, 'facebook'); });
    await runPostPublish(post.id, h.deps);
    expect((await reload(post.id)).publishStatus).toBe('failed');
  });
});

// Decision D5 (stage 5): a retry never publishes twice. What the network answered is stored before any wait or second call.
describe('the publisher checkpoint contract (D5)', () => {
  it('stores the answer of a step before the next call, so a failure after it resumes from the answer', async () => {
    const {post} = await seed('TELEGRAM');
    const create = vi.fn(async () => ({id: '555'}));
    const caption = vi.fn();
    const h = harness('TELEGRAM', async (_post, ctx) => {
      const media = await ctx.once('media', create);
      // The second call (the long text as its own message) fails after the first one is on the network.
      caption();
      if (caption.mock.calls.length === 1) throw new PlatformUnavailableError('telegram 502', {httpStatus: 502});
      return {id: media.id, url: null};
    });

    await runPostPublish(post.id, h.deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'retrying'});
    expect(await context(post.id)).toMatchObject({publish_steps: {media: {id: '555'}}, category: 'platform_unavailable'});

    await runPostPublish(post.id, h.deps);
    expect(create).toHaveBeenCalledTimes(1); // the media was not sent a second time
    expect(await reload(post.id)).toMatchObject({publishStatus: 'published', platformPostId: '555', errorContext: null});
  });

  it('keeps the steps when the publisher crashes with an unexpected error, and a manual retry keeps them too', async () => {
    const {post} = await seed('PINTEREST');
    const h = harness('PINTEREST', async (_post, ctx) => {
      await ctx.once('pin', async () => ({id: 'pin-1'}));
      throw new Error('worker died after the pin was created');
    });
    await runPostPublish(post.id, h.deps);
    const failed = await reload(post.id);
    expect(failed.publishStatus).toBe('failed');
    expect(failed.errorContext).toMatchObject({publish_steps: {pin: {id: 'pin-1'}}, category: 'unknown'});
    expect(contextForRetry(failed.errorContext as Record<string, unknown>)).toEqual({publish_steps: {pin: {id: 'pin-1'}}});
  });

  it('writes the step into the post row before returning it to the publisher', async () => {
    const {post} = await seed('YOUTUBE');
    let stored: Record<string, unknown> | null = null;
    const h = harness('YOUTUBE', async (_post, ctx) => {
      await ctx.once('upload', async () => ({video_id: 'yt-1'}));
      stored = await context(post.id); // read from the database while the publisher is still running
      return {id: 'yt-1', url: null};
    });
    await runPostPublish(post.id, h.deps);
    expect(stored).toMatchObject({publish_steps: {upload: {video_id: 'yt-1'}}});
  });
});

void [vi];
