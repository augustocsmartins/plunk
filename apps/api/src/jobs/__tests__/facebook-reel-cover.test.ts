import {randomUUID} from 'node:crypto';

import {DelayedError} from 'bullmq';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {MediaTransforms} from '../../services/media/MediaTransforms.js';
import {FACEBOOK_COVER_FAILURE, FACEBOOK_COVER_WARNING, coverDelayAfter, isAwaitingCover} from '../../services/publishing/FacebookCover.js';
import {FACEBOOK_FACTORY} from '../../services/publishing/FacebookFactory.js';
import {FacebookPublisher} from '../../services/publishing/FacebookPublisher.js';
import {GraphClient} from '../../services/publishing/GraphClient.js';
import {defaultPublisherRegistry} from '../../services/publishing/PublisherRegistry.js';
import type {PublishPostRow} from '../../services/publishing/NetworkPublisher.js';
import type {PostContext} from '../../services/publishing/PublishCheckpoint.js';
import {PlatformUnavailableError, TokenExpiredError} from '../../services/publishing/PublishErrors.js';
import {dropped, fail, FACEBOOK_BASE, graphError, MEDIA_BASE, ok, type Reply, scriptedGraph, TRANSFORMS} from '../../services/publishing/__tests__/harness.js';
import {
  applyReelCover,
  type CoverJobDeps,
  type CoverPost,
  checkReelCover,
  FACEBOOK_COVER_APPLY_JOB,
  FACEBOOK_COVER_CHECK_JOB,
  facebookCoverJobs,
  giveUpReelCover,
} from '../facebook-reel-cover.js';

const queue = vi.hoisted(() => ({add: vi.fn(async () => undefined)}));
vi.mock('../../services/S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`, headObject: vi.fn(), readObjectRange: vi.fn()}));
vi.mock('../../services/publishing/PostPublishQueue.js', async importOriginal => ({...(await importOriginal<typeof import('../../services/publishing/PostPublishQueue.js')>()), sharedPostPublishQueue: () => queue}));

const prisma = getPrismaClient();
const STATUS = 'GET /video_123';
const THUMBNAILS = 'POST /video_123/thumbnails';
const COVER_URL = `${MEDIA_BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1440/medias/cover.png`;
const COVER_SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'pages_read_user_content', 'pages_manage_engagement'];
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1]);
const status = (videoStatus: string): Reply => ok({status: {video_status: videoStatus}});
const bad = (code: number, extra: Record<string, unknown> = {}, headers?: Record<string, string>): Reply => ({status: 400, body: {error: {message: 'Limit', type: 'OAuthException', code, ...extra}}, headers});
const gateway: Reply = {status: 502, body: '<html>Bad gateway</html>'};

const reelPost = (overrides: Partial<CoverPost> = {}): CoverPost => ({
  id: 'post-1',
  publishStatus: 'published',
  platformPostId: 'video_123',
  contentType: 'facebook_reel',
  errorContext: null,
  media: [{id: 'video-1', path: 'medias/video.mp4', url: 'https://cdn.test/medias/video.mp4', type: 'video', mime_type: 'video/mp4', meta: {cover_source: 'image', cover: {id: 'cover-1', path: 'medias/cover.png', url: 'https://cdn.test/medias/cover.png', type: 'image', mime_type: 'image/png', size: 5000}}}],
  socialAccount: {status: 'CONNECTED', metaLogin: 'INSTAGRAM', scopes: COVER_SCOPES},
  ...overrides,
});

function setup(script: Record<string, Reply | Reply[]>, options: {post?: CoverPost; cover?: () => Response | Promise<Response>; enabled?: boolean; credentials?: () => Promise<void>} = {}) {
  const store = {post: options.post ?? reelPost()};
  const graph = scriptedGraph(script);
  const fetch = graph.fetch as unknown as typeof globalThis.fetch;
  const forms: Array<Record<string, unknown>> = [];
  const formFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.body instanceof FormData) {
      const form: Record<string, unknown> = {};
      for (const [key, value] of init.body.entries()) form[key] = typeof value === 'string' ? value : {file: value.name, head: [...new Uint8Array(await value.arrayBuffer()).slice(0, 2)]};
      forms.push(form);
    }
    return fetch(input, {...init, body: typeof init?.body === 'string' ? init.body : undefined});
  }) as unknown as typeof globalThis.fetch;
  const coverFetch = (async () => (options.cover ? options.cover() : new Response(JPEG, {status: 200}))) as unknown as typeof globalThis.fetch;
  const publisher = new FacebookPublisher({client: new GraphClient('page-token', {fetch: formFetch, sleep: async () => undefined, retryDelayMs: 0, attempts: 1}), baseUrl: FACEBOOK_BASE, transforms: new MediaTransforms(TRANSFORMS), fetch: coverFetch});
  const enqueueApply = vi.fn(async () => undefined);
  const deps: CoverJobDeps = {
    loadPost: async () => (store.post === null ? null : structuredClone(store.post)),
    writeContext: async (_id, context) => void (store.post.errorContext = context),
    api: async () => {
      await options.credentials?.();
      return publisher;
    },
    enqueueApply,
    coverEnabled: () => options.enabled ?? true,
  };
  const context = () => (store.post.errorContext ?? null) as PostContext | null;
  const failure = () => (context()?.[FACEBOOK_COVER_FAILURE] ?? null) as Record<string, unknown> | null;
  const warned = () => context()?.[FACEBOOK_COVER_WARNING] === true;
  return {store, graph, deps, enqueueApply, context, failure, warned, forms};
}

// Ported from TryPost: tests/Feature/Jobs/SetFacebookReelCoverTest.php (29 cases).
describe('waiting for the reel', () => {
  it('hands the cover to the job that sends it once Facebook has processed the Reel, asking no thumbnail', async () => {
    const env = setup({[STATUS]: status('ready')});
    expect(await checkReelCover('post-1', 1, env.deps)).toBe('done');
    expect(env.enqueueApply).toHaveBeenCalledWith('post-1');
    expect(env.graph.count(THUMBNAILS)).toBe(0);
  });

  it.each(['processing', 'upload_complete'])('checks again a minute later while the Reel is %s, with no warning', async videoStatus => {
    const env = setup({[STATUS]: status(videoStatus)});
    expect(await checkReelCover('post-1', 1, env.deps)).toEqual({release: 60});
    expect(env.enqueueApply).not.toHaveBeenCalled();
    expect(env.warned()).toBe(false);
  });

  it.each([
    ['a server error', {status: 503, body: ''} as Reply],
    ['Facebook unreachable', dropped],
  ])('checks again a minute later when the status read fails for now (%s)', async (_name, reply) => {
    const env = setup({[STATUS]: reply});
    expect(await checkReelCover('post-1', 1, env.deps)).toEqual({release: 60});
    expect(env.enqueueApply).not.toHaveBeenCalled();
    expect(env.warned()).toBe(false);
  });

  it('leaves, after the last check, a warning that says what kept failing', async () => {
    const env = setup({[STATUS]: gateway});
    expect(await checkReelCover('post-1', 1, env.deps)).toEqual({release: 60});
    expect(env.warned()).toBe(false);
    expect(await checkReelCover('post-1', 30, env.deps)).toBe('done');
    expect(env.warned()).toBe(true);
    expect(env.failure()).toMatchObject({reason: 'still_processing', http_status: 502});
  });

  it('keeps no failure for a Reel that is ready after a status read failed for now', async () => {
    const env = setup({[STATUS]: [gateway, status('ready')]});
    expect(await checkReelCover('post-1', 1, env.deps)).toEqual({release: 60});
    expect(await checkReelCover('post-1', 2, env.deps)).toBe('done');
    expect(env.enqueueApply).toHaveBeenCalled();
    expect(env.failure()).toBeNull();
    expect(env.context()).toBeNull();
  });

  it.each(['error', 'expired'])('leaves a warning for a Reel Facebook could not process (%s)', async videoStatus => {
    const env = setup({[STATUS]: status(videoStatus)});
    expect(await checkReelCover('post-1', 1, env.deps)).toBe('done');
    expect(env.enqueueApply).not.toHaveBeenCalled();
    expect(env.warned()).toBe(true);
    expect(env.failure()).toMatchObject({reason: 'processing_failed'});
  });

  it('leaves a warning, since it may be a lost permission and not a deletion, for a Reel Facebook cannot load', async () => {
    const env = setup({[STATUS]: bad(100, {message: 'Unsupported get request. Object with ID video_123 does not exist, cannot be loaded due to missing permissions', type: 'GraphMethodException', error_subcode: 33})});
    expect(await checkReelCover('post-1', 1, env.deps)).toBe('done');
    expect(env.enqueueApply).not.toHaveBeenCalled();
    expect(env.failure()).toMatchObject({reason: 'refused', platform_error_code: '100'});
    expect(String(env.failure()!.raw_response)).toContain('cannot be loaded due to missing permissions');
  });

  it('leaves a warning at once, instead of checking again, when the page token expired', async () => {
    const env = setup({[STATUS]: bad(190, {message: 'Error validating access token'})});
    expect(await checkReelCover('post-1', 1, env.deps)).toBe('done');
    expect(env.failure()).toEqual({reason: 'token_expired'});
    expect(env.warned()).toBe(true);
  });

  it('leaves a warning at once when the credentials of the channel are refused', async () => {
    const env = setup({}, {credentials: async () => Promise.reject(new TokenExpiredError('refused'))});
    expect(await checkReelCover('post-1', 1, env.deps)).toBe('done');
    expect(env.failure()).toEqual({reason: 'token_expired'});
  });

  it('checks again when the credentials cannot be resolved for now', async () => {
    const env = setup({}, {credentials: async () => Promise.reject(new PlatformUnavailableError('Facebook API did not answer'))});
    expect(await checkReelCover('post-1', 1, env.deps)).toEqual({release: 60});
  });

  it('leaves a warning, without asking Facebook, for a channel without the Reel cover scopes', async () => {
    const env = setup({}, {post: reelPost({socialAccount: {status: 'CONNECTED', metaLogin: 'INSTAGRAM', scopes: COVER_SCOPES.slice(0, 3)}})});
    await checkReelCover('post-1', 1, env.deps);
    expect(env.graph.calls).toHaveLength(0);
    expect(env.warned()).toBe(true);
    expect(env.failure()).toEqual({reason: 'no_permission'});
  });

  it.each([[null], [[]]])('still gives its cover to a channel whose granted scopes are unknown (%j)', async scopes => {
    const env = setup({[STATUS]: status('ready')}, {post: reelPost({socialAccount: {status: 'CONNECTED', metaLogin: 'INSTAGRAM', scopes}})});
    expect(await checkReelCover('post-1', 1, env.deps)).toBe('done');
    expect(env.enqueueApply).toHaveBeenCalled();
  });

  it('leaves a warning, without asking Facebook, for a channel that is no longer connected', async () => {
    const env = setup({}, {post: reelPost({socialAccount: {status: 'TOKEN_EXPIRED', metaLogin: 'INSTAGRAM', scopes: COVER_SCOPES}})});
    await checkReelCover('post-1', 1, env.deps);
    expect(env.graph.calls).toHaveLength(0);
    expect(env.failure()).toEqual({reason: 'not_connected'});
  });

  it('asks Facebook nothing for a Reel without a cover', async () => {
    const env = setup({}, {post: reelPost({media: [{id: 'v', type: 'video', meta: {}}]})});
    await checkReelCover('post-1', 1, env.deps);
    expect(env.graph.calls).toHaveLength(0);
    expect(env.enqueueApply).not.toHaveBeenCalled();
    expect(env.warned()).toBe(false);
  });

  it('keeps a warning for a Reel still processing after thirty minutes of checks, and ends quietly for a deleted post', async () => {
    const env = setup({});
    await giveUpReelCover('post-1', 'still_processing', env.deps);
    expect(env.warned()).toBe(true);
    expect(env.failure()).toEqual({reason: 'still_processing'});

    const gone = setup({});
    gone.deps.loadPost = async () => null;
    await expect(giveUpReelCover('post-1', 'still_processing', gone.deps)).resolves.toBeUndefined();
    expect(await checkReelCover('post-1', 1, gone.deps)).toBe('done');
    expect(await applyReelCover('post-1', 1, gone.deps)).toBe('done');
  });

  it('sets no cover and warns about none when the install turned the Reel cover off, even for a saved cover', async () => {
    const env = setup({}, {enabled: false});
    expect(isAwaitingCover(env.store.post, false)).toBe(false);
    expect(await checkReelCover('post-1', 1, env.deps)).toBe('done');
    expect(await applyReelCover('post-1', 1, env.deps)).toBe('done');
    expect(env.graph.calls).toHaveLength(0);
    expect(env.enqueueApply).not.toHaveBeenCalled();
    expect(env.warned()).toBe(false);
  });
});

describe('sending the cover', () => {
  it('sends the cover to Facebook as the preferred thumbnail of the Reel, as the edge JPEG', async () => {
    const env = setup({[THUMBNAILS]: ok({success: true})});
    expect(await applyReelCover('post-1', 1, env.deps)).toBe('done');
    expect(env.forms).toEqual([{is_preferred: 'true', source: {file: 'cover.jpg', head: [0xff, 0xd8]}}]);
    expect(env.warned()).toBe(false);
    expect(env.graph.last(THUMBNAILS).headers.Authorization).toBe('Bearer page-token');
  });

  it('leaves a warning, with the reel published, for a cover Facebook refuses', async () => {
    const env = setup({[THUMBNAILS]: bad(100, {message: 'Invalid parameter'})});
    expect(await applyReelCover('post-1', 1, env.deps)).toBe('done');
    expect(env.warned()).toBe(true);
    expect(env.failure()).toMatchObject({reason: 'refused', platform_error_code: '100'});
    expect(String(env.failure()!.raw_response)).toContain('Invalid parameter');
    expect(env.store.post.publishStatus).toBe('published');
  });

  it.each([
    ['a gateway error', {[THUMBNAILS]: gateway}, true],
    ['a server error', {[THUMBNAILS]: bad(2, {message: 'Service temporarily unavailable', is_transient: true})}, true],
    ['facebook unreachable', {[THUMBNAILS]: dropped}, true],
    ['a page rate limit', {[THUMBNAILS]: bad(80001)}, true],
  ])('tries again a minute later, with no warning, after a failure Facebook may get over (%s)', async (_name, script, asksFacebook) => {
    const env = setup(script as Record<string, Reply>);
    expect(await applyReelCover('post-1', 1, env.deps)).toEqual({release: coverDelayAfter(1)});
    expect(env.graph.count(THUMBNAILS) > 0).toBe(asksFacebook);
    expect(env.warned()).toBe(false);
    expect(env.failure()).not.toBeNull();
  });

  it('tries again when the cover does not download, without asking Facebook', async () => {
    const env = setup({}, {cover: () => new Response('', {status: 404})});
    expect(await applyReelCover('post-1', 1, env.deps)).toEqual({release: 60});
    expect(env.graph.count(THUMBNAILS)).toBe(0);
    expect(env.warned()).toBe(false);
    expect(env.failure()).not.toBeNull();
  });

  it.each([[1, 60], [2, 120], [3, 300], [4, 600]])('waits longer after each failed try (after try %i, %i seconds)', async (attempt, seconds) => {
    const env = setup({[THUMBNAILS]: gateway});
    expect(await applyReelCover('post-1', attempt, env.deps)).toEqual({release: seconds});
  });

  it('waits until Facebook says the page regains access after a page rate limit', async () => {
    const usage = JSON.stringify({page_123: [{type: 'pages', estimated_time_to_regain_access: 30}]});
    const env = setup({[THUMBNAILS]: bad(80001, {}, {'X-Business-Use-Case-Usage': usage})});
    const outcome = await applyReelCover('post-1', 1, env.deps);
    expect(outcome).toMatchObject({release: expect.any(Number)});
    expect((outcome as {release: number}).release).toBeGreaterThanOrEqual(30 * 60 - 2);
    expect((outcome as {release: number}).release).toBeLessThanOrEqual(30 * 60);
  });

  it.each([341, 613, 1349125])('waits for its reset before trying again after code %i, which Facebook does not count as transient', async code => {
    const usage = JSON.stringify({page_123: [{type: 'pages', estimated_time_to_regain_access: 20}]});
    const env = setup({[THUMBNAILS]: bad(code, {}, {'X-Business-Use-Case-Usage': usage})});
    const outcome = (await applyReelCover('post-1', 1, env.deps)) as {release: number};
    expect(outcome.release).toBeGreaterThanOrEqual(20 * 60 - 2);
    expect(outcome.release).toBeLessThanOrEqual(20 * 60);
    expect(env.warned()).toBe(false);
    expect(env.failure()).toMatchObject({category: 'rate_limit', platform_error_code: String(code)});
  });

  it('never waits longer than an hour for a reset', () => {
    expect(coverDelayAfter(1, 5 * 3600)).toBe(3600);
    expect(coverDelayAfter(4, 10)).toBe(600);
  });

  it('leaves, on the last try, a warning that says what kept failing', async () => {
    const env = setup({[THUMBNAILS]: gateway});
    expect(await applyReelCover('post-1', 5, env.deps)).toBe('done');
    expect(env.warned()).toBe(true);
    expect(env.failure()).toMatchObject({reason: 'gave_up', http_status: 502});
    expect(String(env.failure()!.detail)).toContain('Bad gateway');
  });

  it('keeps no failure for a cover that goes on after a failed try', async () => {
    const env = setup({[THUMBNAILS]: [gateway, ok({success: true})]});
    expect(await applyReelCover('post-1', 1, env.deps)).toEqual({release: 60});
    expect(env.failure()).not.toBeNull();
    expect(await applyReelCover('post-1', 2, env.deps)).toBe('done');
    expect(env.failure()).toBeNull();
    expect(env.warned()).toBe(false);
  });

  it('leaves a warning at once, without asking Facebook, for a cover that cannot be made a JPEG', async () => {
    const env = setup({[THUMBNAILS]: ok({success: true})}, {cover: () => new Response('not an image', {status: 200})});
    expect(await applyReelCover('post-1', 1, env.deps)).toBe('done');
    expect(env.graph.count(THUMBNAILS)).toBe(0);
    expect(env.failure()).toMatchObject({reason: 'invalid_image', category: 'media_format'});
  });

  it('leaves a warning at once when the page token expired while the cover was sent', async () => {
    const env = setup({[THUMBNAILS]: bad(190, {message: 'Error validating access token'})});
    expect(await applyReelCover('post-1', 1, env.deps)).toBe('done');
    expect(env.warned()).toBe(true);
    expect(env.failure()).toEqual({reason: 'token_expired'});
  });

  it('leaves a warning, without asking Facebook, for a channel that lost the cover scopes since the Reel was ready', async () => {
    const env = setup({}, {post: reelPost({socialAccount: {status: 'CONNECTED', metaLogin: 'INSTAGRAM', scopes: COVER_SCOPES.slice(0, 3)}})});
    await applyReelCover('post-1', 1, env.deps);
    expect(env.graph.calls).toHaveLength(0);
    expect(env.failure()).toEqual({reason: 'no_permission'});
  });

  it('keeps the other keys of the error context when it records a warning', async () => {
    const env = setup({[THUMBNAILS]: bad(100)}, {post: reelPost({errorContext: {thread_progress: ['x']}})});
    await applyReelCover('post-1', 1, env.deps);
    expect(env.context()).toMatchObject({thread_progress: ['x'], [FACEBOOK_COVER_WARNING]: true});
  });
});

describe('the jobs on the Facebook queue', () => {
  const fakeJob = (name: string, data: Record<string, unknown>) => ({name, data, updateData: vi.fn(async () => undefined), moveToDelayed: vi.fn(async () => undefined)});

  it('moves a check that must run again to delayed with the next try, and ends the run as delayed', async () => {
    const env = setup({[STATUS]: status('processing')});
    const job = fakeJob(FACEBOOK_COVER_CHECK_JOB, {postId: 'post-1', attempt: 3});
    const jobs = facebookCoverJobs(() => env.deps);
    const before = Date.now();
    await expect(jobs[FACEBOOK_COVER_CHECK_JOB]!(job as never, 'token')).rejects.toBeInstanceOf(DelayedError);
    expect(job.updateData).toHaveBeenCalledWith({postId: 'post-1', attempt: 4});
    expect(job.moveToDelayed.mock.calls[0]![0]).toBeGreaterThanOrEqual(before + 60_000);
    expect(job.moveToDelayed.mock.calls[0]![1]).toBe('token');
  });

  it('finishes a job that has nothing left to do', async () => {
    const env = setup({[STATUS]: status('ready')});
    const job = fakeJob(FACEBOOK_COVER_CHECK_JOB, {postId: 'post-1', attempt: 1});
    await expect(facebookCoverJobs(() => env.deps)[FACEBOOK_COVER_CHECK_JOB]!(job as never)).resolves.toBeUndefined();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  it('gives up with a warning when a job dies of something nobody expected, and lets the queue see the failure', async () => {
    const env = setup({}, {credentials: async () => Promise.reject(new Error('boom'))});
    const job = fakeJob(FACEBOOK_COVER_APPLY_JOB, {postId: 'post-1', attempt: 1});
    await expect(facebookCoverJobs(() => env.deps)[FACEBOOK_COVER_APPLY_JOB]!(job as never)).rejects.toThrow('boom');
    expect(env.failure()).toEqual({reason: 'gave_up'});
  });

  it('is registered on the Facebook row, which now publishes', () => {
    const factory = defaultPublisherRegistry().get('FACEBOOK')!;
    expect(factory.implemented).toBe(true);
    expect(Object.keys(factory.jobs ?? {}).sort()).toEqual([FACEBOOK_COVER_APPLY_JOB, FACEBOOK_COVER_CHECK_JOB]);
  });
});

// The job's side (TryPost PublishToSocialPlatformTest, over the Facebook row of the registry).
describe('after a Facebook post went out', () => {
  let workspaceId: string;
  beforeEach(async () => {
    queue.add.mockClear();
    workspaceId = (await factories.createUserWithWorkspace()).workspace.id;
  });

  const seed = async (contentType: string, media: unknown[]) => {
    const account = await prisma.socialAccount.create({data: {workspaceId, platform: 'FACEBOOK', platformUserId: `page-${randomUUID()}`, username: 'page', accessToken: 'enc', scopes: COVER_SCOPES} as never});
    return prisma.post.create({data: {workspaceId, socialAccountId: account.id, platform: 'FACEBOOK', contentType, content: 'Hello', status: 'publishing', publishStatus: 'published', media: media as never, meta: {}} as never, include: {socialAccount: true, medias: {select: {path: true}}}});
  };
  const cover = {id: 'cover', path: 'media/cover.jpg', url: 'https://example.com/media/cover.jpg', type: 'image', mime_type: 'image/jpeg'};
  const videoWith = (withCover: boolean) => [{id: 'video', path: 'media/video.mp4', url: 'https://example.com/media/video.mp4', type: 'video', mime_type: 'video/mp4', meta: withCover ? {cover} : {}}];

  it.each([
    ['a Reel with a cover image', 'facebook_reel', true, true],
    ['a Reel without one', 'facebook_reel', false, false],
    ['a feed video, whose cover went with the upload', 'facebook_post', true, false],
  ])('sets the cover a minute later for %s: %s', async (_name, contentType, hasCover, sets) => {
    const post = await seed(contentType, videoWith(hasCover));
    await FACEBOOK_FACTORY.afterPublish!(post as unknown as PublishPostRow, {id: 'video_123', url: 'https://www.facebook.com/reel/video_123'});
    if (!sets) return expect(queue.add).not.toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledWith(FACEBOOK_COVER_CHECK_JOB, {postId: post.id, attempt: 1}, expect.objectContaining({delay: 60_000, jobId: `${FACEBOOK_COVER_CHECK_JOB}.${post.id}`}));
  });

  it('keeps a feed video published with a cover warning, and why, next to the publication', async () => {
    const post = await seed('facebook_post', videoWith(true));
    await FACEBOOK_FACTORY.afterPublish!(post as unknown as PublishPostRow, {id: 'video_123', url: null, facebook_cover_warning: true, facebook_cover_failure: {reason: 'not_downloaded', category: 'server_error'}});
    const stored = await prisma.post.findUniqueOrThrow({where: {id: post.id}});
    expect(stored.errorContext).toEqual({[FACEBOOK_COVER_WARNING]: true, [FACEBOOK_COVER_FAILURE]: {reason: 'not_downloaded', category: 'server_error'}});
    expect(stored.publishStatus).toBe('published');
    expect(queue.add).not.toHaveBeenCalled();
  });
});
