import {Readable} from 'node:stream';

import {describe, expect, it, vi} from 'vitest';

import {JOB_TIMEOUT_MS} from '../PostPublishQueue.js';
import type {PublishablePost} from '../NetworkPublisher.js';
import {PinterestPublishError} from '../PinterestErrors.js';
import {PINTEREST_FACTORY, PinterestPublisher, type PinterestPublisherOptions, POLL_ATTEMPTS, POLL_SECONDS, REFUSED_PIN_MAX_RETRIES, REFUSED_PIN_RETRY_DELAY_SECONDS} from '../PinterestPublisher.js';
import type {PostContext} from '../PublishCheckpoint.js';
import {createPublishContext} from '../PublishContext.js';
import {MissingPermissionError, PlatformUnavailableError, TokenExpiredError} from '../PublishErrors.js';

const BASE = 'https://api.pinterest.com/v5';
const PINS = `POST ${BASE}/pins`;
const REGISTER = `POST ${BASE}/media`;
const STATUS = `GET ${BASE}/media/media-1`;
const UPLOAD_URL = 'https://pinterest-media-upload.s3.amazonaws.com/upload';
const UPLOAD = `POST ${UPLOAD_URL}`;
const IMAGE = 'GET https://cdn.test/medias/image.jpg';
const SCOPES = ['boards:read', 'boards:write', 'pins:read', 'pins:write', 'user_accounts:read'];

interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  drop?: true;
}
const registered: Reply = {status: 201, body: {media_id: 'media-1', upload_url: UPLOAD_URL, upload_parameters: {key: 'uploads/video.mp4', AWSAccessKeyId: 'FAKE_KEY'}}};
const stored: Reply = {status: 204};
const succeeded: Reply = {body: {status: 'succeeded'}};
const processing: Reply = {body: {status: 'processing'}};
const pinned = (id = 'pin_123456'): Reply => ({body: {id}});
const image: Reply = {body: 'fake-image-content'};
const dropped: Reply = {drop: true};

interface Call {
  key: string;
  url: string;
  headers: Record<string, string>;
  body: Record<string, any>;
  raw: string;
  bytes: number;
}

/** A scripted Pinterest and CDN: a route is `METHOD url-without-query`; a list is consumed in order and the last reply repeats. */
function scripted(script: Record<string, Reply | Reply[]>) {
  const calls: Call[] = [];
  const queues = new Map(Object.entries(script).map(([key, replies]) => [key, Array.isArray(replies) ? [...replies] : [replies]]));
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? 'GET'} ${url.origin}${url.pathname}`;
    let raw = '';
    let bytes = 0;
    const body = init?.body as unknown;
    if (typeof body === 'string') {
      raw = body;
      bytes = body.length;
    } else if (body !== null && body !== undefined && typeof (body as AsyncIterable<Buffer>)[Symbol.asyncIterator] === 'function') {
      const chunks: Buffer[] = [];
      for await (const chunk of body as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
      raw = Buffer.concat(chunks).toString('latin1');
      bytes = Buffer.concat(chunks).length;
    }
    calls.push({key, url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, body: raw.startsWith('{') ? JSON.parse(raw) : {}, raw, bytes});
    const queue = queues.get(key);
    const reply: Reply = queue === undefined ? {status: 404, body: {code: 2, message: `unscripted ${key}`}} : queue.length > 1 ? queue.shift()! : queue[0]!;
    if (reply.drop) throw new TypeError('fetch failed');
    const text = reply.body === undefined ? '' : typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body);
    return new Response([204, 205].includes(reply.status ?? 200) ? null : text, {status: reply.status ?? 200, headers: reply.headers});
  });
  return {fetch, calls, count: (key: string) => calls.filter(call => call.key === key).length, of: (key: string) => calls.filter(call => call.key === key)};
}

const imageItem = (extra: Record<string, unknown> = {}, path = 'medias/image.jpg') => ({id: `m-${path}`, type: 'image', path, url: `https://cdn.test/${path}`, mime_type: 'image/jpeg', ...extra});
const videoItem = (extra: Record<string, unknown> = {}) => ({id: 'video-1', type: 'video', path: 'medias/video.mp4', url: 'https://cdn.test/medias/video.mp4', mime_type: 'video/mp4', size: 2048, ...extra});

interface PostOptions {
  contentType?: string;
  content?: string | null;
  media?: unknown[];
  meta?: Record<string, unknown>;
  accountMeta?: unknown;
  errorContext?: PostContext | null;
  scopes?: unknown;
}
const makePost = (options: PostOptions = {}): PublishablePost => ({
  id: 'post-1',
  content: options.content === undefined ? 'Check out this pin!' : options.content,
  contentType: options.contentType ?? 'pinterest_pin',
  meta: options.meta ?? {board_id: 'board_123'},
  media: options.media === undefined ? [imageItem()] : options.media,
  errorContext: options.errorContext ?? null,
  account: {platformUserId: 'pinterest_user_123', platform: 'PINTEREST', metaLogin: 'INSTAGRAM', scopes: options.scopes ?? SCOPES, meta: options.accountMeta ?? {}},
});
const videoPost = (options: PostOptions = {}) => makePost({contentType: 'pinterest_video_pin', media: [videoItem()], ...options});
const carouselPost = (options: PostOptions = {}) => makePost({contentType: 'pinterest_carousel', media: [imageItem({}, 'medias/a.jpg'), imageItem({}, 'medias/b.jpg')], ...options});

function setup(script: Record<string, Reply | Reply[]> = {}, options: Partial<PinterestPublisherOptions> & {size?: number} = {}) {
  const api = scripted({[PINS]: pinned(), [IMAGE]: image, [REGISTER]: registered, [UPLOAD]: stored, [STATUS]: succeeded, ...script});
  const logs: string[] = [];
  const sleeps: number[] = [];
  const streams: Readable[] = [];
  const size = options.size ?? 2048;
  const publisher = new PinterestPublisher({
    accessToken: 'pin-token-secret',
    baseUrl: BASE,
    fetch: api.fetch as unknown as typeof globalThis.fetch,
    sleep: async ms => void sleeps.push(ms),
    ownedPaths: ['medias/video.mp4', 'medias/image.jpg', 'medias/a.jpg', 'medias/b.jpg'],
    transforms: {imageFor: (_network: string, file: {path: string}) => ({url: `https://cdn.test/${file.path}`}), feedImage: (file: {path: string}) => ({url: `https://cdn.test/${file.path}`})} as never,
    relay: {size: async () => size, stream: () => Readable.from([Buffer.alloc(size, 'v')])},
    log: {warn: message => void logs.push(message), error: message => void logs.push(message)},
    ...options,
  });
  return {publisher, api, logs, sleeps, streams};
}

const publish = async (post: PublishablePost, script: Record<string, Reply | Reply[]> = {}, options: Parameters<typeof setup>[1] = {}) => {
  const env = setup(script, options);
  let error: unknown;
  let result: Awaited<ReturnType<PinterestPublisher['publish']>> | undefined;
  try {
    result = await env.publisher.publish(post);
  } catch (caught) {
    error = caught;
  }
  return {...env, result, error};
};
const pin = (api: ReturnType<typeof scripted>) => api.of(PINS)[0]!.body;

// Ported from TryPost: tests/Feature/Services/Social/PinterestPublisherTest.php and the publish cases of PublishToSocialPlatformTest. The
// HTTP layer is a scripted fetch; the video bytes come from a stub relay (D2) instead of R2.
describe('an image pin', () => {
  it('sends the image as base64 and answers with the pin address', async () => {
    const {result, api, error} = await publish(makePost());
    expect(error).toBeUndefined();
    expect(result).toEqual({id: 'pin_123456', url: 'https://pinterest.com/pin/pin_123456'});
    expect(pin(api)).toMatchObject({board_id: 'board_123', media_source: {source_type: 'image_base64', content_type: 'image/jpeg', data: Buffer.from('fake-image-content').toString('base64')}});
    expect(api.of(PINS)[0]!.headers).toMatchObject({Authorization: 'Bearer pin-token-secret'});
  });

  it('never puts the token in a URL or a body', async () => {
    const {api} = await publish(videoPost());
    for (const call of api.calls) {
      expect(call.url).not.toContain('pin-token-secret');
      expect(call.raw).not.toContain('pin-token-secret');
    }
  });

  it('refuses a pin without media before calling anything', async () => {
    const {error, api} = await publish(makePost({media: []}));
    expect(error).toMatchObject({userMessage: 'Pinterest requires at least one image', category: 'media_format'});
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it('fails when the image cannot be downloaded', async () => {
    expect((await publish(makePost(), {[IMAGE]: {status: 404, body: 'nope'}})).error).toMatchObject({userMessage: 'Failed to download media: HTTP 404', category: 'server_error'});
    expect((await publish(makePost(), {[IMAGE]: dropped})).error).toMatchObject({userMessage: 'Failed to download media', category: 'server_error'});
  });

  it('refuses an image above what Pinterest takes', async () => {
    const {error, api} = await publish(makePost(), {}, {maxImageBytes: 4});
    expect(error).toMatchObject({category: 'media_format'});
    expect(api.count(PINS)).toBe(0);
  });

  it('stores the pin id before it answers (D5), and a retry never creates a second pin', async () => {
    const stored: PostContext = {};
    const post = makePost();
    const ctx = createPublishContext(post, async (_id, context) => void Object.assign(stored, context));
    const first = setup();
    await first.publisher.publish(post, ctx);
    expect(stored.publish_steps).toEqual({pin: {id: 'pin_123456'}});
    const second = setup();
    const again = await second.publisher.publish(makePost({errorContext: {publish_steps: {pin: {id: 'pin_123456'}}}}));
    expect(again).toEqual({id: 'pin_123456', url: 'https://pinterest.com/pin/pin_123456'});
    expect(second.api.fetch).not.toHaveBeenCalled();
  });

  it('does not repeat the pin when the connection drops while creating it: the pin may exist', async () => {
    const {error, api} = await publish(makePost(), {[PINS]: dropped});
    expect(error).toBeInstanceOf(PinterestPublishError);
    expect(error).toMatchObject({category: 'server_error'});
    expect((error as Error).message).toContain('may already exist');
    expect(api.count(PINS)).toBe(1);
  });

  it('fails a pin Pinterest answers without an id', async () => {
    const {error} = await publish(makePost(), {[PINS]: {body: {}}});
    expect(error).toMatchObject({userMessage: 'Pinterest did not return a pin id.', category: 'server_error'});
  });
});

describe('the board', () => {
  it.each([
    ['pin', makePost],
    ['carousel', carouselPost],
    ['video pin', videoPost],
  ])('a %s without a board is refused with board_id is required', async (_name, make) => {
    const {error, api} = await publish(make({meta: {}, accountMeta: {}}));
    expect(error).toMatchObject({userMessage: 'Pinterest board_id is required', category: 'content_policy'});
    expect(api.count(PINS)).toBe(0);
  });

  it('uses the default board of the account when the post has none', async () => {
    const {api} = await publish(makePost({meta: {}, accountMeta: {default_board_id: 'board_default'}}));
    expect(pin(api).board_id).toBe('board_default');
  });

  it('prefers the board of the post', async () => {
    const {api} = await publish(makePost({meta: {board_id: 'board_post'}, accountMeta: {default_board_id: 'board_default'}}));
    expect(pin(api).board_id).toBe('board_post');
  });

  it('refuses a video pin without registering anything when it has no board', async () => {
    const {api} = await publish(videoPost({meta: {}}));
    expect(api.count(REGISTER)).toBe(0);
  });
});

describe('the text of a pin', () => {
  it('takes the post text as description and ignores the description of the meta', async () => {
    const {api} = await publish(makePost({content: 'Pin caption', meta: {board_id: 'b', description: 'Meta description'}}));
    expect(pin(api).description).toBe('Pin caption');
  });

  it('omits the description when the text is blank', async () => {
    const {api} = await publish(makePost({content: '   '}));
    expect('description' in pin(api)).toBe(false);
  });

  it('cuts the description at 800 characters', async () => {
    const {api} = await publish(makePost({content: 'é'.repeat(900)}));
    expect(Array.from(pin(api).description as string)).toHaveLength(800);
  });

  it('sends the title and the link when given', async () => {
    const {api} = await publish(makePost({meta: {board_id: 'b', title: 'My pin', link: 'https://example.com/post'}}));
    expect(pin(api)).toMatchObject({title: 'My pin', link: 'https://example.com/post'});
  });

  it('truncates the title to 100 characters', async () => {
    const {api} = await publish(makePost({meta: {board_id: 'b', title: 'x'.repeat(150)}}));
    expect(pin(api).title).toBe('x'.repeat(100));
  });

  it('omits a blank title and link', async () => {
    const {api} = await publish(makePost({meta: {board_id: 'b', title: '  ', link: ''}}));
    expect('title' in pin(api)).toBe(false);
    expect('link' in pin(api)).toBe(false);
  });

  it('keeps links intact', async () => {
    const {api} = await publish(makePost({content: 'New post: https://acme.com/blog'}));
    expect(pin(api).description).toBe('New post: https://acme.com/blog');
  });

  it('sends the image alt text, capped to the platform max', async () => {
    const {api} = await publish(makePost({media: [imageItem({meta: {alt_text: 'x'.repeat(600)}})]}));
    expect(pin(api).alt_text).toBe('x'.repeat(500));
  });

  it('omits alt_text when the image has none, and ignores an alt_text of the post meta', async () => {
    const {api} = await publish(makePost({meta: {board_id: 'b', alt_text: 'from the post'}}));
    expect('alt_text' in pin(api)).toBe(false);
  });
});

describe('a carousel', () => {
  it('sends the image addresses, with no alt text', async () => {
    const {result, api} = await publish(carouselPost({media: [imageItem({meta: {alt_text: 'alt'}}, 'medias/a.jpg'), imageItem({}, 'medias/b.jpg')]}));
    expect(result?.id).toBe('pin_123456');
    expect(pin(api)).toMatchObject({board_id: 'board_123', media_source: {source_type: 'multiple_image_urls', items: [{url: 'https://cdn.test/medias/a.jpg'}, {url: 'https://cdn.test/medias/b.jpg'}]}});
    expect('alt_text' in pin(api)).toBe(false);
    expect(api.count(IMAGE)).toBe(0);
  });

  it('refuses fewer than 2 or more than 5 images', async () => {
    const one = await publish(carouselPost({media: [imageItem()]}));
    const six = await publish(carouselPost({media: Array.from({length: 6}, (_unused, index) => imageItem({}, `medias/${index}.jpg`))}));
    for (const {error, api} of [one, six]) {
      expect(error).toMatchObject({userMessage: 'Pinterest carousel requires 2-5 images', category: 'media_format'});
      expect(api.fetch).not.toHaveBeenCalled();
    }
  });

  it('carries the title, description and link', async () => {
    const {api} = await publish(carouselPost({content: 'Carousel text', meta: {board_id: 'b', title: 'T', link: 'https://example.com'}}));
    expect(pin(api)).toMatchObject({description: 'Carousel text', title: 'T', link: 'https://example.com'});
  });
});

describe('a video pin', () => {
  it('registers the media, sends the video to the upload address, waits for it and creates the pin', async () => {
    const {result, api, error} = await publish(videoPost({content: 'Video text', meta: {board_id: 'board_123', title: 'T', link: 'https://example.com'}}));
    expect(error).toBeUndefined();
    expect(result).toEqual({id: 'pin_123456', url: 'https://pinterest.com/pin/pin_123456'});
    expect(api.of(REGISTER)[0]!.body).toEqual({media_type: 'video'});
    const upload = api.of(UPLOAD)[0]!;
    expect(upload.headers).not.toHaveProperty('Authorization');
    expect(upload.headers['Content-Type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(upload.raw).toContain('name="key"');
    expect(upload.raw).toContain('uploads/video.mp4');
    expect(upload.raw).toContain('name="AWSAccessKeyId"');
    expect(upload.raw.lastIndexOf('name="file"')).toBeGreaterThan(upload.raw.lastIndexOf('name="key"'));
    expect(upload.raw).toContain('filename="video.mp4"');
    expect(upload.raw).toContain('v'.repeat(2048));
    expect(Number(upload.headers['Content-Length'])).toBe(upload.bytes);
    expect(pin(api)).toMatchObject({board_id: 'board_123', title: 'T', description: 'Video text', link: 'https://example.com', media_source: {source_type: 'video_id', media_id: 'media-1', cover_image_key_frame_time: 0}});
  });

  it('refuses a video pin without a video', async () => {
    const {error, api} = await publish(videoPost({media: []}));
    expect(error).toMatchObject({userMessage: 'Pinterest requires a video', category: 'media_format'});
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it('refuses a video that is not one of the post\'s own', async () => {
    const {error, api} = await publish(videoPost({media: [videoItem({path: 'medias/other.mp4'})]}));
    expect(error).toBeInstanceOf(PinterestPublishError);
    expect(api.count(REGISTER)).toBe(0);
  });

  it.each([
    ['an offset of 1.4 s', 1400, 1],
    ['an offset of 2.9 s', 2900, 3],
    ['no offset', undefined, 0],
  ])('sends the chosen cover frame rounded to whole seconds, ignoring a stored cover image: %s', async (_name, offset, frame) => {
    const meta = offset === undefined ? {duration: 10} : {duration: 10, cover_offset_ms: offset};
    const {api} = await publish(videoPost({meta: {board_id: 'b', cover_image_url: 'https://example.com/cover.jpg'}, media: [videoItem({meta})]}));
    expect(pin(api).media_source.cover_image_key_frame_time).toBe(frame);
    expect(pin(api).media_source.cover_image_url).toBeUndefined();
  });

  it('waits through pending processing, 5 seconds between checks', async () => {
    const {result, api, sleeps} = await publish(videoPost(), {[STATUS]: [processing, processing, succeeded]});
    expect(result?.id).toBe('pin_123456');
    expect(api.count(STATUS)).toBe(3);
    expect(sleeps).toEqual([5000, 5000]);
  });

  it('treats a processing that never ends as the platform being unavailable, after 60 checks, without creating the pin', async () => {
    const {error, api, sleeps} = await publish(videoPost(), {[STATUS]: processing});
    expect(error).toBeInstanceOf(PlatformUnavailableError);
    expect((error as Error).message).toContain('Pinterest media processing timeout after 60 attempts');
    expect(api.count(STATUS)).toBe(60);
    expect(api.count(PINS)).toBe(0);
    expect(sleeps).toHaveLength(59);
  });

  it('treats an unknown media status as still processing until the timeout', async () => {
    const {error, api} = await publish(videoPost(), {[STATUS]: {body: {status: 'mystery'}}});
    expect((error as Error).message).toContain('last_status=unknown');
    expect(api.count(STATUS)).toBe(60);
  });

  it('fails hard when processing reports failed, without waiting', async () => {
    const {error, api, sleeps} = await publish(videoPost(), {[STATUS]: {body: {status: 'failed', failure_code: 'VIDEO_TOO_LONG'}}});
    expect(error).toBeInstanceOf(PinterestPublishError);
    expect(error).toMatchObject({userMessage: 'Pinterest media processing failed: VIDEO_TOO_LONG', category: 'server_error', platformErrorCode: 'VIDEO_TOO_LONG'});
    expect(api.count(PINS)).toBe(0);
    expect(sleeps).toEqual([]);
  });

  it('turns a media status 401 into an expired token', async () => {
    const {error, api} = await publish(videoPost(), {[STATUS]: {status: 401, body: {message: 'Access token expired.'}}});
    expect(error).toBeInstanceOf(TokenExpiredError);
    expect(api.count(PINS)).toBe(0);
  });

  it('keeps polling through transient status errors', async () => {
    const {result, api, logs} = await publish(videoPost(), {[STATUS]: [{status: 503, body: 'down'}, {status: 500, body: 'down'}, succeeded]});
    expect(result?.id).toBe('pin_123456');
    expect(api.count(STATUS)).toBe(3);
    expect(logs).toHaveLength(2);
  });

  it('treats a dropped status connection as the platform being unavailable, at once', async () => {
    const {error, api, sleeps} = await publish(videoPost(), {[STATUS]: dropped});
    expect(error).toBeInstanceOf(PlatformUnavailableError);
    expect((error as Error).message).toContain('Pinterest media status check connection failed');
    expect(api.count(PINS)).toBe(0);
    expect(sleeps).toEqual([]);
  });

  it.each([
    ['no media id', {status: 201, body: {upload_url: UPLOAD_URL}}, 'Pinterest media registration failed: no media ID returned'],
    ['no upload address', {status: 201, body: {media_id: 'media-1'}}, 'Pinterest did not return upload URL'],
  ])('fails a registration with %s', async (_name, reply, message) => {
    const {error, api} = await publish(videoPost(), {[REGISTER]: reply});
    expect(error).toMatchObject({userMessage: message, category: 'server_error'});
    expect(api.count(UPLOAD)).toBe(0);
  });

  it('maps a refused registration', async () => {
    const {error} = await publish(videoPost(), {[REGISTER]: {status: 403, body: {message: 'no'}}});
    expect(error).toMatchObject({category: 'permission'});
  });

  it('refuses an upload address that is not on Amazon, and never sends the video there', async () => {
    const {error, api} = await publish(videoPost(), {[REGISTER]: {status: 201, body: {media_id: 'media-1', upload_url: 'https://evil.test/upload', upload_parameters: {}}}});
    expect(error).toMatchObject({category: 'server_error'});
    expect(api.fetch).toHaveBeenCalledTimes(1);
  });

  it('fails when the upload is refused, and registers again on the next try', async () => {
    const stored: PostContext = {};
    const post = videoPost();
    const first = setup({[UPLOAD]: {status: 403, body: '<Error>Expired</Error>'}});
    await expect(first.publisher.publish(post, createPublishContext(post, async (_id, context) => void Object.assign(stored, context)))).rejects.toBeInstanceOf(PinterestPublishError);
    expect(post.errorContext?.publish_steps ?? {}).not.toHaveProperty('media');
  });

  it('keeps the registration when the upload could not reach the host, and sends again to the same address', async () => {
    const post = videoPost();
    const ctx = createPublishContext(post, async () => undefined);
    await expect(setup({[UPLOAD]: dropped}).publisher.publish(post, ctx)).rejects.toBeInstanceOf(PlatformUnavailableError);
    expect(post.errorContext?.publish_steps).toHaveProperty('media');
    const retry = setup();
    const result = await retry.publisher.publish(post, ctx);
    expect(result.id).toBe('pin_123456');
    expect(retry.api.count(REGISTER)).toBe(0);
    expect(retry.api.count(UPLOAD)).toBe(1);
  });

  it('stores the media id and the upload before any wait, so a retry after the timeout neither registers nor uploads again (D5)', async () => {
    const post = videoPost();
    const ctx = createPublishContext(post, async () => undefined);
    await expect(setup({[STATUS]: processing}).publisher.publish(post, ctx)).rejects.toBeInstanceOf(PlatformUnavailableError);
    expect(Object.keys(post.errorContext?.publish_steps as object).sort()).toEqual(['media', 'upload']);
    const retry = setup({[STATUS]: succeeded});
    const result = await retry.publisher.publish(post, ctx);
    expect(result.id).toBe('pin_123456');
    expect(retry.api.count(REGISTER)).toBe(0);
    expect(retry.api.count(UPLOAD)).toBe(0);
    expect(retry.api.count(PINS)).toBe(1);
  });

  it('stores the pin id, and a retry after it creates no second pin (D5)', async () => {
    const post = videoPost();
    const ctx = createPublishContext(post, async () => undefined);
    await setup().publisher.publish(post, ctx);
    expect(post.errorContext?.publish_steps).toHaveProperty('pin', {id: 'pin_123456'});
    const retry = setup();
    expect(await retry.publisher.publish(post, ctx)).toMatchObject({id: 'pin_123456'});
    expect(retry.api.fetch).not.toHaveBeenCalled();
  });

  it('a stored video the relay cannot find fails as a media problem', async () => {
    const {error} = await publish(videoPost(), {}, {relay: {size: async () => null, stream: () => Readable.from([])}});
    expect(error).toMatchObject({category: 'media_format'});
  });
});

describe('what Pinterest refuses', () => {
  it.each([
    ['video pin', videoPost],
    ['image pin', makePost],
    ['carousel', carouselPost],
  ])('retries a %s Pinterest refuses with code 1 every 2 minutes, 5 times, then fails with its message', async (_name, make) => {
    const {error} = await publish(make(), {[PINS]: {status: 400, body: {code: 1, message: "Sorry! This site doesn't allow you to save Pins."}}});
    expect(error).toBeInstanceOf(PlatformUnavailableError);
    const unavailable = error as PlatformUnavailableError;
    expect(unavailable).toMatchObject({httpStatus: 400, retryDelaySeconds: 120, maxRetries: 5});
    expect(unavailable.failure).toMatchObject({category: 'refused', userMessage: "Sorry! This site doesn't allow you to save Pins."});
    expect([REFUSED_PIN_RETRY_DELAY_SECONDS, REFUSED_PIN_MAX_RETRIES]).toEqual([120, 5]);
  });

  it('a refused video pin keeps its upload, so the retry only asks for the pin again', async () => {
    const post = videoPost();
    const ctx = createPublishContext(post, async () => undefined);
    await expect(setup({[PINS]: {status: 400, body: {code: 1, message: 'refused'}}}).publisher.publish(post, ctx)).rejects.toBeInstanceOf(PlatformUnavailableError);
    const retry = setup();
    expect((await retry.publisher.publish(post, ctx)).id).toBe('pin_123456');
    expect(retry.api.count(REGISTER) + retry.api.count(UPLOAD)).toBe(0);
  });

  it.each([
    ['another code on a 400', 400, {code: 2, message: 'Board not found.'}],
    ['code 1 on another status', 403, {code: 1, message: "Sorry! This site doesn't allow you to save Pins."}],
  ])('fails a pin at once for any other refusal: %s', async (_name, status, body) => {
    const {error} = await publish(videoPost(), {[PINS]: {status, body}});
    expect(error).toBeInstanceOf(PinterestPublishError);
  });

  it('turns an API error into its mapped failure, and 401 into an expired token', async () => {
    expect((await publish(makePost(), {[PINS]: {status: 500, body: {message: 'boom'}}})).error).toMatchObject({category: 'server_error'});
    expect((await publish(makePost(), {[PINS]: {status: 401, body: {message: 'expired'}}})).error).toBeInstanceOf(TokenExpiredError);
    expect((await publish(makePost(), {[PINS]: {status: 429, body: {message: 'slow'}}})).error).toMatchObject({category: 'rate_limit'});
  });

  it('keeps the token out of the log', async () => {
    const {logs} = await publish(makePost(), {[PINS]: {status: 400, body: {message: 'bad pin-token-secret'}}});
    expect(logs.join(' ')).not.toContain('pin-token-secret');
  });
});

describe('what the post must be', () => {
  it('refuses a content type that is not a Pinterest one', async () => {
    const {error, api} = await publish(makePost({contentType: 'instagram_feed'}));
    expect(error).toMatchObject({userMessage: 'Unsupported content type: instagram_feed', category: 'content_policy'});
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it('refuses a channel without the grant to publish, before any call', async () => {
    const {error, api} = await publish(makePost({scopes: ['boards:read']}));
    expect(error).toBeInstanceOf(MissingPermissionError);
    expect(api.fetch).not.toHaveBeenCalled();
  });
});

describe('the Pinterest row of the registry', () => {
  it('publishes for real with its own publisher', () => {
    expect(PINTEREST_FACTORY).toMatchObject({network: 'PINTEREST', implemented: true});
    const publisher = PINTEREST_FACTORY.createPublisher({accessToken: 'token', baseUrl: BASE}, {medias: [{path: 'a.mp4'}]} as never, {} as never);
    expect(publisher).toBeInstanceOf(PinterestPublisher);
  });

  it('leaves room in the job timeout for the whole media poll', () => {
    expect(POLL_ATTEMPTS * POLL_SECONDS * 1000).toBeLessThan(JOB_TIMEOUT_MS);
    expect(JOB_TIMEOUT_MS - POLL_ATTEMPTS * POLL_SECONDS * 1000).toBeGreaterThanOrEqual(300_000);
  });
});
