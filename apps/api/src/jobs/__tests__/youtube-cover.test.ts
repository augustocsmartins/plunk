import {randomUUID} from 'node:crypto';

import {DelayedError} from 'bullmq';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {MediaTransforms} from '../../services/media/MediaTransforms.js';
import {coverDelayAfter} from '../../services/publishing/FacebookCover.js';
import type {PostContext} from '../../services/publishing/PublishCheckpoint.js';
import type {PublishPostRow} from '../../services/publishing/NetworkPublisher.js';
import {PlatformUnavailableError, TokenExpiredError} from '../../services/publishing/PublishErrors.js';
import {defaultPublisherRegistry} from '../../services/publishing/PublisherRegistry.js';
import {CALL_TIMEOUT_MS, YouTubePublisher} from '../../services/publishing/YouTubePublisher.js';
import {YOUTUBE_FACTORY} from '../../services/publishing/YouTubeFactory.js';
import {thumbnailWarningOf, YOUTUBE_THUMBNAIL_WARNING} from '../../services/publishing/YouTubeCover.js';
import {JOB_TIMEOUT_MS} from '../../services/publishing/PostPublishQueue.js';
import {
  applyCover,
  checkCover,
  type CoverJobDeps,
  type CoverPost,
  giveUpCover,
  YOUTUBE_COVER_APPLY_JOB,
  YOUTUBE_COVER_CHECK_JOB,
  youtubeCoverJobs,
} from '../youtube-cover.js';

const queue = vi.hoisted(() => ({add: vi.fn(async () => undefined)}));
vi.mock('../../services/S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`, headObject: vi.fn(), readObjectRange: vi.fn()}));
vi.mock('../../services/publishing/PostPublishQueue.js', async importOriginal => ({...(await importOriginal<typeof import('../../services/publishing/PostPublishQueue.js')>()), sharedPostPublishQueue: () => queue}));

const prisma = getPrismaClient();
const MEDIA = 'https://media.example.com';
const API = 'https://www.googleapis.com';
const VIDEOS = `GET ${API}/youtube/v3/videos`;
const THUMBNAILS = `POST ${API}/upload/youtube/v3/thumbnails/set`;
const COVER_URL = `${MEDIA}/medias/cover.jpg`;
const WEBP_COVER = `${MEDIA}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1920/medias/cover.webp`;
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const TRANSFORMS = {transformBaseUrl: MEDIA, storyComposerUrl: 'https://story.example.workers.dev'};

interface Reply {
  status?: number;
  body?: unknown;
  bytes?: Uint8Array;
  headers?: Record<string, string>;
  drop?: true;
}
const processing = (state: string): Reply => ({body: {items: [{id: 'short-id', processingDetails: {processingStatus: state}}]}});
const refused = (status: number, reason = 'refused'): Reply => ({status, body: {error: {code: status, message: 'refused', errors: [{reason}]}}});
const backend: Reply = {status: 503, body: {error: {code: 503, message: 'backend'}}};
const done: Reply = {body: {kind: 'youtube#thumbnailSetResponse', items: []}};

const cover = (extra: Record<string, unknown> = {}) => ({id: 'cover-1', path: 'medias/cover.jpg', url: COVER_URL, type: 'image', mime_type: 'image/jpeg', ...extra});
const shortPost = (overrides: Partial<CoverPost> = {}): CoverPost => ({
  id: 'post-1',
  origin: 'plunk',
  publishStatus: 'published',
  platformPostId: 'short-id',
  errorContext: null,
  media: [{id: 'video-1', path: 'medias/video.mp4', url: `${MEDIA}/medias/video.mp4`, type: 'video', mime_type: 'video/mp4', meta: {cover_source: 'image', cover: cover()}}],
  socialAccount: {status: 'CONNECTED'},
  ...overrides,
});

function setup(script: Record<string, Reply | Reply[]>, options: {post?: CoverPost; credentials?: () => Promise<void>; cover?: Reply} = {}) {
  const store = {post: options.post ?? shortPost()};
  const calls: Array<{key: string; url: string; headers: Record<string, string>; bytes: Uint8Array | null}> = [];
  const queues = new Map(Object.entries(script).map(([key, replies]) => [key, Array.isArray(replies) ? [...replies] : [replies]]));
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? 'GET'} ${url.origin}${url.pathname}`;
    calls.push({key, url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, bytes: init?.body instanceof Uint8Array ? init.body : null});
    let reply: Reply;
    if (key.startsWith('GET ') && (String(input).startsWith(MEDIA))) reply = options.cover ?? {bytes: JPEG};
    else {
      const queue = queues.get(key);
      reply = queue === undefined ? refused(404, 'unscripted') : queue.length > 1 ? queue.shift()! : queue[0]!;
    }
    if (reply.drop) throw new TypeError('fetch failed');
    return new Response(reply.bytes ?? (reply.body === undefined ? '' : JSON.stringify(reply.body)), {status: reply.status ?? 200, headers: reply.headers});
  });
  const publisher = new YouTubePublisher({accessToken: 'yt-token', baseUrl: `${API}/youtube/v3`, fetch: fetch as unknown as typeof globalThis.fetch, transforms: new MediaTransforms(TRANSFORMS)});
  const enqueueApply = vi.fn(async () => undefined);
  const deps: CoverJobDeps = {
    loadPost: async () => (store.post === null ? null : structuredClone(store.post)),
    writeContext: async (_id, context) => void (store.post.errorContext = context),
    api: async () => {
      await options.credentials?.();
      return publisher;
    },
    enqueueApply,
  };
  const context = () => (store.post.errorContext ?? null) as PostContext | null;
  const warning = () => thumbnailWarningOf(context());
  return {store, calls, deps, enqueueApply, context, warning, asked: (key: string) => calls.filter(call => call.key === key)};
}

// Ported from TryPost: tests/Feature/Jobs/SetYouTubeCoverTest.php (26 cases).
describe('waiting for the video', () => {
  it('hands the cover to the job that sets it once the video is processed, asking no thumbnail', async () => {
    const env = setup({[VIDEOS]: processing('succeeded')});
    expect(await checkCover('post-1', 1, env.deps)).toBe('done');
    expect(env.enqueueApply).toHaveBeenCalledWith('post-1');
    expect(env.asked(THUMBNAILS)).toHaveLength(0);
  });

  it('checks again a minute later while the video is still processing', async () => {
    const env = setup({[VIDEOS]: processing('processing')});
    expect(await checkCover('post-1', 1, env.deps)).toEqual({release: 60});
    expect(env.enqueueApply).not.toHaveBeenCalled();
  });

  it.each([
    ['a server error', backend],
    ['YouTube unreachable', {drop: true} as Reply],
  ])('checks again a minute later when the status read fails for now (%s)', async (_name, reply) => {
    const env = setup({[VIDEOS]: reply});
    expect(await checkCover('post-1', 1, env.deps)).toEqual({release: 60});
    expect(env.warning()).toBeNull();
  });

  it.each(['failed', 'terminated'])('leaves the failed warning for a video YouTube could not process (%s)', async state => {
    const env = setup({[VIDEOS]: processing(state)});
    expect(await checkCover('post-1', 1, env.deps)).toBe('done');
    expect(env.warning()).toBe('failed');
    expect(env.enqueueApply).not.toHaveBeenCalled();
  });

  it('leaves no warning for a video YouTube no longer lists', async () => {
    const env = setup({[VIDEOS]: {body: {items: []}}});
    expect(await checkCover('post-1', 1, env.deps)).toBe('done');
    expect(env.warning()).toBeNull();
    expect(env.enqueueApply).not.toHaveBeenCalled();
  });

  it('leaves the failed warning at once, instead of checking again, when the token is revoked', async () => {
    const env = setup({}, {credentials: async () => Promise.reject(new TokenExpiredError('revoked'))});
    expect(await checkCover('post-1', 1, env.deps)).toBe('done');
    expect(env.warning()).toBe('failed');
  });

  it('checks again when the credentials cannot be resolved for now', async () => {
    const env = setup({}, {credentials: async () => Promise.reject(new PlatformUnavailableError('Google did not answer'))});
    expect(await checkCover('post-1', 1, env.deps)).toEqual({release: 60});
  });

  it('asks YouTube nothing for a post without a cover image', async () => {
    const env = setup({}, {post: shortPost({media: [{id: 'video-1', type: 'video', path: 'medias/video.mp4', meta: {}}]})});
    expect(await checkCover('post-1', 1, env.deps)).toBe('done');
    expect(env.calls).toHaveLength(0);
    expect(env.enqueueApply).not.toHaveBeenCalled();
  });

  it('asks YouTube nothing for a post that did not come from Plunk, or is not published', async () => {
    for (const post of [shortPost({origin: 'network'}), shortPost({publishStatus: 'failed'}), shortPost({platformPostId: null})]) {
      const env = setup({}, {post});
      expect(await checkCover('post-1', 1, env.deps)).toBe('done');
      expect(env.calls).toHaveLength(0);
    }
  });

  it('leaves the failed warning, without asking YouTube, for a channel that is no longer connected', async () => {
    const env = setup({}, {post: shortPost({socialAccount: {status: 'TOKEN_EXPIRED'}})});
    await checkCover('post-1', 1, env.deps);
    expect(env.warning()).toBe('failed');
    expect(env.calls).toHaveLength(0);
    const gone = setup({}, {post: shortPost({socialAccount: null})});
    await checkCover('post-1', 1, gone.deps);
    expect(gone.warning()).toBe('failed');
  });

  it('leaves the failed warning on the last of the thirty checks of a video still processing, at once', async () => {
    const env = setup({[VIDEOS]: processing('processing')});
    expect(await checkCover('post-1', 29, env.deps)).toEqual({release: 60});
    expect(await checkCover('post-1', 30, env.deps)).toBe('done');
    expect(env.warning()).toBe('failed');
  });

  it('leaves the failed warning when the job dies of something nobody expected', async () => {
    const env = setup({});
    await giveUpCover('post-1', env.deps);
    expect(env.warning()).toBe('failed');
  });

  it('lets a post deleted while its video was checked end quietly', async () => {
    const env = setup({});
    env.store.post = null as never;
    await expect(giveUpCover('post-1', env.deps)).resolves.toBeUndefined();
    expect(await checkCover('post-1', 1, env.deps)).toBe('done');
  });

  it('ends a status read for a video removed meanwhile (404) without a warning', async () => {
    const env = setup({[VIDEOS]: refused(404, 'videoNotFound')});
    expect(await checkCover('post-1', 1, env.deps)).toBe('done');
    expect(env.warning()).toBeNull();
  });

  it.each([
    [403, 'forbidden'],
    [429, 'daily_limit'],
    [400, 'invalid_image'],
  ])('keeps any other refusal of the status read on the post (%i)', async (status, warning) => {
    const env = setup({[VIDEOS]: refused(status)});
    await checkCover('post-1', 1, env.deps);
    expect(env.warning()).toBe(warning);
  });

  it('outlasts its two slow requests and stays under the job timeout', () => {
    expect(CALL_TIMEOUT_MS * 2).toBeLessThan(JOB_TIMEOUT_MS);
  });
});

describe('setting the cover', () => {
  it('makes the cover image the thumbnail of the video, as the bytes of the image', async () => {
    const env = setup({[THUMBNAILS]: done});
    expect(await applyCover('post-1', 1, env.deps)).toBe('done');
    const call = env.asked(THUMBNAILS)[0]!;
    expect(call.url).toContain('videoId=short-id');
    expect(call.headers).toMatchObject({'Content-Type': 'image/jpeg', Authorization: 'Bearer yt-token'});
    expect(call.bytes).toEqual(JPEG);
    expect(env.warning()).toBeNull();
    expect(call.url).not.toContain('yt-token');
  });

  it.each([
    ['channel not verified', 403, 'forbidden'],
    ['daily limit', 429, 'daily_limit'],
    ['invalid image', 400, 'invalid_image'],
  ])('leaves a warning and the post published when YouTube refuses the cover: %s', async (_name, status, warning) => {
    const env = setup({[THUMBNAILS]: refused(status)});
    expect(await applyCover('post-1', 1, env.deps)).toBe('done');
    expect(env.warning()).toBe(warning);
    expect(env.store.post.publishStatus).toBe('published');
  });

  it.each([
    ['a server error', {[THUMBNAILS]: backend}, {}, true],
    ['the cover not downloading', {[THUMBNAILS]: done}, {cover: {status: 404}}, false],
    ['YouTube unreachable', {[THUMBNAILS]: {drop: true} as Reply}, {}, true],
  ])('tries again a minute later, without a warning, for a failure YouTube may get over: %s', async (_name, script, options, asksYouTube) => {
    const env = setup(script, options as never);
    expect(await applyCover('post-1', 1, env.deps)).toEqual({release: coverDelayAfter(1)});
    expect(env.asked(THUMBNAILS).length > 0).toBe(asksYouTube);
    expect(env.warning()).toBeNull();
  });

  it.each([
    [1, 60],
    [2, 120],
    [3, 300],
    [4, 600],
  ])('waits longer before each next try: after try %i, %i seconds', async (attempt, seconds) => {
    const env = setup({[THUMBNAILS]: backend});
    expect(await applyCover('post-1', attempt, env.deps)).toEqual({release: seconds});
  });

  it('leaves the failed warning at once on the last try that fails for now', async () => {
    const env = setup({[THUMBNAILS]: backend});
    expect(await applyCover('post-1', 5, env.deps)).toBe('done');
    expect(env.warning()).toBe('failed');
  });

  it('leaves the failed warning when the job dies after the last try', async () => {
    const env = setup({});
    await giveUpCover('post-1', env.deps);
    expect(env.warning()).toBe('failed');
  });

  it('sends a cover that is not a JPEG or a PNG as the JPEG Cloudflare answers', async () => {
    const env = setup({[THUMBNAILS]: done}, {post: shortPost({media: [{id: 'video-1', type: 'video', path: 'medias/video.mp4', meta: {cover: cover({path: 'medias/cover.webp', url: `${MEDIA}/medias/cover.webp`, mime_type: 'image/webp'})}}]})});
    await applyCover('post-1', 1, env.deps);
    expect(env.calls.some(call => call.url === WEBP_COVER)).toBe(true);
    const call = env.asked(THUMBNAILS)[0]!;
    expect(call.headers['Content-Type']).toBe('image/jpeg');
    expect([...call.bytes!.slice(0, 2)]).toEqual([0xff, 0xd8]);
  });

  it('sends a PNG as it is', async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2]);
    const env = setup({[THUMBNAILS]: done}, {cover: {bytes: png}});
    await applyCover('post-1', 1, env.deps);
    expect(env.asked(THUMBNAILS)[0]!.headers['Content-Type']).toBe('image/png');
  });

  it('leaves the invalid image warning at once for a cover that cannot be made a JPEG', async () => {
    const env = setup({[THUMBNAILS]: done}, {cover: {bytes: new TextEncoder().encode('not an image')}, post: shortPost({media: [{id: 'video-1', type: 'video', path: 'medias/video.mp4', meta: {cover: cover({path: 'medias/cover.webp', url: `${MEDIA}/medias/cover.webp`, mime_type: 'image/webp'})}}]})});
    expect(await applyCover('post-1', 1, env.deps)).toBe('done');
    expect(env.warning()).toBe('invalid_image');
    expect(env.asked(THUMBNAILS)).toHaveLength(0);
  });

  it('leaves no warning for a video removed before its thumbnail was set', async () => {
    const env = setup({[THUMBNAILS]: refused(404, 'videoNotFound')});
    expect(await applyCover('post-1', 1, env.deps)).toBe('done');
    expect(env.warning()).toBeNull();
  });

  it('leaves the failed warning at once, instead of trying again, when the token is revoked', async () => {
    const env = setup({}, {credentials: async () => Promise.reject(new TokenExpiredError('revoked'))});
    expect(await applyCover('post-1', 1, env.deps)).toBe('done');
    expect(env.warning()).toBe('failed');
  });

  it('leaves the failed warning, without asking YouTube, for a channel that is no longer connected', async () => {
    const env = setup({}, {post: shortPost({socialAccount: {status: 'TOKEN_EXPIRED'}})});
    expect(await applyCover('post-1', 1, env.deps)).toBe('done');
    expect(env.warning()).toBe('failed');
    expect(env.calls).toHaveLength(0);
  });

  it('lets a post deleted while its cover was tried again end quietly', async () => {
    const env = setup({});
    env.store.post = null as never;
    expect(await applyCover('post-1', 1, env.deps)).toBe('done');
  });

  it('outlasts its three slow requests and stays under the job timeout', () => {
    expect(CALL_TIMEOUT_MS * 3).toBeLessThan(JOB_TIMEOUT_MS);
  });

  it('keeps what else the post context holds when it leaves a warning', async () => {
    const env = setup({[THUMBNAILS]: refused(403)}, {post: shortPost({errorContext: {thread_progress: ['x']}})});
    await applyCover('post-1', 1, env.deps);
    expect(env.context()).toMatchObject({thread_progress: ['x'], [YOUTUBE_THUMBNAIL_WARNING]: 'forbidden'});
  });
});

describe('the jobs on the YouTube queue', () => {
  const fakeJob = (name: string, data: Record<string, unknown>) => ({name, data, updateData: vi.fn(async () => undefined), moveToDelayed: vi.fn(async () => undefined)});

  it('moves a check that must run again to delayed with the next try, and ends the run as delayed', async () => {
    const env = setup({[VIDEOS]: processing('processing')});
    const job = fakeJob(YOUTUBE_COVER_CHECK_JOB, {postId: 'post-1', attempt: 3});
    const before = Date.now();
    await expect(youtubeCoverJobs(() => env.deps)[YOUTUBE_COVER_CHECK_JOB]!(job as never, 'token')).rejects.toBeInstanceOf(DelayedError);
    expect(job.updateData).toHaveBeenCalledWith({postId: 'post-1', attempt: 4});
    expect(job.moveToDelayed.mock.calls[0]![0]).toBeGreaterThanOrEqual(before + 60_000);
    expect(job.moveToDelayed.mock.calls[0]![1]).toBe('token');
  });

  it('finishes a job that has nothing left to do', async () => {
    const env = setup({[VIDEOS]: processing('succeeded')});
    const job = fakeJob(YOUTUBE_COVER_CHECK_JOB, {postId: 'post-1', attempt: 1});
    await expect(youtubeCoverJobs(() => env.deps)[YOUTUBE_COVER_CHECK_JOB]!(job as never)).resolves.toBeUndefined();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  it('gives up with the failed warning when a job dies of something nobody expected, and lets the queue see the failure', async () => {
    const env = setup({}, {credentials: async () => Promise.reject(new Error('boom'))});
    const job = fakeJob(YOUTUBE_COVER_APPLY_JOB, {postId: 'post-1', attempt: 1});
    await expect(youtubeCoverJobs(() => env.deps)[YOUTUBE_COVER_APPLY_JOB]!(job as never)).rejects.toThrow('boom');
    expect(env.warning()).toBe('failed');
  });

  it('is registered on the YouTube row, which now publishes', () => {
    const factory = defaultPublisherRegistry().get('YOUTUBE')!;
    expect(factory.implemented).toBe(true);
    expect(Object.keys(factory.jobs ?? {}).sort()).toEqual([YOUTUBE_COVER_APPLY_JOB, YOUTUBE_COVER_CHECK_JOB]);
  });
});

// The job's side (TryPost PublishToSocialPlatformTest), over the YouTube row of the registry.
describe('after a YouTube video went out', () => {
  let workspaceId: string;
  beforeEach(async () => {
    queue.add.mockClear();
    workspaceId = (await factories.createUserWithWorkspace()).workspace.id;
  });

  const seed = async (contentType: string, media: unknown[], origin = 'plunk') => {
    const account = await prisma.socialAccount.create({data: {workspaceId, platform: 'YOUTUBE', platformUserId: `UC-${randomUUID()}`, username: 'channel', accessToken: 'enc'} as never});
    return prisma.post.create({data: {workspaceId, socialAccountId: account.id, platform: 'YOUTUBE', contentType, content: 'Hello', status: 'publishing', publishStatus: 'published', origin, media: media as never, meta: {}} as never, include: {socialAccount: true, medias: true}});
  };
  const videoWith = (withCover: boolean) => [{id: 'video', path: 'media/video.mp4', url: 'https://example.com/media/video.mp4', type: 'video', mime_type: 'video/mp4', meta: withCover ? {cover: cover()} : {}}];

  it.each([
    ['a Short with a cover image', 'youtube_short', true, true],
    ['a normal video with a cover image', 'youtube_video', true, true],
    ['a video without one', 'youtube_video', false, false],
  ])('sets the cover a minute later for %s', async (_name, contentType, hasCover, sets) => {
    const post = await seed(contentType, videoWith(hasCover));
    await YOUTUBE_FACTORY.afterPublish!(post as unknown as PublishPostRow, {id: 'short-id', url: 'https://www.youtube.com/shorts/short-id'});
    if (!sets) return expect(queue.add).not.toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledWith(YOUTUBE_COVER_CHECK_JOB, {postId: post.id, attempt: 1}, expect.objectContaining({delay: 60_000, jobId: `${YOUTUBE_COVER_CHECK_JOB}.${post.id}`}));
  });

  it('sets no cover for a post that did not come from Plunk', async () => {
    const post = await seed('youtube_short', videoWith(true), 'network');
    await YOUTUBE_FACTORY.afterPublish!(post as unknown as PublishPostRow, {id: 'short-id', url: null});
    expect(queue.add).not.toHaveBeenCalled();
  });
});
