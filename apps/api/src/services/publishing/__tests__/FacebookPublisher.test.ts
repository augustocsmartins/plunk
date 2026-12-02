import {Readable} from 'node:stream';

import {describe, expect, it, vi} from 'vitest';

import {MediaTransforms} from '../../media/MediaTransforms.js';
import {FacebookPublisher, type FacebookPublisherOptions} from '../FacebookPublisher.js';
import {FacebookPublishError} from '../FacebookErrors.js';
import {GraphClient} from '../GraphClient.js';
import type {PublishablePost, PublishResult} from '../NetworkPublisher.js';
import type {PostContext} from '../PublishCheckpoint.js';
import {createPublishContext} from '../PublishContext.js';
import {ContentLimitError, MissingPermissionError, PlatformUnavailableError, TokenExpiredError} from '../PublishErrors.js';
import {dropped, fail, FACEBOOK_BASE, graphError, item, MEDIA_BASE, ok, type Reply, scriptedGraph, TRANSFORMS} from './harness.js';

vi.mock('../../S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`, headObject: vi.fn(), readObjectRange: vi.fn()}));

const PAGE = 'page_123';
const RUPLOAD = 'rupload.facebook.com';
const UPLOAD_URL = `https://${RUPLOAD}/video-upload/v25.0/video_123`;
const UPLOAD_ROUTE = 'POST /video-upload/v25.0/video_123';
const STATUS_ROUTE = 'GET /video_123';
const TOKEN = 'page-token-secret';
const SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'];
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

interface PostOptions {
  contentType?: string;
  content?: string | null;
  media?: unknown[];
  meta?: Record<string, unknown>;
  errorContext?: PostContext | null;
  scopes?: unknown;
}

const post = (options: PostOptions = {}): PublishablePost => ({
  id: 'post-1',
  content: options.content === undefined ? 'Check out this Facebook post!' : options.content,
  contentType: options.contentType ?? 'facebook_post',
  meta: options.meta ?? {},
  media: options.media ?? [],
  errorContext: options.errorContext ?? null,
  account: {platformUserId: PAGE, platform: 'FACEBOOK', metaLogin: 'INSTAGRAM', scopes: options.scopes ?? SCOPES},
});

const image = (n = 1, extra: Record<string, unknown> = {}) => ({...item('image'), id: `m${n}`, path: `plunk/w1/image${n}.jpg`, url: `${MEDIA_BASE}/plunk/w1/image${n}.jpg`, ...extra});
const video = (extra: Record<string, unknown> = {}) => ({...item('video'), id: 'video-1', path: 'plunk/w1/video.mp4', url: `${MEDIA_BASE}/plunk/w1/video.mp4`, ...extra});
const imageUrl = (n = 1) => `${MEDIA_BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=2048/plunk/w1/image${n}.jpg`;
const VIDEO_URL = `${MEDIA_BASE}/plunk/w1/video.mp4`;
const COVER_URL = `${MEDIA_BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1440/media/cover.png`;
const withCover = () => video({meta: {width: 1080, height: 1920, duration: 20, cover_source: 'image', cover: {id: 'c1', path: 'media/cover.png', url: `${MEDIA_BASE}/media/cover.png`, type: 'image', mime_type: 'image/png', size: 5000}}});

interface Captured {
  form?: Record<string, string | {file: string; type: string; head: number[]}>;
  stream?: string;
}

/** A scripted Graph that also records the multipart form and the byte stream of a call, which the JSON/form harness cannot see. */
function setup(script: Record<string, Reply | Reply[]>, options: {cover?: (url: string) => Response | Promise<Response>; relay?: FacebookPublisherOptions['relay']; owned?: string[]; transforms?: MediaTransforms; env?: NodeJS.ProcessEnv} = {}) {
  const graph = scriptedGraph(script);
  const captured: Captured[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const entry: Captured = {};
    if (init?.body instanceof FormData) {
      entry.form = {};
      for (const [key, value] of init.body.entries()) {
        entry.form[key] = typeof value === 'string' ? value : {file: value.name, type: value.type, head: [...new Uint8Array(await value.arrayBuffer()).slice(0, 2)]};
      }
    } else if (init?.body && typeof init.body === 'object' && 'on' in init.body) {
      const chunks: Buffer[] = [];
      for await (const chunk of init.body as Readable) chunks.push(Buffer.from(chunk));
      entry.stream = Buffer.concat(chunks).toString();
    }
    captured.push(entry);
    return graph.fetch(input, {...init, body: typeof init?.body === 'string' ? init.body : undefined});
  }) as unknown as typeof globalThis.fetch;
  const coverCalls: string[] = [];
  const coverFetch = (async (input: RequestInfo | URL) => {
    coverCalls.push(String(input));
    return options.cover ? options.cover(String(input)) : new Response(JPEG, {status: 200, headers: {'Content-Type': 'image/jpeg'}});
  }) as unknown as typeof globalThis.fetch;
  const sleeps: number[] = [];
  const logs: Array<{level: string; message: string; data?: unknown}> = [];
  const publisher = new FacebookPublisher({
    client: new GraphClient(TOKEN, {fetch, sleep: async () => undefined, retryDelayMs: 0}),
    baseUrl: FACEBOOK_BASE,
    transforms: options.transforms ?? new MediaTransforms(TRANSFORMS),
    ownedPaths: options.owned ?? [],
    ...(options.relay ? {relay: options.relay} : {}),
    fetch: coverFetch,
    sleep: async ms => void sleeps.push(ms),
    env: options.env ?? {},
    log: {warn: (message, data) => void logs.push({level: 'warn', message, data}), error: (message, data) => void logs.push({level: 'error', message, data})},
  });
  const written: PostContext[] = [];
  /** One publish on a post, checkpointing into `written` as the job does. */
  const run = async (target: PublishablePost): Promise<{result?: PublishResult; error?: unknown}> => {
    const ctx = createPublishContext(target, async (_id, context) => void written.push(JSON.parse(JSON.stringify(context)) as PostContext));
    try {
      return {result: await publisher.publish(target, ctx)};
    } catch (error) {
      return {error};
    }
  };
  const calls = (key: string) => graph.calls.filter(call => call.key === key);
  const forms = (key: string) => graph.calls.flatMap((call, index) => (call.key === key ? [captured[index]!.form] : []));
  return {graph, captured, sleeps, logs, publisher, run, written, calls, forms, coverCalls};
}

const publishing = async (target: PublishablePost, script: Record<string, Reply | Reply[]>, options: Parameters<typeof setup>[1] = {}) => {
  const env = setup(script, options);
  return {...env, ...(await env.run(target))};
};

/** The resumable flow of a Reel or a Story on the Page edge: start hands the upload URL, rupload takes the hosted file, finish publishes. */
const resumable = (edge: string, finish: Record<string, unknown> = {id: 'reel_456', post_id: 'story_456'}): Record<string, Reply | Reply[]> => ({
  [`POST /${PAGE}/${edge}`]: [ok({video_id: 'video_123', upload_url: UPLOAD_URL}), ok({success: true, ...finish})],
  [UPLOAD_ROUTE]: ok({success: true}),
  [STATUS_ROUTE]: ok({status: {video_status: 'processing', uploading_phase: {status: 'complete'}}}),
});
const STATUS_COMPLETE = ok({status: {video_status: 'processing', uploading_phase: {status: 'complete'}}});
const EDGES: Array<[string, string]> = [['facebook_reel', 'video_reels'], ['facebook_story', 'video_stories']];
const finishCall = (env: Awaited<ReturnType<typeof publishing>>, edge: string) => env.calls(`POST /${PAGE}/${edge}`).find(call => call.body.upload_phase === 'finish');

// Ported from TryPost: tests/Feature/Services/Social/FacebookPublisherTest.php (76 cases) with the D5 hardening added.
describe('a text post and its link', () => {
  it('publishes a text-only post to the Page feed as a form, with the token in the header and no link', async () => {
    const env = await publishing(post(), {[`POST /${PAGE}/feed`]: ok({id: 'page_123_post_456'})});
    expect(env.result).toEqual({id: 'page_123_post_456', url: 'https://www.facebook.com/page_123_post_456'});
    const [call] = env.calls(`POST /${PAGE}/feed`);
    expect(call!.body).toEqual({message: 'Check out this Facebook post!'});
    expect(call!.headers).toMatchObject({'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${TOKEN}`});
    expect(call!.url).not.toContain(TOKEN);
  });

  it.each([['whitespace only', '   \n\t '], ['null content', null]])('refuses a text post with %s without calling Facebook', async (_name, content) => {
    const env = await publishing(post({content}), {});
    expect(env.error).toMatchObject({category: 'media_format', userMessage: 'Facebook text posts require content. Please add text to your post.'});
    expect(env.graph.calls).toHaveLength(0);
  });

  it('keeps the links of the caption intact and sends the first one as the link card', async () => {
    const env = await publishing(post({content: 'New post: https://acme.com/blog'}), {[`POST /${PAGE}/feed`]: ok({id: 'p1'})});
    expect(env.calls(`POST /${PAGE}/feed`)[0]!.body).toEqual({message: 'New post: https://acme.com/blog', link: 'https://acme.com/blog'});
  });

  it('sends no link when the user dropped the link preview', async () => {
    const env = await publishing(post({content: 'New post: https://acme.com/blog', meta: {link_preview: false}}), {[`POST /${PAGE}/feed`]: ok({id: 'p1'})});
    expect(env.calls(`POST /${PAGE}/feed`)[0]!.body).toEqual({message: 'New post: https://acme.com/blog'});
  });

  it.each([
    ['www', 'https://www.facebook.com/somepage'],
    ['mobile', 'https://m.facebook.com/somepage'],
    ['apex', 'https://facebook.com/events/1'],
    ['fb.com', 'https://fb.com/somepage'],
    ['fb.me', 'https://fb.me/abc'],
    ['subdomain', 'https://l.facebook.com/l.php?u=https://example.com'],
  ])('does not send a facebook-owned url (%s) as the link', async (_name, url) => {
    const env = await publishing(post({content: `See ${url}`}), {[`POST /${PAGE}/feed`]: ok({id: 'p1'})});
    expect(env.calls(`POST /${PAGE}/feed`)).toHaveLength(1);
    expect(env.calls(`POST /${PAGE}/feed`)[0]!.body).toEqual({message: `See ${url}`});
  });

  it('uses the first url Facebook can preview, without the trailing dot', async () => {
    const env = await publishing(post({content: 'See https://www.facebook.com/page and https://example.com/post.'}), {[`POST /${PAGE}/feed`]: ok({id: 'p1'})});
    expect(env.calls(`POST /${PAGE}/feed`)[0]!.body.link).toBe('https://example.com/post');
  });

  it('still attaches a link on a host that only looks like facebook', async () => {
    const env = await publishing(post({content: 'See https://notfacebook.com/post'}), {[`POST /${PAGE}/feed`]: ok({id: 'p1'})});
    expect(env.calls(`POST /${PAGE}/feed`)[0]!.body.link).toBe('https://notfacebook.com/post');
  });

  it.each([
    ['the scrape fails', {message: 'There was a problem scraping the URL.', code: 1609005}],
    ['the url is invalid', {message: 'The url you supplied is invalid', code: 1500}],
    ['the link is a facebook.com one', {message: 'Permissions error', code: 200, error_subcode: 1609008}],
  ])('posts the text again without the link when %s, logging a warning and no error', async (_name, error) => {
    const env = await publishing(post({content: 'Read https://example.com/post today'}), {[`POST /${PAGE}/feed`]: [{status: 400, body: {error}}, ok({id: 'p1'})]});
    expect(env.result?.id).toBe('p1');
    const feed = env.calls(`POST /${PAGE}/feed`);
    expect(feed).toHaveLength(2);
    expect(feed[0]!.body.link).toBe('https://example.com/post');
    expect(feed[1]!.body).toEqual({message: 'Read https://example.com/post today'});
    expect(env.logs.map(log => log.level)).toEqual(['warn']);
  });

  it('logs an error, once, when a text post fails for a reason other than the link, and does not drop the link', async () => {
    const env = await publishing(post({content: 'Read https://example.com/post'}), {[`POST /${PAGE}/feed`]: graphError(506)});
    expect(env.error).toBeInstanceOf(FacebookPublishError);
    expect(env.calls(`POST /${PAGE}/feed`)).toHaveLength(1);
    expect(env.logs.map(log => log.level)).toEqual(['error']);
  });

  it('does not drop the link on a permissions error without the facebook-url subcode', async () => {
    const env = await publishing(post({content: 'Read https://example.com/post'}), {[`POST /${PAGE}/feed`]: graphError(200)});
    expect(env.error).toBeInstanceOf(FacebookPublishError);
    expect(env.calls(`POST /${PAGE}/feed`)).toHaveLength(1);
  });

  it('fails the post when the retry without the link is rejected too, reporting the retry once', async () => {
    const env = await publishing(post({content: 'Read https://example.com/post'}), {[`POST /${PAGE}/feed`]: [graphError(1609005), graphError(506)]});
    expect(env.error).toMatchObject({userMessage: 'Duplicate post detected. Please modify content.'});
    expect(env.calls(`POST /${PAGE}/feed`)).toHaveLength(2);
    expect(env.logs.map(log => log.level)).toEqual(['warn', 'error']);
  });

  it('does not retry a text post with a link when the token is dead', async () => {
    const env = await publishing(post({content: 'Read https://example.com/post'}), {[`POST /${PAGE}/feed`]: graphError(190)});
    expect(env.error).toBeInstanceOf(TokenExpiredError);
    expect(env.calls(`POST /${PAGE}/feed`)).toHaveLength(1);
  });

  it('does not attach a link card when the post has media', async () => {
    const env = await publishing(post({content: 'Read https://example.com/post', media: [image()]}), {[`POST /${PAGE}/photos`]: ok({id: 'photo_1', post_id: 'pp1'})});
    expect(env.calls(`POST /${PAGE}/feed`)).toHaveLength(0);
    expect(env.calls(`POST /${PAGE}/photos`)[0]!.body).not.toHaveProperty('link');
  });
});

describe('photos', () => {
  it('publishes one photo through /photos with the edge-resized url and returns the post id', async () => {
    const env = await publishing(post({media: [image()]}), {[`POST /${PAGE}/photos`]: ok({id: 'photo_123', post_id: 'page_123_photo_post_456'})});
    expect(env.result).toEqual({id: 'page_123_photo_post_456', url: 'https://www.facebook.com/page_123_photo_post_456'});
    const [call] = env.calls(`POST /${PAGE}/photos`);
    expect(call!.body).toEqual({url: imageUrl(), message: 'Check out this Facebook post!'});
    expect(call!.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
  });

  it('falls back to the photo id when Facebook sends no post id', async () => {
    const env = await publishing(post({media: [image()]}), {[`POST /${PAGE}/photos`]: ok({id: 'photo_9'})});
    expect(env.result?.id).toBe('photo_9');
  });

  it.each([null, '1:1', '4:5', '16:9', 'original'])('publishes the single image as stored and ignores a legacy aspect ratio (%j)', async ratio => {
    const env = await publishing(post({media: [image()], meta: ratio === null ? {} : {aspect_ratio: ratio}}), {[`POST /${PAGE}/photos`]: ok({id: 'photo_1', post_id: 'post_1'})});
    expect(env.result?.id).toBe('post_1');
    expect(env.graph.calls).toHaveLength(1);
    expect(env.calls(`POST /${PAGE}/photos`)[0]!.body.url).toBe(imageUrl());
  });

  it('omits message and alt text when there is no caption and no alt text', async () => {
    const env = await publishing(post({content: null, media: [image()]}), {[`POST /${PAGE}/photos`]: ok({id: 'photo_1', post_id: 'p'})});
    expect(env.calls(`POST /${PAGE}/photos`)[0]!.body).toEqual({url: imageUrl()});
  });

  it('sends alt text capped at 1000 characters, on a single image and on each image of a multi-image post', async () => {
    const single = await publishing(post({media: [image(1, {meta: {width: 1, height: 1, alt_text: 'a'.repeat(1500)}})]}), {[`POST /${PAGE}/photos`]: ok({id: 'photo_1', post_id: 'p'})});
    expect(single.calls(`POST /${PAGE}/photos`)[0]!.body.alt_text_custom).toBe('a'.repeat(1000));

    const multi = await publishing(post({media: [image(1, {meta: {alt_text: 'b'.repeat(1200)}}), image(2, {meta: {alt_text: 'c'.repeat(1200)}})]}), {
      [`POST /${PAGE}/photos`]: [ok({id: 'photo_1'}), ok({id: 'photo_2'})],
      [`POST /${PAGE}/feed`]: ok({id: 'multi'}),
    });
    expect(multi.calls(`POST /${PAGE}/photos`).map(call => call.body.alt_text_custom)).toEqual(['b'.repeat(1000), 'c'.repeat(1000)]);
  });

  it('publishes several photos as unpublished uploads attached to one feed post, with form-encoded attached_media', async () => {
    const env = await publishing(post({media: [image(1), image(2), image(3)]}), {
      [`POST /${PAGE}/photos`]: [ok({id: 'photo_1'}), ok({id: 'photo_2'}), ok({id: 'photo_3'})],
      [`POST /${PAGE}/feed`]: ok({id: 'page_123_multi_post_789'}),
    });
    expect(env.result?.id).toBe('page_123_multi_post_789');
    expect(env.calls(`POST /${PAGE}/photos`).map(call => [call.body.url, call.body.published])).toEqual([1, 2, 3].map(n => [imageUrl(n), 'false']));
    const [feed] = env.calls(`POST /${PAGE}/feed`);
    expect(feed!.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(feed!.body).toMatchObject({
      'attached_media[0]': JSON.stringify({media_fbid: 'photo_1'}),
      'attached_media[1]': JSON.stringify({media_fbid: 'photo_2'}),
      'attached_media[2]': JSON.stringify({media_fbid: 'photo_3'}),
      message: 'Check out this Facebook post!',
    });
  });

  it('skips a photo Facebook refuses and posts the others, numbered without a gap', async () => {
    const env = await publishing(post({media: [image(1), image(2), image(3)]}), {
      [`POST /${PAGE}/photos`]: [ok({id: 'photo_1'}), graphError(100), ok({id: 'photo_3'})],
      [`POST /${PAGE}/feed`]: ok({id: 'page_123_partial_789'}),
    });
    expect(env.result?.id).toBe('page_123_partial_789');
    const body = env.calls(`POST /${PAGE}/feed`)[0]!.body;
    expect(body['attached_media[0]']).toBe(JSON.stringify({media_fbid: 'photo_1'}));
    expect(body['attached_media[1]']).toBe(JSON.stringify({media_fbid: 'photo_3'}));
    expect(body).not.toHaveProperty('attached_media[2]');
  });

  it('fails when no photo of a multi-image post is accepted', async () => {
    const env = await publishing(post({media: [image(1), image(2)]}), {[`POST /${PAGE}/photos`]: {status: 400, body: {error: {message: 'Upload failed'}}}});
    expect(env.error).toMatchObject({category: 'server_error', userMessage: 'Failed to upload any images to Facebook'});
    expect(env.calls(`POST /${PAGE}/feed`)).toHaveLength(0);
  });

  it('omits message from a multi-image post without a caption', async () => {
    const env = await publishing(post({content: null, media: [image(1), image(2)]}), {[`POST /${PAGE}/photos`]: [ok({id: 'a'}), ok({id: 'b'})], [`POST /${PAGE}/feed`]: ok({id: 'x'})});
    expect(env.calls(`POST /${PAGE}/feed`)[0]!.body).not.toHaveProperty('message');
  });

  it('refuses a media type Facebook cannot take', async () => {
    const env = await publishing(post({media: [{id: 'doc', path: 'a/doc.pdf', url: `${MEDIA_BASE}/a/doc.pdf`, mime_type: 'application/pdf'}]}), {});
    expect(env.error).toMatchObject({category: 'media_format', userMessage: 'Unsupported media type for Facebook'});
    expect(env.graph.calls).toHaveLength(0);
  });

  it('sends the original image and records a warning when the edge transformation is not configured', async () => {
    const env = await publishing(post({media: [image()]}), {[`POST /${PAGE}/photos`]: ok({id: 'photo_1', post_id: 'p'})}, {transforms: new MediaTransforms({transformBaseUrl: null, storyComposerUrl: null})});
    expect(env.calls(`POST /${PAGE}/photos`)[0]!.body.url).toBe(`${MEDIA_BASE}/plunk/w1/image1.jpg`);
    expect(env.result).toMatchObject({media_warnings: ['image_not_resized']});
  });
});

describe('a feed video', () => {
  it('publishes the video by its hosted url, with the description and no alt text, and returns its page url', async () => {
    const env = await publishing(post({media: [video({meta: {alt_text: 'a cyclist crossing a bridge'}})]}), {[`POST /${PAGE}/videos`]: ok({id: 'video_123'})});
    expect(env.result).toEqual({id: 'video_123', url: `https://www.facebook.com/${PAGE}/videos/video_123`});
    const [call] = env.calls(`POST /${PAGE}/videos`);
    expect(call!.body).toEqual({file_url: VIDEO_URL, description: 'Check out this Facebook post!'});
    expect(call!.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(env.graph.calls.every(entry => !entry.url.includes('alt_text'))).toBe(true);
  });

  it('omits the description of a video without a caption', async () => {
    const env = await publishing(post({content: null, media: [video()]}), {[`POST /${PAGE}/videos`]: ok({id: 'video_123'})});
    expect(env.calls(`POST /${PAGE}/videos`)[0]!.body).toEqual({file_url: VIDEO_URL});
  });

  it('sends its cover as the thumb of the upload, next to the hosted video, fetched as the edge JPEG', async () => {
    const env = await publishing(post({media: [withCover()]}), {[`POST /${PAGE}/videos`]: ok({id: 'video_123'})});
    expect(env.result?.id).toBe('video_123');
    expect(env.coverCalls).toEqual([COVER_URL]);
    expect(env.forms(`POST /${PAGE}/videos`)[0]).toEqual({file_url: VIDEO_URL, description: 'Check out this Facebook post!', thumb: {file: 'cover.jpg', type: 'image/jpeg', head: [0xff, 0xd8]}});
    expect(env.result).not.toHaveProperty('facebook_cover_warning');
  });

  it('sends a video without a cover as a plain form, without a thumb', async () => {
    const env = await publishing(post({media: [video()]}), {[`POST /${PAGE}/videos`]: ok({id: 'video_123'})});
    expect(env.forms(`POST /${PAGE}/videos`)[0]).toBeUndefined();
    expect(env.coverCalls).toEqual([]);
    expect(env.result).not.toHaveProperty('facebook_cover_warning');
  });

  it.each([
    ['cannot be downloaded', () => new Response('', {status: 404}), 'not_downloaded', 'server_error'],
    ['host cannot be reached', () => Promise.reject(new TypeError('fetch failed')), 'not_downloaded', 'server_error'],
    ['is not an image', () => new Response('not an image', {status: 200, headers: {'Content-Type': 'image/png'}}), 'invalid_image', 'media_format'],
    ['is a JPEG above 10 MB', () => new Response(Buffer.concat([Buffer.from(JPEG), Buffer.alloc(10 * 1024 * 1024)]), {status: 200}), 'invalid_image', 'media_format'],
  ])('publishes the video without its cover when the cover %s, and says why', async (_name, cover, reason, category) => {
    const env = await publishing(post({media: [withCover()]}), {[`POST /${PAGE}/videos`]: ok({id: 'video_123'})}, {cover});
    expect(env.result).toMatchObject({id: 'video_123', facebook_cover_warning: true, facebook_cover_failure: {reason, category}});
    expect(env.forms(`POST /${PAGE}/videos`)[0]).toBeUndefined();
  });

  it('publishes without the cover when the edge cannot convert it', async () => {
    const env = await publishing(post({media: [withCover()]}), {[`POST /${PAGE}/videos`]: ok({id: 'video_123'})}, {transforms: new MediaTransforms({transformBaseUrl: null, storyComposerUrl: null})});
    expect(env.result).toMatchObject({facebook_cover_warning: true, facebook_cover_failure: {reason: 'invalid_image'}});
  });

  it('posts the video again without the thumb when Facebook refuses a parameter, keeping the refusal and logging no error', async () => {
    const env = await publishing(post({media: [withCover()]}), {[`POST /${PAGE}/videos`]: [graphError(100, undefined, {message: 'Invalid parameter', type: 'OAuthException'}), ok({id: 'video_123'})]});
    expect(env.result).toMatchObject({id: 'video_123', facebook_cover_warning: true, facebook_cover_failure: {reason: 'refused', platform_error_code: '100'}});
    expect(JSON.stringify(env.result!.facebook_cover_failure)).toContain('Invalid parameter');
    expect(env.logs.filter(log => log.level === 'error')).toEqual([]);
    expect(env.forms(`POST /${PAGE}/videos`)).toEqual([expect.objectContaining({thumb: expect.anything()}), undefined]);
  });

  it.each([[1363031], [2], [1], [368], [4]])('does not post again without the thumb when Facebook refuses with code %i, reporting once', async code => {
    const env = await publishing(post({media: [withCover()]}), {[`POST /${PAGE}/videos`]: graphError(code)});
    expect(env.error).toBeInstanceOf(FacebookPublishError);
    expect(env.calls(`POST /${PAGE}/videos`)).toHaveLength(1);
    expect(env.logs.filter(log => log.level === 'error')).toHaveLength(1);
  });

  it('fails, reported once, when Facebook refuses the video again without its thumb', async () => {
    const env = await publishing(post({media: [withCover()]}), {[`POST /${PAGE}/videos`]: [graphError(100), graphError(1363031)]});
    expect(env.error).toBeInstanceOf(FacebookPublishError);
    expect(env.calls(`POST /${PAGE}/videos`)).toHaveLength(2);
    expect(env.logs.filter(log => log.level === 'error')).toHaveLength(1);
  });

  it('reports a video without a cover that Facebook refuses once', async () => {
    const env = await publishing(post({media: [video()]}), {[`POST /${PAGE}/videos`]: graphError(1363031)});
    expect(env.error).toBeInstanceOf(FacebookPublishError);
    expect(env.logs.filter(log => log.level === 'error')).toHaveLength(1);
  });
});

describe('Reels and Stories: the resumable upload', () => {
  it('publishes a Reel: start, the hosted file, a status check, finish with video_state PUBLISHED', async () => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video({meta: {alt_text: 'a cyclist crossing a bridge'}})]}), resumable('video_reels'));
    expect(env.result).toEqual({id: 'reel_456', url: 'https://www.facebook.com/reel/reel_456'});
    expect(finishCall(env, 'video_reels')!.body).toEqual({upload_phase: 'finish', video_id: 'video_123', video_state: 'PUBLISHED', description: 'Check out this Facebook post!'});
    expect(env.graph.calls.some(call => JSON.stringify(call).includes('alt_text'))).toBe(false);
  });

  it('omits the description of a Reel without a caption, in the finish phase', async () => {
    const env = await publishing(post({contentType: 'facebook_reel', content: null, media: [video()]}), resumable('video_reels'));
    expect(finishCall(env, 'video_reels')!.body).toEqual({upload_phase: 'finish', video_id: 'video_123', video_state: 'PUBLISHED'});
  });

  it('publishes a video Story, finishing without video_state', async () => {
    const env = await publishing(post({contentType: 'facebook_story', media: [video()]}), resumable('video_stories'));
    expect(env.result).toEqual({id: 'story_456', url: `https://www.facebook.com/stories/${PAGE}/story_456`});
    expect(finishCall(env, 'video_stories')!.body).toEqual({upload_phase: 'finish', video_id: 'video_123'});
  });

  it.each(EDGES)('hands Meta the hosted url (%s) and never downloads or relays the video', async (contentType, edge) => {
    const env = await publishing(post({contentType, media: [video()]}), resumable(edge));
    const [upload] = env.calls(UPLOAD_ROUTE);
    expect(upload).toMatchObject({method: 'POST', body: {}});
    expect(upload!.headers).toMatchObject({file_url: VIDEO_URL, Authorization: `OAuth ${TOKEN}`});
    expect(env.graph.calls.some(call => call.url.startsWith(VIDEO_URL))).toBe(false);
    expect(env.calls(`POST /${PAGE}/${edge}`).filter(call => call.body.upload_phase === 'finish')).toHaveLength(1);
    expect(env.sleeps).toEqual([]);
    expect(env.captured.every(entry => entry.stream === undefined)).toBe(true);
  });

  it.each(EDGES)('waits for Meta to fetch the video before finishing (%s)', async (contentType, edge) => {
    const env = await publishing(post({contentType, media: [video()]}), {
      ...resumable(edge),
      [STATUS_ROUTE]: [
        ok({status: {video_status: 'processing', uploading_phase: {status: 'not_started'}}}),
        ok({status: {video_status: 'processing', uploading_phase: {status: 'in_progress', bytes_transfered: 1024}}}),
        STATUS_COMPLETE,
      ],
    });
    expect(env.result).toBeDefined();
    expect(env.sleeps).toEqual([5000, 5000]);
  });

  it.each([
    ['a retriable flag', 400, {debug_info: {retriable: true, type: 'OtherError', message: 'Temporary failure'}}],
    ['a server error', 503, {debug_info: {retriable: false, type: 'ServiceUnavailable', message: 'Service unavailable'}}],
  ])('retries later a rupload failure Meta documents as retryable (%s)', async (_name, status, body) => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {...resumable('video_reels'), [UPLOAD_ROUTE]: {status, body}});
    expect(env.error).toBeInstanceOf(PlatformUnavailableError);
    expect(finishCall(env, 'video_reels')).toBeUndefined();
  });

  it.each([
    ['ProcessingFailedError', 'Facebook could not process this video. Make sure it meets the Reels requirements and try again.', 'media_format'],
    ['PartialRequestError', 'Facebook did not receive the whole video. Please try again.', 'server_error'],
    ['OffsetInvalidError', 'Facebook did not receive the whole video. Please try again.', 'server_error'],
    ['InvalidFileError', 'Facebook returned an error we could not identify. Please try again.', 'unknown'],
  ])('fails a rupload error flagged not retriable by its documented type (%s) without finishing', async (type, userMessage, category) => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {
      ...resumable('video_reels'),
      [UPLOAD_ROUTE]: fail(400, {debug_info: {retriable: false, type, message: 'The video file could not be read from file_url.'}}),
    });
    expect(env.error).toMatchObject({userMessage, category, platformErrorCode: type});
    expect(finishCall(env, 'video_reels')).toBeUndefined();
  });

  it.each(EDGES)('fails when start does not return an upload_url (%s)', async (contentType, edge) => {
    const env = await publishing(post({contentType, media: [video()]}), {[`POST /${PAGE}/${edge}`]: ok({video_id: 'video_123'})});
    expect(env.error).toMatchObject({userMessage: 'Facebook did not start the video upload. Please try again.', category: 'server_error'});
    expect(env.graph.calls).toHaveLength(1);
  });

  it.each([
    ['another host', 'https://evil.example/steal-token'],
    ['plain http', `http://${RUPLOAD}/video-upload/v25.0/video_123`],
    ['userinfo trick', `https://${RUPLOAD}@evil.example/video-upload/v25.0/video_123`],
    ['not a url', 'video_123'],
    ['malformed host', 'https://rupload facebook.com/video-upload/v25.0/video_123'],
  ])('rejects an upload_url outside the rupload host (%s), sending nothing to it', async (_name, uploadUrl) => {
    for (const [contentType, edge] of EDGES) {
      const env = await publishing(post({contentType, media: [video()]}), {[`POST /${PAGE}/${edge}`]: ok({video_id: 'video_123', upload_url: uploadUrl})});
      expect(env.error).toMatchObject({userMessage: 'Facebook returned an invalid upload URL.'});
      expect(env.graph.calls).toHaveLength(1);
    }
  });

  it('does not start an upload whose upload_url is not text', async () => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {[`POST /${PAGE}/video_reels`]: ok({video_id: 'video_123', upload_url: [UPLOAD_URL]})});
    expect(env.error).toMatchObject({userMessage: 'Facebook did not start the video upload. Please try again.'});
  });

  it('trusts the rupload host from the configuration', async () => {
    const script = {
      [`POST /${PAGE}/video_stories`]: [ok({video_id: 'video_123', upload_url: 'https://rupload.example.test/video-upload/v25.0/video_123'}), ok({success: true, post_id: 'story_456'})],
      [UPLOAD_ROUTE]: ok({success: true}),
      [STATUS_ROUTE]: STATUS_COMPLETE,
    };
    const env = await publishing(post({contentType: 'facebook_story', media: [video()]}), script, {env: {FACEBOOK_RUPLOAD_HOST: 'rupload.example.test'}});
    expect(env.result?.id).toBe('story_456');
    expect(env.calls(UPLOAD_ROUTE)[0]!.url.startsWith('https://rupload.example.test/')).toBe(true);
  });

  it.each(EDGES)('maps a rupload rejection and does not finish (%s)', async (contentType, edge) => {
    const env = await publishing(post({contentType, media: [video()]}), {...resumable(edge), [UPLOAD_ROUTE]: fail(400, {error: {message: 'Problem with file', code: 6000}})});
    expect(env.error).toMatchObject({userMessage: 'Problem with file. Try with another file.'});
    expect(finishCall(env, edge)).toBeUndefined();
  });

  it('does not finish when rupload does not confirm success', async () => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {...resumable('video_reels'), [UPLOAD_ROUTE]: ok({success: false})});
    expect(env.error).toMatchObject({userMessage: 'Facebook did not accept the video. Please try again.'});
    expect(finishCall(env, 'video_reels')).toBeUndefined();
  });

  it('streams the owned Reel from storage when Meta refuses to fetch its URL', async () => {
    const owned = video();
    const relay = {size: vi.fn(async () => 11), stream: vi.fn(() => Readable.from([Buffer.from('media bytes')]))};
    const env = await publishing(post({contentType: 'facebook_reel', media: [owned]}), {
      ...resumable('video_reels'),
      [UPLOAD_ROUTE]: [fail(403, {debug_info: {type: 'FileUrlProcessingError', retriable: false}}), ok({success: true})],
    }, {owned: [owned.path], relay});
    expect(env.result?.id).toBe('reel_456');
    const uploads = env.calls(UPLOAD_ROUTE);
    expect(uploads).toHaveLength(2);
    expect(uploads[1]!.headers).toMatchObject({Offset: '0', file_size: '11', Authorization: `OAuth ${TOKEN}`});
    expect(uploads[1]!.headers).not.toHaveProperty('file_url');
    expect(env.captured[env.graph.calls.indexOf(uploads[1]!)]!.stream).toBe('media bytes');
    expect(relay.stream).toHaveBeenCalledWith(owned.path);
  });

  it('leaves a refused hosted upload unfinished when the video is not stored for the post', async () => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {...resumable('video_reels'), [UPLOAD_ROUTE]: fail(403, {debug_info: {type: 'FileUrlProcessingError', retriable: false}})});
    expect(env.error).toMatchObject({userMessage: 'We could not fetch the media to send to Facebook. Please try again.'});
    expect(env.graph.calls).toHaveLength(2);
  });

  it('never streams for a Story, whose hosted upload Meta refused', async () => {
    const owned = video();
    const relay = {size: vi.fn(async () => 11), stream: vi.fn(() => Readable.from([Buffer.from('x')]))};
    const env = await publishing(post({contentType: 'facebook_story', media: [owned]}), {...resumable('video_stories'), [UPLOAD_ROUTE]: fail(403, {debug_info: {type: 'FileUrlProcessingError', retriable: false}})}, {owned: [owned.path], relay});
    expect(env.error).toBeInstanceOf(FacebookPublishError);
    expect(relay.stream).not.toHaveBeenCalled();
  });

  it('reschedules, a minute later and without finishing, when rupload cannot be reached', async () => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {...resumable('video_reels'), [UPLOAD_ROUTE]: dropped});
    expect(env.error).toBeInstanceOf(PlatformUnavailableError);
    expect(env.error).toMatchObject({retryDelaySeconds: 60, message: expect.stringContaining('video upload unreachable')});
    expect(finishCall(env, 'video_reels')).toBeUndefined();
  });

  it('reschedules when the status check cannot be reached, keeping the token out of the message', async () => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {...resumable('video_reels'), [STATUS_ROUTE]: dropped});
    expect(env.error).toBeInstanceOf(PlatformUnavailableError);
    expect((env.error as Error).message).toContain('video status unreachable');
    expect((env.error as Error).message).not.toContain(TOKEN);
  });

  it('keeps polling the video status through a transient Graph error', async () => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {...resumable('video_reels'), [STATUS_ROUTE]: [graphError(2, undefined, {message: 'Service temporarily unavailable'}, 500), STATUS_COMPLETE]});
    expect(env.result).toBeDefined();
    expect(env.sleeps).toEqual([5000]);
    expect(env.logs.map(log => log.level)).toContain('warn');
  });

  it('stops polling the video status on a confirmed Graph rejection', async () => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {...resumable('video_reels'), [STATUS_ROUTE]: fail(400, {error: {message: 'Unsupported get request.', type: 'GraphMethodException', code: 100}})});
    expect(env.error).toMatchObject({userMessage: 'Unsupported get request.'});
    expect(env.sleeps).toEqual([]);
    expect(finishCall(env, 'video_reels')).toBeUndefined();
  });

  it('surfaces the video processing error instead of finishing', async () => {
    const message = 'Resolution too low. Video must have a minimum resolution of 540p.';
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {
      ...resumable('video_reels'),
      [STATUS_ROUTE]: ok({status: {video_status: 'processing', uploading_phase: {status: 'complete'}, processing_phase: {status: 'not_started', error: {message}}}}),
    });
    expect(env.error).toMatchObject({userMessage: message, category: 'media_format'});
    expect(finishCall(env, 'video_reels')).toBeUndefined();
  });

  it.each(['expired', 'error'])('fails when the upload session is %s', async status => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {...resumable('video_reels'), [STATUS_ROUTE]: ok({status: {video_status: status}})});
    expect(env.error).toMatchObject({userMessage: 'Facebook could not process the video. Please try another file.'});
  });

  it('gives up on a video fetch that never completes, after 60 checks', async () => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [video()]}), {...resumable('video_reels'), [STATUS_ROUTE]: ok({status: {video_status: 'processing', uploading_phase: {status: 'in_progress'}}})});
    expect(env.error).toMatchObject({userMessage: 'Facebook took too long to fetch the video. Please try again.', category: 'server_error'});
    expect(env.sleeps).toHaveLength(59);
    expect(env.calls(STATUS_ROUTE)).toHaveLength(60);
    expect(finishCall(env, 'video_reels')).toBeUndefined();
  });

  it.each([
    ['no media', []],
    ['an image', [image()]],
  ])('refuses a Reel with %s before calling Facebook', async (_name, media) => {
    const env = await publishing(post({contentType: 'facebook_reel', media}), {});
    expect(env.error).toMatchObject({category: 'media_format', userMessage: 'Facebook Reels require a video file.'});
    expect(env.graph.calls).toHaveLength(0);
  });

  it('refuses a Story without media before calling Facebook', async () => {
    const env = await publishing(post({contentType: 'facebook_story', media: []}), {});
    expect(env.error).toMatchObject({userMessage: 'Facebook Stories require an image or a video file.'});
    expect(env.graph.calls).toHaveLength(0);
  });

  it('leaves the Reel cover to its job: a Reel with a cover publishes without sending it', async () => {
    const env = await publishing(post({contentType: 'facebook_reel', media: [withCover()]}), resumable('video_reels'), {});
    expect(env.result?.id).toBe('reel_456');
    expect(env.coverCalls).toEqual([]);
    expect(env.graph.calls.some(call => call.key.endsWith('/thumbnails'))).toBe(false);
  });
});

describe('a photo Story', () => {
  const storyPhoto = (extra: Record<string, unknown> = {}) => image(1, {meta: {width: 1080, height: 1350}, ...extra});

  it('fits the image to 9:16 through the Story composer and publishes it through photo_stories', async () => {
    const env = await publishing(post({contentType: 'facebook_story', media: [storyPhoto()]}), {
      [`POST /${PAGE}/photos`]: ok({id: 'photo_story_1'}),
      [`POST /${PAGE}/photo_stories`]: ok({success: true, post_id: 'story_789'}),
    });
    expect(env.result).toEqual({id: 'story_789', url: `https://www.facebook.com/stories/${PAGE}/story_789`});
    const [photo] = env.calls(`POST /${PAGE}/photos`);
    expect(photo!.body.published).toBe('false');
    expect(photo!.body.url).toMatch(/^https:\/\/story\.example\.workers\.dev\/\?src=/);
    expect(photo!.body.url).toContain('width=1080');
    expect(env.calls(`POST /${PAGE}/photo_stories`)[0]!.body).toEqual({photo_id: 'photo_story_1'});
    expect(env.calls(`POST /${PAGE}/video_stories`)).toHaveLength(0);
  });

  it('only scales a 9:16 image, without the composer', async () => {
    const env = await publishing(post({contentType: 'facebook_story', media: [storyPhoto({meta: {width: 1080, height: 1920}})]}), {
      [`POST /${PAGE}/photos`]: ok({id: 'p1'}),
      [`POST /${PAGE}/photo_stories`]: ok({post_id: 's1'}),
    });
    expect(env.calls(`POST /${PAGE}/photos`)[0]!.body.url).toContain('/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1080,height=1920/');
  });

  it('fails when the photo upload is refused, without calling photo_stories', async () => {
    const env = await publishing(post({contentType: 'facebook_story', media: [storyPhoto()]}), {[`POST /${PAGE}/photos`]: graphError(100, undefined, {message: 'Invalid image'})});
    expect(env.error).toMatchObject({category: 'server_error', userMessage: 'Facebook could not upload the story photo.'});
    expect(env.calls(`POST /${PAGE}/photo_stories`)).toHaveLength(0);
  });

  it('records the warning when the Worker that fills the background is not configured', async () => {
    const env = await publishing(post({contentType: 'facebook_story', media: [storyPhoto()]}), {[`POST /${PAGE}/photos`]: ok({id: 'p1'}), [`POST /${PAGE}/photo_stories`]: ok({post_id: 's1'})}, {transforms: new MediaTransforms({transformBaseUrl: MEDIA_BASE, storyComposerUrl: null})});
    expect(env.result).toMatchObject({media_warnings: ['story_not_composed']});
  });
});

describe('what Facebook answers with an error', () => {
  it('reschedules a graph post when Facebook cannot be reached', async () => {
    const env = await publishing(post(), {[`POST /${PAGE}/feed`]: dropped});
    expect(env.error).toBeInstanceOf(PlatformUnavailableError);
    expect(env.error).toMatchObject({retryDelaySeconds: 60});
  });

  it('throws the typed error on an API error', async () => {
    const env = await publishing(post(), {[`POST /${PAGE}/feed`]: graphError(100, undefined, {message: 'Invalid request', type: 'GraphMethodException'})});
    expect(env.error).toBeInstanceOf(FacebookPublishError);
  });

  it.each([[190, undefined], [102, 463], [190, 463]])('throws the token-expired error for code %i / subcode %s', async (code, subcode) => {
    const env = await publishing(post(), {[`POST /${PAGE}/feed`]: graphError(code, subcode)});
    expect(env.error).toBeInstanceOf(TokenExpiredError);
  });

  it('refuses a content type Facebook cannot publish', async () => {
    const env = await publishing(post({contentType: 'instagram_feed'}), {});
    expect(env.error).toMatchObject({category: 'media_format', userMessage: 'Unsupported Facebook content type: instagram_feed'});
    expect(env.graph.calls).toHaveLength(0);
  });

  it('waits for the limit reset a rate limit carries', async () => {
    const usage = JSON.stringify({[PAGE]: [{type: 'pages', estimated_time_to_regain_access: 30}]});
    const env = await publishing(post(), {[`POST /${PAGE}/feed`]: {status: 400, body: {error: {code: 80001, message: 'Limit'}}, headers: {'X-Business-Use-Case-Usage': usage}}});
    expect(env.error).toMatchObject({category: 'rate_limit', platformErrorCode: '80001'});
    expect((env.error as FacebookPublishError).retryAt).toBeInstanceOf(Date);
  });

  it('keeps the token out of the redacted logs', async () => {
    const env = await publishing(post(), {[`POST /${PAGE}/feed`]: fail(400, {error: {code: 100, message: `bad access_token=${TOKEN}`}})});
    expect(JSON.stringify(env.logs)).not.toContain(TOKEN);
  });

  it('refuses a caption longer than Facebook takes, before sending anything', async () => {
    const env = await publishing(post({content: 'a'.repeat(70_000)}), {});
    expect(env.error).toBeInstanceOf(ContentLimitError);
    expect(env.graph.calls).toHaveLength(0);
  });

  it('refuses a channel that lacks the publish scope, before sending anything', async () => {
    const env = await publishing(post({scopes: ['pages_show_list']}), {});
    expect(env.error).toBeInstanceOf(MissingPermissionError);
    expect(env.graph.calls).toHaveLength(0);
  });
});

// The D5 hardening (a deliberate step beyond TryPost): the network's answer is stored before any wait or second call.
describe('a retry never posts twice (D5)', () => {
  const samePostTwice = async (target: PublishablePost, script: Record<string, Reply | Reply[]>, options: Parameters<typeof setup>[1] = {}) => {
    const first = setup(script, options);
    const one = await first.run(target);
    // The job crashed after Facebook took the post and before it recorded it: the next run starts from what was stored.
    const second = setup({}, options);
    const two = await second.run(target);
    return {first, one, second, two};
  };

  it.each([
    ['a text post', post(), {[`POST /${PAGE}/feed`]: ok({id: 'p1'})}],
    ['a link post', post({content: 'See https://acme.com/x'}), {[`POST /${PAGE}/feed`]: ok({id: 'p1'})}],
    ['one photo', post({media: [image()]}), {[`POST /${PAGE}/photos`]: ok({id: 'a', post_id: 'p1'})}],
    ['a feed video', post({media: [video()]}), {[`POST /${PAGE}/videos`]: ok({id: 'p1'})}],
    ['a Reel', post({contentType: 'facebook_reel', media: [video()]}), {...resumable('video_reels', {id: 'p1'})}],
    ['a video Story', post({contentType: 'facebook_story', media: [video()]}), {...resumable('video_stories', {post_id: 'p1'})}],
    ['a photo Story', post({contentType: 'facebook_story', media: [image(1, {meta: {width: 1080, height: 1920}})]}), {[`POST /${PAGE}/photos`]: ok({id: 'ph'}), [`POST /${PAGE}/photo_stories`]: ok({post_id: 'p1'})}],
  ])('does not call Facebook again for %s that already went out', async (_name, target, script) => {
    const {one, two, second} = await samePostTwice(target, script);
    expect(one.result?.id).toBe('p1');
    expect(two.result?.id).toBe('p1');
    expect(second.graph.calls).toHaveLength(0);
  });

  it('keeps the photos of a multi-image post, so a failed feed post is retried without uploading them again', async () => {
    const target = post({media: [image(1), image(2)]});
    const first = setup({[`POST /${PAGE}/photos`]: [ok({id: 'a'}), ok({id: 'b'})], [`POST /${PAGE}/feed`]: dropped});
    expect((await first.run(target)).error).toBeInstanceOf(PlatformUnavailableError);
    const second = setup({[`POST /${PAGE}/feed`]: ok({id: 'multi'})});
    const again = await second.run(target);
    expect(again.result?.id).toBe('multi');
    expect(second.calls(`POST /${PAGE}/photos`)).toHaveLength(0);
    expect(second.calls(`POST /${PAGE}/feed`)[0]!.body).toMatchObject({'attached_media[0]': JSON.stringify({media_fbid: 'a'}), 'attached_media[1]': JSON.stringify({media_fbid: 'b'})});
  });

  it('keeps the upload session of a Reel Meta could not be reached for, so the retry does not open a second one', async () => {
    const target = post({contentType: 'facebook_reel', media: [video()]});
    const first = setup({...resumable('video_reels'), [UPLOAD_ROUTE]: dropped});
    expect((await first.run(target)).error).toBeInstanceOf(PlatformUnavailableError);
    const second = setup({[UPLOAD_ROUTE]: ok({success: true}), [STATUS_ROUTE]: STATUS_COMPLETE, [`POST /${PAGE}/video_reels`]: ok({success: true, id: 'reel_1'})});
    const again = await second.run(target);
    expect(again.result?.id).toBe('reel_1');
    expect(second.calls(`POST /${PAGE}/video_reels`).map(call => call.body.upload_phase)).toEqual(['finish']);
  });

  it('keeps the upload when only the wait failed, so the retry polls the same video without sending it again', async () => {
    const target = post({contentType: 'facebook_reel', media: [video()]});
    const first = setup({...resumable('video_reels'), [STATUS_ROUTE]: dropped});
    expect((await first.run(target)).error).toBeInstanceOf(PlatformUnavailableError);
    const second = setup({[STATUS_ROUTE]: STATUS_COMPLETE, [`POST /${PAGE}/video_reels`]: ok({success: true, id: 'reel_1'})});
    expect((await second.run(target)).result?.id).toBe('reel_1');
    expect(second.calls(UPLOAD_ROUTE)).toHaveLength(0);
  });

  it('forgets the upload session when Facebook refuses the video for good, so a manual retry opens a new one', async () => {
    const target = post({contentType: 'facebook_reel', media: [video()]});
    const first = setup({...resumable('video_reels'), [UPLOAD_ROUTE]: ok({success: false})});
    expect((await first.run(target)).error).toBeInstanceOf(FacebookPublishError);
    const second = setup(resumable('video_reels'));
    expect((await second.run(target)).result?.id).toBe('reel_456');
    expect(second.calls(`POST /${PAGE}/video_reels`).map(call => call.body.upload_phase)).toEqual(['start', 'finish']);
  });

  it('keeps the photo of a Story Facebook took before the story call failed', async () => {
    const target = post({contentType: 'facebook_story', media: [image(1, {meta: {width: 1080, height: 1920}})]});
    const first = setup({[`POST /${PAGE}/photos`]: ok({id: 'ph'}), [`POST /${PAGE}/photo_stories`]: dropped});
    expect((await first.run(target)).error).toBeInstanceOf(PlatformUnavailableError);
    const second = setup({[`POST /${PAGE}/photo_stories`]: ok({post_id: 'story_1'})});
    expect((await second.run(target)).result?.id).toBe('story_1');
    expect(second.calls(`POST /${PAGE}/photos`)).toHaveLength(0);
  });

  it('writes the step to the post before returning, in a form that survives a restart', async () => {
    const env = await publishing(post(), {[`POST /${PAGE}/feed`]: ok({id: 'p1'})});
    expect(env.written.at(-1)).toEqual({publish_steps: {feed: {id: 'p1'}}});
  });

  it('refuses to guess when Facebook accepts a post and sends no id', async () => {
    const env = await publishing(post(), {[`POST /${PAGE}/feed`]: ok({})});
    expect(env.error).toMatchObject({category: 'unknown'});
  });
});
