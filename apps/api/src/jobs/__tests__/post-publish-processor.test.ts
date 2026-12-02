import {randomUUID} from 'node:crypto';

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {redis} from '../../database/redis.js';
import {
  setSettledNotifier,
  type SettledPost,
} from '../../services/publishing/PublicationState.js';
import {PINTEREST_CREDENTIALS} from '../../services/publishing/NetworkCredentials.js';
import {publishJobId} from '../../services/publishing/PostPublishQueue.js';
import {PublisherRegistry} from '../../services/publishing/PublisherRegistry.js';
import {skeletonFactory} from '../../services/publishing/SkeletonFactory.js';
import {
  ContentLimitError,
  InstagramPublishError,
  PlatformUnavailableError,
  TokenExpiredError,
} from '../../services/publishing/PublishErrors.js';
import {
  acquirePostLock,
  failPublishJob,
  type PublishProcessorDeps,
  type PublisherLike,
  releasePostLock,
  runPostPublish,
} from '../post-publish-processor.js';

const storage = vi.hoisted(() => ({base: 'https://media.example.com'}));
vi.mock('../../services/S3Service.js', () => ({publicUrlFor: (key: string) => `${storage.base}/${key}`}));

const prisma = getPrismaClient();
const NOW = new Date('2030-03-10T12:00:00Z');
const SCOPES = ['instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_comments'];
const config = {tokenEncryptionKey: 'ab'.repeat(32), graphApiVersion: 'v25.0'} as never;

let workspaceId: string;
let seeded = 0;

interface Harness {
  deps: PublishProcessorDeps;
  publish: ReturnType<typeof vi.fn>;
  enqueue: ReturnType<typeof vi.fn>;
  report: ReturnType<typeof vi.fn>;
  verify: ReturnType<typeof vi.fn>;
}

function harness(publish: (post: never) => unknown = () => ({id: 'media-1', url: 'https://www.instagram.com/p/x/'}), verify: () => unknown = () => undefined): Harness {
  const publishSpy = vi.fn(async (post: never) => publish(post));
  const enqueue = vi.fn(async () => undefined);
  const report = vi.fn();
  const verifySpy = vi.fn(async () => verify());
  const deps: PublishProcessorDeps = {
    config: () => config,
    createPublisher: () => ({publish: publishSpy}) as unknown as PublisherLike,
    resolveCredentials: async () => ({accessToken: 'token', baseUrl: 'https://graph.instagram.com/v25.0'}),
    verifyCredentials: verifySpy as never,
    enqueue,
    report,
    now: () => new Date(),
    log: {warn: () => undefined, error: () => undefined},
  };
  return {deps, publish: publishSpy, enqueue, report, verify: verifySpy};
}

async function seed(overrides: {account?: Record<string, unknown>; post?: Record<string, unknown>; media?: Array<Record<string, unknown>>} = {}) {
  const account = await prisma.socialAccount.create({
    data: {workspaceId, platform: 'INSTAGRAM', platformUserId: `ig-${++seeded}-${randomUUID()}`, username: 'loja', accessToken: 'enc', scopes: SCOPES, ...overrides.account} as never,
  });
  const media = overrides.media ?? [{id: randomUUID(), path: `plunk/${workspaceId}/${seeded}.jpg`, type: 'image', mime_type: 'image/jpeg', original_filename: 'a.jpg', size: 1000, meta: {width: 1080, height: 1350}}];
  const post = await prisma.post.create({
    data: {
      workspaceId,
      socialAccountId: account.id,
      platform: 'INSTAGRAM',
      contentType: 'instagram_feed',
      content: 'Hello',
      status: 'publishing',
      publishStatus: 'pending',
      media: media as never,
      meta: {},
      ...overrides.post,
    } as never,
  });
  for (const item of media) {
    await prisma.media.create({data: {workspaceId, postId: post.id, type: 'image', path: item.path as string, originalFilename: 'a.jpg', mimeType: 'image/jpeg', size: BigInt(1000)}});
  }
  return {account, post};
}

const reload = (id: string) => prisma.post.findUniqueOrThrow({where: {id}});
const context = async (id: string) => (await reload(id)).errorContext as Record<string, unknown> | null;

beforeEach(async () => {
  const {workspace} = await factories.createUserWithWorkspace();
  workspaceId = workspace.id;
  setSettledNotifier(() => undefined);
});

afterEach(() => vi.useRealTimers());

// Ported from TryPost: tests/Feature/Jobs/PublishToSocialPlatformTest.php (Instagram and network-neutral cases).
describe('a publish that goes through', () => {
  it('marks the post publishing, then published with the network id and URL, and settles the post', async () => {
    const {post, account} = await seed();
    const h = harness(async () => {
      expect((await reload(post.id)).publishStatus).toBe('publishing');
      return {id: 'media-1', url: 'https://www.instagram.com/p/x/'};
    });
    await runPostPublish(post.id, h.deps);
    const done = await reload(post.id);
    expect(done).toMatchObject({publishStatus: 'published', platformPostId: 'media-1', platformUrl: 'https://www.instagram.com/p/x/', status: 'published', errorMessage: null, errorContext: null});
    expect(done.publishedAt).toBeInstanceOf(Date);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: account.id}})).lastUsedAt).toBeInstanceOf(Date);
  });

  it('stores the thread reply ids in the same update that publishes the post', async () => {
    const {post} = await seed();
    await runPostPublish(post.id, harness(() => ({id: 'media-1', url: null, thread_reply_ids: ['c-1']})).deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'published', threadReplyIds: ['c-1']});
  });

  it('records a skipped first comment and the media warnings on the published post', async () => {
    const {post} = await seed();
    await runPostPublish(post.id, harness(() => ({id: 'media-1', url: null, instagram_comment_skipped: true, media_warnings: ['story_not_composed']})).deps);
    expect(await context(post.id)).toEqual({instagram_comment_skipped: true, media_warnings: ['story_not_composed']});
  });

  it('is idempotent: a published or failed post is left alone', async () => {
    for (const publishStatus of ['published', 'failed', 'rejected', 'pending_review'] as const) {
      const {post} = await seed({post: {publishStatus, status: 'publishing'}});
      const h = harness();
      await runPostPublish(post.id, h.deps);
      expect(h.publish).not.toHaveBeenCalled();
    }
  });

  it('notifies once the post settles, with the outcome', async () => {
    const notified: SettledPost[] = [];
    setSettledNotifier(post => void notified.push(post));
    const ok = await seed();
    await runPostPublish(ok.post.id, harness().deps);
    const bad = await seed();
    await runPostPublish(bad.post.id, harness(() => { throw new InstagramPublishError({userMessage: 'No', category: 'unknown'}); }).deps);
    expect(notified.map(post => [post.id, post.successful, post.status])).toEqual([[ok.post.id, true, 'published'], [bad.post.id, false, 'failed']]);
  });
});

describe('a publish that fails', () => {
  it('marks the post failed with the vetted user message and an error context', async () => {
    const {post} = await seed({post: {content: 'héllo'}});
    const h = harness(() => { throw new InstagramPublishError({userMessage: 'Image is too large (max 8MB).', category: 'media_format', platformErrorCode: '2207004', rawResponse: '{"x":1}'}); });
    await runPostPublish(post.id, h.deps);
    const failed = await reload(post.id);
    expect(failed).toMatchObject({publishStatus: 'failed', status: 'failed', errorMessage: 'Image is too large (max 8MB).', platformPostId: null});
    expect(failed.errorContext).toMatchObject({category: 'media_format', platform_error_code: '2207004', content_length: 5, media_count: 1, raw_response: '{"x":1}'});
    expect((failed.errorContext as Record<string, unknown>).failed_at).toEqual(expect.any(String));
  });

  it('never leaks a raw internal error to the failure record', async () => {
    const {post} = await seed();
    const h = harness(() => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2'); });
    await runPostPublish(post.id, h.deps);
    const failed = await reload(post.id);
    expect(failed.errorMessage).toBe('An unexpected error occurred while publishing. Please try again.');
    expect(JSON.stringify(failed.errorContext)).not.toContain('hunter2');
    expect(failed.errorContext).toMatchObject({category: 'unknown'});
  });

  it('reports an unexpected error, a categorized failure that can be ours, and logs media with it', async () => {
    const logs: unknown[] = [];
    const a = await seed();
    const unexpected = harness(() => { throw new Error('boom'); });
    unexpected.deps.log = {warn: () => undefined, error: (_m, data) => void logs.push(data)};
    await runPostPublish(a.post.id, unexpected.deps);
    expect(unexpected.report).toHaveBeenCalledTimes(1);
    expect(logs[0]).toMatchObject({post_id: a.post.id, content_type: 'instagram_feed', media: [{mime_type: 'image/jpeg', size: 1000}]});
    const b = await seed();
    const ours = harness(() => { throw new InstagramPublishError({userMessage: 'Server error', category: 'server_error'}); });
    await runPostPublish(b.post.id, ours.deps);
    expect(ours.report).toHaveBeenCalledTimes(1);
  });

  it('logs but does not report a documented rejection the user must act on', async () => {
    const {post} = await seed();
    const h = harness(() => { throw new InstagramPublishError({userMessage: 'Image is too large', category: 'media_format'}).asNetworkRejectionIf(true); });
    await runPostPublish(post.id, h.deps);
    expect(h.report).not.toHaveBeenCalled();
    expect((await reload(post.id)).publishStatus).toBe('failed');
  });

  it('says how much of a thread is live when it stops midway, and keeps the checkpoint', async () => {
    const {post} = await seed({post: {meta: {thread_replies: [{text: 'First comment', media: []}]}, errorContext: {thread_progress: [{hash: 'a', id: 'media-1'}]}}});
    await runPostPublish(post.id, harness(() => { throw new InstagramPublishError({userMessage: 'Comment refused', category: 'content_policy'}); }).deps);
    const failed = await reload(post.id);
    expect(failed.errorMessage).toBe('Published 1 of 2 posts in the thread: Comment refused');
    expect(failed.errorContext).toMatchObject({thread_progress: [{hash: 'a', id: 'media-1'}]});
  });

  it('shows the comment-not-confirmed message when a failure leaves a comment write unconfirmed', async () => {
    const {post} = await seed({post: {errorContext: {thread_progress: [{hash: 'a', id: 'media-1'}], instagram_comment_pending: true}}});
    await runPostPublish(post.id, harness(() => { throw new InstagramPublishError({userMessage: 'whatever', category: 'server_error'}); }).deps);
    expect((await reload(post.id)).errorMessage).toBe("Instagram didn't confirm the comment. Check the post on Instagram before trying again.");
  });

  it('keeps a resumable checkpoint when a later publish exception is terminal', async () => {
    const {post} = await seed({post: {errorContext: {instagram_workflow: {stage: 'final_container', container_id: 'c-1'}}}});
    await runPostPublish(post.id, harness(() => { throw new InstagramPublishError({userMessage: 'Media expired', category: 'server_error'}); }).deps);
    expect(await context(post.id)).toMatchObject({instagram_workflow: {stage: 'final_container', container_id: 'c-1'}, category: 'server_error'});
  });

  it('fails a content limit before anything is sent as a content policy refusal', async () => {
    const {post} = await seed();
    await runPostPublish(post.id, harness(() => { throw new ContentLimitError('Too long'); }).deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'failed', errorMessage: 'Too long'});
  });
});

describe('the channel and the media are checked before the network', () => {
  it('fails a disconnected channel without publishing', async () => {
    const {post} = await seed({account: {status: 'DISCONNECTED'}});
    const h = harness();
    await runPostPublish(post.id, h.deps);
    expect(h.publish).not.toHaveBeenCalled();
    expect(await reload(post.id)).toMatchObject({publishStatus: 'failed', status: 'failed', errorMessage: 'Social account is disconnected'});
  });

  it('fails a channel whose token expired with the token expired category', async () => {
    const {post} = await seed({account: {status: 'TOKEN_EXPIRED'}});
    await runPostPublish(post.id, harness().deps);
    expect(await reload(post.id)).toMatchObject({errorMessage: 'Social account session expired — please reconnect', errorContext: expect.objectContaining({category: 'token_expired'})});
  });

  it('fails when the publish grant is missing, naming the scope, without calling the network', async () => {
    const {post} = await seed({account: {scopes: ['instagram_business_basic']}});
    const h = harness();
    await runPostPublish(post.id, h.deps);
    expect(h.publish).not.toHaveBeenCalled();
    expect(await context(post.id)).toMatchObject({category: 'permission', missing_scopes: ['instagram_business_content_publish']});
    expect((await reload(post.id)).errorMessage).toMatch(/reconnect/i);
  });

  it('fails a channel of another network without calling Instagram', async () => {
    // A network whose publisher is still a skeleton: a dedicated fake row, so the test does not depend on which networks are ported.
    const {post} = await seed({account: {platform: 'PINTEREST'}});
    const h = harness();
    h.deps.registry = new PublisherRegistry([skeletonFactory('PINTEREST', 'Pinterest', PINTEREST_CREDENTIALS)] as never);
    await runPostPublish(post.id, h.deps);
    expect(h.publish).not.toHaveBeenCalled();
    expect(await context(post.id)).toMatchObject({category: 'refused'});
  });

  it('fails an instagram feed image that became too wide, without calling instagram', async () => {
    const wide = {id: randomUUID(), path: 'plunk/w/wide.jpg', type: 'image', mime_type: 'image/jpeg', original_filename: 'a.jpg', size: 1000, meta: {width: 4000, height: 1000}};
    const {post} = await seed({media: [wide]});
    const h = harness();
    await runPostPublish(post.id, h.deps);
    expect(h.publish).not.toHaveBeenCalled();
    expect(await context(post.id)).toMatchObject({reason: 'media_invalid', category: 'media_format'});
    expect((await reload(post.id)).status).toBe('failed');
  });

  it('lets a still valid feed image reach the publisher', async () => {
    const {post} = await seed();
    const h = harness();
    await runPostPublish(post.id, h.deps);
    expect(h.publish).toHaveBeenCalledTimes(1);
  });

  it('does not recheck a resume of a publish Instagram already accepted', async () => {
    const wide = {id: randomUUID(), path: 'plunk/w/wide2.jpg', type: 'image', mime_type: 'image/jpeg', original_filename: 'a.jpg', size: 1000, meta: {width: 4000, height: 1000}};
    const {post} = await seed({media: [wide], post: {errorContext: {instagram_workflow: {stage: 'final_container', container_id: 'c'}}}});
    const h = harness();
    await runPostPublish(post.id, h.deps);
    expect(h.publish).toHaveBeenCalledTimes(1);
  });

  it('does not recheck a target scheduled before the media checks existed', async () => {
    const wide = {id: randomUUID(), path: 'plunk/w/wide3.jpg', type: 'image', mime_type: 'image/jpeg', original_filename: 'a.jpg', size: 1000, meta: {width: 4000, height: 1000}};
    const {post} = await seed({media: [wide], post: {scheduledBeforeMediaChecks: true}});
    const h = harness();
    await runPostPublish(post.id, h.deps);
    expect(h.publish).toHaveBeenCalledTimes(1);
  });

  it('fails media whose public URL stopped being reachable (S3_PUBLIC_URL moved to localhost after scheduling)', async () => {
    const {post} = await seed();
    storage.base = 'http://localhost:9000/uploads';
    const h = harness();
    try {
      await runPostPublish(post.id, h.deps);
    } finally {
      storage.base = 'https://media.example.com';
    }
    expect(h.publish).not.toHaveBeenCalled();
    expect(await context(post.id)).toMatchObject({reason: 'media_invalid', category: 'media_format'});
  });
});

describe('an expired token', () => {
  it('retries with a refreshed credential when the token expires during publish', async () => {
    const {post} = await seed();
    let calls = 0;
    const h = harness(() => {
      if (++calls === 1) throw new TokenExpiredError('Token expired', '190');
      return {id: 'media-1', url: null};
    });
    await runPostPublish(post.id, h.deps);
    expect(h.verify).toHaveBeenCalledTimes(1);
    expect(h.publish).toHaveBeenCalledTimes(2);
    expect((await reload(post.id)).publishStatus).toBe('published');
    expect(h.report).not.toHaveBeenCalled();
  });

  it('marks the channel token expired when the token is refused twice, and does not report it', async () => {
    const {post, account} = await seed();
    const h = harness(() => { throw new TokenExpiredError('Token expired', '190'); });
    await runPostPublish(post.id, h.deps);
    expect(h.publish).toHaveBeenCalledTimes(2);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'failed', errorMessage: 'Token expired'});
    expect(await context(post.id)).toMatchObject({category: 'token_expired', platform_error_code: '190'});
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: account.id}})).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'Token expired'});
    expect(h.report).not.toHaveBeenCalled();
  });

  it('marks the channel expired without reporting when the refresh confirms the token is dead', async () => {
    const {post, account} = await seed();
    const h = harness(() => { throw new TokenExpiredError('Token expired'); }, () => { throw new TokenExpiredError('dead'); });
    await runPostPublish(post.id, h.deps);
    expect(h.publish).toHaveBeenCalledTimes(1);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: account.id}})).status).toBe('TOKEN_EXPIRED');
    expect(h.report).not.toHaveBeenCalled();
  });

  it('reports an unexpected error from the token refresh once', async () => {
    const {post} = await seed();
    const h = harness(() => { throw new TokenExpiredError('Token expired'); }, () => { throw new Error('kaboom'); });
    await runPostPublish(post.id, h.deps);
    expect(h.report).toHaveBeenCalledTimes(1);
    expect((await reload(post.id)).publishStatus).toBe('failed');
  });

  it('reschedules, instead of failing, when the refresh hits an outage', async () => {
    const {post, account} = await seed();
    const h = harness(() => { throw new TokenExpiredError('Token expired'); }, () => { throw new PlatformUnavailableError('down', {httpStatus: 503}); });
    await runPostPublish(post.id, h.deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'retrying'});
    expect(h.enqueue).toHaveBeenCalledTimes(1);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: account.id}})).status).toBe('CONNECTED');
  });
});

describe('a network outage', () => {
  const outage = (init: ConstructorParameters<typeof PlatformUnavailableError>[1] = {}) => () => { throw new PlatformUnavailableError('Instagram is down', init); };

  it('reschedules exactly ten minutes ahead, counts the retry and is not reported', async () => {
    const {post} = await seed();
    const h = harness(outage({httpStatus: 503}));
    const before = Date.now();
    await runPostPublish(post.id, h.deps);
    const waiting = await reload(post.id);
    expect(waiting).toMatchObject({publishStatus: 'retrying', status: 'publishing', errorMessage: "The platform is temporarily unavailable. We'll retry shortly."});
    const ctx = waiting.errorContext as Record<string, unknown>;
    expect(ctx).toMatchObject({category: 'platform_unavailable', http_status: 503, retry_count: 1, detail: 'Instagram is down'});
    expect(Date.parse(ctx.next_attempt_at as string) - before).toBeGreaterThanOrEqual(600_000 - 5000);
    expect(Date.parse(ctx.next_attempt_at as string) - before).toBeLessThan(600_000 + 5000);
    expect(ctx.last_attempt_at).toEqual(expect.any(String));
    expect(h.enqueue).toHaveBeenCalledWith(post.id, 1, 600_000);
    expect(h.report).not.toHaveBeenCalled();
  });

  it('counts successive outages and publishes when the network is back', async () => {
    const {post} = await seed();
    await runPostPublish(post.id, harness(outage()).deps);
    await runPostPublish(post.id, harness(outage()).deps);
    expect(await context(post.id)).toMatchObject({retry_count: 2});
    const back = harness();
    await runPostPublish(post.id, back.deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'published', errorContext: null});
  });

  it('fails after six retries and reports it, keeping the resumable checkpoint', async () => {
    const {post} = await seed({post: {errorContext: {retry_count: 6, instagram_workflow: {stage: 'final_container', container_id: 'c-1'}}}});
    const h = harness(outage({context: {instagram_workflow: {stage: 'final_container', container_id: 'c-1'}}}));
    await runPostPublish(post.id, h.deps);
    const failed = await reload(post.id);
    expect(failed).toMatchObject({publishStatus: 'failed', errorMessage: 'The platform stayed unavailable after several retries. Please try again later.'});
    expect(failed.errorContext).toMatchObject({retry_count: 7, instagram_workflow: {container_id: 'c-1'}, category: 'platform_unavailable'});
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('honors a platform-specific retry delay and limit, counted apart in processing_retry_count', async () => {
    const {post} = await seed();
    const h = harness(outage({retryDelaySeconds: 60, maxRetries: 120, context: {instagram_status: 'IN_PROGRESS'}}));
    await runPostPublish(post.id, h.deps);
    expect(await context(post.id)).toMatchObject({processing_retry_count: 1, max_retries: 120, retry_delay_seconds: 60, instagram_status: 'IN_PROGRESS'});
    expect(await context(post.id)).not.toHaveProperty('retry_count');
    expect(h.enqueue).toHaveBeenCalledWith(post.id, 1, 60_000);
  });

  it('keeps counting a processing reschedule against its own policy and fails at its limit', async () => {
    const {post} = await seed({post: {errorContext: {processing_retry_count: 120, max_retries: 120, retry_delay_seconds: 60}}});
    await runPostPublish(post.id, harness(outage({retryDelaySeconds: 60, maxRetries: 120})).deps);
    expect((await reload(post.id)).publishStatus).toBe('failed');
  });

  it('does not let an unrelated outage inherit the processing retry policy', async () => {
    const {post} = await seed({post: {errorContext: {processing_retry_count: 50, max_retries: 120, retry_delay_seconds: 60}}});
    const h = harness(outage());
    await runPostPublish(post.id, h.deps);
    const ctx = (await context(post.id))!;
    expect(ctx).toMatchObject({processing_retry_count: 50, retry_count: 1});
    expect(ctx).not.toHaveProperty('max_retries');
    expect(h.enqueue).toHaveBeenCalledWith(post.id, 51, 600_000);
  });

  it('alternating processing reschedules and outages still exhausts the outage retries', async () => {
    const {post} = await seed();
    for (let round = 0; round < 6; round++) {
      await runPostPublish(post.id, harness(outage()).deps);
      await runPostPublish(post.id, harness(outage({retryDelaySeconds: 60, maxRetries: 120})).deps);
    }
    expect((await reload(post.id)).publishStatus).toBe('retrying');
    await runPostPublish(post.id, harness(outage()).deps);
    expect((await reload(post.id)).publishStatus).toBe('failed');
  });

  it('dispatches an outage after a processing reschedule under a new unique attempt', async () => {
    const {post} = await seed({post: {errorContext: {processing_retry_count: 3, retry_count: 2, max_retries: 120}}});
    const h = harness(outage());
    await runPostPublish(post.id, h.deps);
    expect(h.enqueue).toHaveBeenCalledWith(post.id, 3 + 3, 600_000);
    expect(publishJobId(post.id, 6)).not.toBe(publishJobId(post.id, 5));
  });

  it('restarts the outage retries of a status poll rescheduled before the counters were split', async () => {
    const {post} = await seed({post: {errorContext: {retry_count: 40, max_retries: 120, retry_delay_seconds: 60}}});
    await runPostPublish(post.id, harness(outage()).deps);
    expect(await context(post.id)).toMatchObject({processing_retry_count: 40, retry_count: 1});
    const next = await seed({post: {errorContext: {retry_count: 40, max_retries: 120, retry_delay_seconds: 60}}});
    await runPostPublish(next.post.id, harness(outage({retryDelaySeconds: 60, maxRetries: 120})).deps);
    expect(await context(next.post.id)).toMatchObject({processing_retry_count: 41, max_retries: 120});
  });

  it('keeps the resumable context when a later transient error carries none', async () => {
    const {post} = await seed({post: {errorContext: {instagram_workflow: {stage: 'final_container', container_id: 'c-1'}, instagram_status: 'IN_PROGRESS'}}});
    await runPostPublish(post.id, harness(outage()).deps);
    expect(await context(post.id)).toMatchObject({instagram_workflow: {container_id: 'c-1'}, instagram_status: 'IN_PROGRESS', retry_count: 1});
  });

  it('fails with the failure the platform gave once its retries are spent', async () => {
    const {post} = await seed({post: {errorContext: {processing_retry_count: 120, max_retries: 120, retry_delay_seconds: 60}}});
    const failure = new InstagramPublishError({userMessage: 'Media could not be processed', category: 'media_format', platformErrorCode: '2207026'});
    await runPostPublish(post.id, harness(outage({retryDelaySeconds: 60, maxRetries: 120, failure})).deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'failed', errorMessage: 'Media could not be processed'});
    expect(await context(post.id)).toMatchObject({platform_error_code: '2207026'});
  });

  it('settles a checkpointed publish once it resumes and succeeds', async () => {
    const {post} = await seed({post: {publishStatus: 'retrying', errorContext: {retry_count: 2, instagram_workflow: {stage: 'final_container', container_id: 'c-1'}}}});
    await runPostPublish(post.id, harness().deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'published', status: 'published', errorContext: null});
  });
});

describe('a network limit', () => {
  const limit = (retryAt: Date | null = null) => () => {
    const error = new InstagramPublishError({userMessage: 'Daily publishing limit reached. Please try again tomorrow.', category: 'rate_limit', platformErrorCode: '2207042'});
    error.retryAt = retryAt;
    throw error;
  };

  it('waits an hour instead of failing, and keeps the thread checkpoint', async () => {
    const {post} = await seed({post: {errorContext: {thread_progress: [{hash: 'a', id: 'media-1'}]}}});
    const before = Date.now();
    await runPostPublish(post.id, harness(limit()).deps);
    const waiting = await reload(post.id);
    expect(waiting).toMatchObject({publishStatus: 'retrying', status: 'publishing', errorMessage: 'Daily publishing limit reached. Please try again tomorrow.'});
    expect(waiting.retryAt!.getTime() - before).toBeGreaterThanOrEqual(3_600_000 - 5000);
    expect(waiting.errorContext).toMatchObject({category: 'rate_limit', platform_error_code: '2207042', limit_retries: 1, thread_progress: [{id: 'media-1'}]});
  });

  it('lets a later reset time from the network win over the backoff, capped at 24 hours', async () => {
    const {post} = await seed();
    await runPostPublish(post.id, harness(limit(new Date(Date.now() + 5 * 3_600_000))).deps);
    const waited = (await reload(post.id)).retryAt!.getTime() - Date.now();
    expect(waited).toBeGreaterThan(4.9 * 3_600_000);
    const far = await seed();
    await runPostPublish(far.post.id, harness(limit(new Date(Date.now() + 90 * 3_600_000))).deps);
    expect((await reload(far.post.id)).retryAt!.getTime() - Date.now()).toBeLessThanOrEqual(24 * 3_600_000);
  });

  it('retries after 1 h, 2 h and 4 h, then fails with the network message', async () => {
    const {post} = await seed();
    const expected = [3600, 7200, 14400];
    for (const seconds of expected) {
      const before = Date.now();
      await prisma.post.update({where: {id: post.id}, data: {retryAt: null}});
      await runPostPublish(post.id, harness(limit()).deps);
      const waiting = await reload(post.id);
      expect(waiting.publishStatus).toBe('retrying');
      expect(Math.round((waiting.retryAt!.getTime() - before) / 1000)).toBeGreaterThanOrEqual(seconds - 5);
    }
    await prisma.post.update({where: {id: post.id}, data: {retryAt: null}});
    await runPostPublish(post.id, harness(limit()).deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'failed', status: 'failed', errorMessage: 'Daily publishing limit reached. Please try again tomorrow.', retryAt: null});
  });

  it('publishes on the next attempt once the limit lifts', async () => {
    const {post} = await seed();
    await runPostPublish(post.id, harness(limit()).deps);
    await prisma.post.update({where: {id: post.id}, data: {retryAt: null}});
    await runPostPublish(post.id, harness().deps);
    expect(await reload(post.id)).toMatchObject({publishStatus: 'published', retryAt: null});
  });

  it('does nothing when the job runs before retry_at', async () => {
    const {post} = await seed();
    await runPostPublish(post.id, harness(limit()).deps);
    const h = harness();
    await runPostPublish(post.id, h.deps);
    expect(h.publish).not.toHaveBeenCalled();
    expect((await reload(post.id)).publishStatus).toBe('retrying');
  });

  it('fails a permanent refusal at once', async () => {
    const {post} = await seed();
    await runPostPublish(post.id, harness(() => { throw new InstagramPublishError({userMessage: 'Account restricted', category: 'permission', platformErrorCode: '2207050'}); }).deps);
    expect((await reload(post.id)).publishStatus).toBe('failed');
  });

  it('resumes after the live segments of a thread refused for a limit midway, posting nothing twice', async () => {
    const {post} = await seed({post: {meta: {thread_replies: [{text: 'First comment', media: []}]}}});
    let seen: unknown = null;
    const first = harness(async () => {
      throw Object.assign(new InstagramPublishError({userMessage: 'Slow down', category: 'rate_limit'}), {});
    });
    await prisma.post.update({where: {id: post.id}, data: {errorContext: {thread_progress: [{hash: 'root', id: 'media-1', url: null}]}}});
    await runPostPublish(post.id, first.deps);
    await prisma.post.update({where: {id: post.id}, data: {retryAt: null}});
    const second = harness(post_ => { seen = (post_ as {errorContext: unknown}).errorContext; return {id: 'media-1', url: null, thread_reply_ids: ['c-1']}; });
    await runPostPublish(post.id, second.deps);
    expect(seen).toMatchObject({thread_progress: [{id: 'media-1'}]});
    expect((await reload(post.id)).threadReplyIds).toEqual(['c-1']);
  });
});

describe('failed hook', () => {
  it('fails a post whose job died, with a generic message', async () => {
    const {post} = await seed();
    await failPublishJob(post.id, new Error('secret internals'));
    expect(await reload(post.id)).toMatchObject({publishStatus: 'failed', status: 'failed', errorMessage: 'An unexpected error occurred while publishing. Please try again.'});
    expect(await context(post.id)).toMatchObject({category: 'job_failed'});
  });

  it('shows a vetted message as it is', async () => {
    const {post} = await seed();
    await failPublishJob(post.id, new InstagramPublishError({userMessage: 'Vetted', category: 'unknown'}));
    expect((await reload(post.id)).errorMessage).toBe('Vetted');
  });

  it('skips posts that are already failed, published or waiting for a limit', async () => {
    const failed = await seed({post: {publishStatus: 'failed', errorMessage: 'first'}});
    const published = await seed({post: {publishStatus: 'published'}});
    const waiting = await seed({post: {publishStatus: 'retrying', retryAt: new Date(Date.now() + 3_600_000)}});
    for (const {post} of [failed, published, waiting]) await failPublishJob(post.id, new Error('x'));
    expect((await reload(failed.post.id)).errorMessage).toBe('first');
    expect((await reload(published.post.id)).publishStatus).toBe('published');
    expect((await reload(waiting.post.id)).publishStatus).toBe('retrying');
  });
});

describe('one publish of a post at a time', () => {
  it('holds a per-post lock that another attempt cannot take until it is released', async () => {
    const postId = randomUUID();
    const first = await acquirePostLock(postId);
    expect(first).not.toBeNull();
    expect(await acquirePostLock(postId)).toBeNull();
    expect(await acquirePostLock(randomUUID())).not.toBeNull();
    await releasePostLock(postId, 'not-the-owner');
    expect(await acquirePostLock(postId)).toBeNull();
    await releasePostLock(postId, first!);
    const again = await acquirePostLock(postId);
    expect(again).not.toBeNull();
    await releasePostLock(postId, again!);
    await redis.del(`social-publish:${postId}`);
  });

  it('builds a unique job id from the post and the attempt', () => {
    expect(publishJobId('p1', 0)).toBe('p1.0');
    expect(publishJobId('p1', 1001)).not.toBe(publishJobId('p1', 1));
  });
});
