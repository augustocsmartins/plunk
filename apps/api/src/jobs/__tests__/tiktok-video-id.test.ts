import {randomUUID} from 'node:crypto';

import {Prisma} from '@plunk/db';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {TIKTOK_FACTORY} from '../../services/publishing/TikTokFactory.js';
import {PlatformUnavailableError, TokenExpiredError} from '../../services/publishing/PublishErrors.js';
import {
  awaitsTikTokVideoId,
  defaultVideoIdDeps,
  enqueueTikTokVideoId,
  FIRST_CHECK_AFTER_SECONDS,
  readPublicVideoId,
  resolveTikTokVideoId,
  scheduleTikTokVideoIdCheck,
  sweepTikTokVideoIds,
  TIKTOK_VIDEO_ID_JOB,
  TIKTOK_VIDEO_ID_SWEEP_EVERY_MS,
  tiktokVideoIdJobs,
  type VideoIdCheckPost,
  type VideoIdDeps,
} from '../tiktok-video-id.js';

const queue = vi.hoisted(() => ({add: vi.fn(async () => undefined), network: [] as string[]}));
vi.mock('../../services/S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`}));
vi.mock('../../services/publishing/PostPublishQueue.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/publishing/PostPublishQueue.js')>()),
  sharedPostPublishQueue: (network: string) => {
    queue.network.push(network);
    return queue;
  },
}));

const prisma = getPrismaClient();
const VIDEO_ID = '7694860629638940686';
const PENDING = 'v_pub_url~v2-1.pending';
const MINUTE = 60_000;
const NOW = new Date('2026-10-10T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE);
const PUBLIC_META = {privacy_level: 'PUBLIC_TO_EVERYONE'};

async function channel(status: 'CONNECTED' | 'DISCONNECTED' | 'TOKEN_EXPIRED' = 'CONNECTED') {
  const {workspace} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: `tt-${randomUUID()}`, username: 'tiktoker', accessToken: 'enc', scopes: ['video.publish'], status} as never});
  return {workspace, account};
}

const awaitingPost = async (extra: Record<string, unknown> = {}, status: 'CONNECTED' | 'DISCONNECTED' | 'TOKEN_EXPIRED' = 'CONNECTED') => {
  const {workspace, account} = await channel(status);
  const post = await prisma.post.create({
    data: {workspaceId: workspace.id, socialAccountId: account.id, platform: 'TIKTOK', contentType: 'tiktok_video', status: 'published', publishStatus: 'published', platformPostId: PENDING, platformUrl: 'https://www.tiktok.com/@tiktoker', publishedAt: ago(30), meta: PUBLIC_META, ...extra} as never,
  });
  return {workspace, account, post};
};
const reload = (id: string) => prisma.post.findUniqueOrThrow({where: {id}});

/** The check with TikTok scripted: what it answers, and whether it was asked at all. */
function checkWith(answer: string | null, overrides: Partial<VideoIdDeps> = {}) {
  const asked = vi.fn(async (_post: VideoIdCheckPost) => answer);
  const warnings: string[] = [];
  const seen = new Set<string>();
  const deps: VideoIdDeps = {
    ...defaultVideoIdDeps(),
    videoId: asked,
    firstToday: async key => !seen.has(key) && !!seen.add(key),
    log: {warn: message => void warnings.push(message)},
    ...overrides,
  };
  return {deps, asked, warnings};
}

beforeEach(() => {
  queue.add.mockClear();
  queue.network.length = 0;
});

// Ported from TryPost: tests/Feature/Jobs/ResolveTikTokVideoIdTest.php (the check, and the sweep command as a scheduled job).
describe('the check of a post waiting for its video id', () => {
  it('replaces the publish id on the post with the video id TikTok reports', async () => {
    const {post} = await awaitingPost();
    const {deps, asked} = checkWith(VIDEO_ID);
    await resolveTikTokVideoId(post.id, deps);
    expect(await reload(post.id)).toMatchObject({platformPostId: VIDEO_ID, platformUrl: `https://www.tiktok.com/@tiktoker/video/${VIDEO_ID}`});
    expect(asked).toHaveBeenCalledOnce();
  });

  it('keeps the publish id of a post TikTok has not reported yet, and records the check', async () => {
    const {post} = await awaitingPost();
    await resolveTikTokVideoId(post.id, checkWith(null).deps);
    const stored = await reload(post.id);
    expect(stored).toMatchObject({platformPostId: PENDING, platformUrl: 'https://www.tiktok.com/@tiktoker'});
    expect(stored.lastReconciledAt).not.toBeNull();
  });

  it('logs a video another post holds once a day, records the check and leaves the post as it is', async () => {
    const {post, account, workspace} = await awaitingPost();
    await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id, platform: 'TIKTOK', contentType: 'tiktok_video', status: 'published', publishStatus: 'published', platformPostId: VIDEO_ID, publishedAt: ago(40), meta: PUBLIC_META} as never});
    const {deps, warnings} = checkWith(VIDEO_ID);
    await resolveTikTokVideoId(post.id, deps);
    await resolveTikTokVideoId(post.id, deps);
    expect(warnings).toEqual(['TikTok reported a video another Plunk post holds; not assigned.']);
    const stored = await reload(post.id);
    expect(stored.platformPostId).toBe(PENDING);
    expect(stored.lastReconciledAt).not.toBeNull();
    // Just checked: the sweep leaves it for later.
    const enqueue = vi.fn(async () => undefined);
    await sweepTikTokVideoIds({now: () => new Date(), enqueue});
    expect(enqueue).not.toHaveBeenCalledWith(post.id);
  });

  it.each([
    ['self only', {meta: {privacy_level: 'SELF_ONLY'}}],
    ['followers only', {meta: {privacy_level: 'FOLLOWER_OF_CREATOR'}}],
    ['friends only', {meta: {privacy_level: 'MUTUAL_FOLLOW_FRIENDS'}}],
    ['already resolved', {platformPostId: VIDEO_ID}],
    ['imported', {origin: 'network'}],
    ['not published', {publishStatus: 'failed'}],
  ])('never asks TikTok about a post that cannot get a video id (%s)', async (_name, extra) => {
    const {post} = await awaitingPost(extra);
    const {deps, asked} = checkWith(VIDEO_ID);
    await resolveTikTokVideoId(post.id, deps);
    expect(asked).not.toHaveBeenCalled();
  });

  it.each(['DISCONNECTED', 'TOKEN_EXPIRED'] as const)('never asks TikTok about a post on a channel that is %s', async status => {
    const {post} = await awaitingPost({}, status);
    const {deps, asked} = checkWith(VIDEO_ID);
    await resolveTikTokVideoId(post.id, deps);
    expect(asked).not.toHaveBeenCalled();
  });

  it('leaves the post for the next check when the video was discovered at the same moment', async () => {
    const {post} = await awaitingPost();
    const duplicate = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {code: 'P2002', clientVersion: 'test'});
    await resolveTikTokVideoId(post.id, checkWith(VIDEO_ID, {assign: async () => Promise.reject(duplicate)}).deps);
    const stored = await reload(post.id);
    expect(stored.platformPostId).toBe(PENDING);
    expect(stored.lastReconciledAt).not.toBeNull();
  });

  it('lets an error nobody expected fail the job', async () => {
    const {post} = await awaitingPost();
    await expect(resolveTikTokVideoId(post.id, checkWith(VIDEO_ID, {assign: async () => Promise.reject(new Error('disk full'))}).deps)).rejects.toThrow('disk full');
  });

  it('drops the job of a post deleted before its check runs, without failing it', async () => {
    const {post} = await awaitingPost();
    await prisma.post.delete({where: {id: post.id}});
    const {deps, asked} = checkWith(VIDEO_ID);
    await expect(resolveTikTokVideoId(post.id, deps)).resolves.toBeUndefined();
    expect(asked).not.toHaveBeenCalled();
  });

  it('runs on the job the TikTok queue hands the worker', async () => {
    const {post} = await awaitingPost();
    await tiktokVideoIdJobs(() => checkWith(VIDEO_ID).deps)[TIKTOK_VIDEO_ID_JOB]!({data: {postId: post.id}} as never);
    expect((await reload(post.id)).platformPostId).toBe(VIDEO_ID);
  });

  it('knows which posts wait for a video id', () => {
    const base = {id: 'p', platform: 'TIKTOK', origin: 'plunk', publishStatus: 'published', platformPostId: PENDING, meta: PUBLIC_META};
    expect(awaitsTikTokVideoId(base)).toBe(true);
    expect(awaitsTikTokVideoId({...base, platformPostId: VIDEO_ID})).toBe(false);
    expect(awaitsTikTokVideoId({...base, platformPostId: null})).toBe(false);
    expect(awaitsTikTokVideoId({...base, platform: 'INSTAGRAM'})).toBe(false);
    expect(awaitsTikTokVideoId({...base, meta: null})).toBe(false);
  });
});

describe('what the check asks TikTok', () => {
  const account = {id: 'a'};
  it('sends nothing for a post without a channel or without a publish id', async () => {
    const resolve = vi.fn();
    const fetch = vi.fn();
    expect(await readPublicVideoId({platformPostId: PENDING, socialAccount: null}, resolve, fetch as never)).toBeNull();
    expect(await readPublicVideoId({platformPostId: null, socialAccount: account}, resolve, fetch as never)).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['a refresh TikTok rejected', new TokenExpiredError('TikTok access token is invalid or expired')],
    ['a TikTok that is unavailable', new PlatformUnavailableError('TikTok is down')],
  ])('reads no video id after %s, and does not ask for the status', async (_name, failure) => {
    const fetch = vi.fn();
    expect(await readPublicVideoId({platformPostId: PENDING, socialAccount: account}, async () => Promise.reject(failure), fetch as never)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reads the video id with the token it just refreshed, from the status of the publish id', async () => {
    const fetch = vi.fn(async () => new Response(`{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[${VIDEO_ID}]},"error":{"code":"ok"}}`, {status: 200}));
    const id = await readPublicVideoId({platformPostId: PENDING, socialAccount: account}, async () => ({accessToken: 'new-token', baseUrl: 'https://open.tiktokapis.com/v2'}), fetch as never);
    expect(id).toBe(VIDEO_ID);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://open.tiktokapis.com/v2/post/publish/status/fetch/');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer new-token');
    expect(JSON.parse(init.body as string)).toEqual({publish_id: PENDING});
  });
});

describe('asking again', () => {
  it('queues the first check a minute after the publish, on the TikTok queue', async () => {
    await scheduleTikTokVideoIdCheck('post-1');
    expect(queue.network).toEqual(['TIKTOK']);
    expect(queue.add).toHaveBeenCalledWith(TIKTOK_VIDEO_ID_JOB, {postId: 'post-1'}, expect.objectContaining({jobId: 'tiktok-video-id.post-1', delay: FIRST_CHECK_AFTER_SECONDS * 1000}));
  });

  it('gives a post the same job id whoever queues it, so it is checked once while its check waits', async () => {
    await scheduleTikTokVideoIdCheck('post-1');
    await enqueueTikTokVideoId('post-1');
    const ids = queue.add.mock.calls.map(call => (call as unknown as [string, unknown, {jobId: string}])[2].jobId);
    expect(new Set(ids).size).toBe(1);
  });

  it('is asked by the publish only for a public post that is still on its publish id', async () => {
    const meta = (privacy: string) => ({id: 'post-1', meta: {privacy_level: privacy}}) as never;
    await TIKTOK_FACTORY.afterPublish!(meta('PUBLIC_TO_EVERYONE'), {id: PENDING, url: null});
    expect(queue.add).toHaveBeenCalledTimes(1);
    for (const [privacy, id] of [['SELF_ONLY', PENDING], ['PUBLIC_TO_EVERYONE', VIDEO_ID]] as const) await TIKTOK_FACTORY.afterPublish!(meta(privacy), {id, url: null});
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('is the 15 minute sweep', () => {
    expect(TIKTOK_VIDEO_ID_SWEEP_EVERY_MS).toBe(15 * MINUTE);
  });

  it.each([
    ['never checked', 2, null, true],
    ['new, checked 9 minutes ago', 30, 9, false],
    ['new, checked 10 minutes ago', 30, 10, true],
    ['first day, checked 30 minutes ago', 120, 30, false],
    ['first day, checked an hour ago', 120, 60, true],
    ['older, checked 2 hours ago', 3 * 1440, 120, false],
    ['older, checked a day ago', 3 * 1440, 1440, true],
    ['past the month', 31 * 1440, null, false],
  ])('the sweep asks again for a new post on every run, then hourly, then daily, for a month (%s)', async (_name, publishedMinutesAgo, checkedMinutesAgo, queued) => {
    const {post} = await awaitingPost({publishedAt: ago(publishedMinutesAgo), lastReconciledAt: checkedMinutesAgo === null ? null : ago(checkedMinutesAgo)});
    const enqueue = vi.fn(async () => undefined);
    await sweepTikTokVideoIds({now: () => NOW, enqueue});
    expect(enqueue.mock.calls.some(call => (call as unknown[])[0] === post.id)).toBe(queued);
  });

  it.each([
    ['resolved', {platformPostId: VIDEO_ID}],
    ['self only', {meta: {privacy_level: 'SELF_ONLY'}}],
    ['followers only', {meta: {privacy_level: 'FOLLOWER_OF_CREATOR'}}],
    ['imported', {origin: 'network'}],
    ['publish failed', {publishStatus: 'failed'}],
    ['publish retrying', {publishStatus: 'retrying'}],
  ])('the sweep skips a post that already has its video id or never gets one (%s)', async (_name, extra) => {
    const {post} = await awaitingPost(extra);
    const enqueue = vi.fn(async () => undefined);
    await sweepTikTokVideoIds({now: () => NOW, enqueue});
    expect(enqueue.mock.calls.some(call => (call as unknown[])[0] === post.id)).toBe(false);
  });

  it.each(['DISCONNECTED', 'TOKEN_EXPIRED'] as const)('the sweep skips a post whose channel is %s', async status => {
    const {post} = await awaitingPost({}, status);
    const enqueue = vi.fn(async () => undefined);
    await sweepTikTokVideoIds({now: () => NOW, enqueue});
    expect(enqueue.mock.calls.some(call => (call as unknown[])[0] === post.id)).toBe(false);
  });

  it('the sweep queues a post once, on the TikTok queue', async () => {
    const {post} = await awaitingPost({publishedAt: new Date(Date.now() - 30 * MINUTE)});
    expect(await sweepTikTokVideoIds()).toBeGreaterThanOrEqual(1);
    expect(queue.network).toContain('TIKTOK');
    expect(queue.add.mock.calls.some(call => (call as unknown as [string, {postId: string}])[1].postId === post.id)).toBe(true);
  });

  it('the sweep sends nothing to TikTok: it only queues checks', async () => {
    await awaitingPost({platformPostId: VIDEO_ID});
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const enqueue = vi.fn(async () => undefined);
    await sweepTikTokVideoIds({now: () => NOW, enqueue});
    vi.unstubAllGlobals();
    expect(fetch).not.toHaveBeenCalled();
  });
});
