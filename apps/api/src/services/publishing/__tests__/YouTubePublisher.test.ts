import {describe, expect, it, vi} from 'vitest';

import type {RelayBlock} from '../../media/MediaRelay.js';
import {MediaRelayError} from '../../media/MediaRelay.js';
import type {PublishablePost, PublishContext} from '../NetworkPublisher.js';
import type {PostContext} from '../PublishCheckpoint.js';
import {createPublishContext} from '../PublishContext.js';
import {ContentLimitError, MissingPermissionError, PlatformUnavailableError, TokenExpiredError} from '../PublishErrors.js';
import {UPLOAD_UNCONFIRMED_MESSAGE, YouTubePublishError} from '../YouTubeErrors.js';
import {YouTubePublisher, type YouTubePublisherOptions} from '../YouTubePublisher.js';

const BASE = 'https://www.googleapis.com/youtube/v3';
const INIT = 'POST https://www.googleapis.com/upload/youtube/v3/videos';
const SESSION = 'https://upload.example.test/session';
const PUT = `PUT ${SESSION}`;
const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];
const MB = 1024 * 1024;

interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  drop?: true;
}
const created: Reply = {status: 200, headers: {Location: SESSION}};
const uploaded = (id = 'short-id'): Reply => ({status: 200, body: {id}});
const partial = (end?: number): Reply => ({status: 308, headers: end === undefined ? {} : {Range: `bytes=0-${end}`}});
const googleError = (status: number, reason: string, message = 'Rejected'): Reply => ({status, body: {error: {code: status, message, errors: [{reason, message}]}}});
const dropped: Reply = {drop: true};

interface Call {
  key: string;
  url: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  bytes: number;
}

/** A scripted Google: a route is `METHOD url-without-query`; a list is consumed in order and the last reply repeats. */
function scriptedGoogle(script: Record<string, Reply | Reply[]>) {
  const calls: Call[] = [];
  const queues = new Map(Object.entries(script).map(([key, replies]) => [key, Array.isArray(replies) ? [...replies] : [replies]]));
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? 'GET'} ${url.origin}${url.pathname}`;
    const raw = init?.body;
    const text = typeof raw === 'string' ? raw : '';
    calls.push({
      key,
      url: String(input),
      query: Object.fromEntries(url.searchParams),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: text !== '' && text.startsWith('{') ? JSON.parse(text) : text,
      bytes: raw instanceof Uint8Array ? raw.length : 0,
    });
    const queue = queues.get(key);
    const reply: Reply = queue === undefined ? {status: 404, body: {error: {code: 404, message: `unscripted ${key}`}}} : queue.length > 1 ? queue.shift()! : queue[0]!;
    if (reply.drop) throw new TypeError('fetch failed');
    return new Response(reply.body === undefined ? '' : JSON.stringify(reply.body), {status: reply.status ?? 200, headers: reply.headers});
  });
  return {fetch, calls, count: (key: string) => calls.filter(call => call.key === key).length, of: (key: string) => calls.filter(call => call.key === key)};
}

const videoItem = (extra: Record<string, unknown> = {}) => ({id: 'video-1', type: 'video', path: 'medias/video.mp4', url: 'https://cdn.test/medias/video.mp4', mime_type: 'video/mp4', original_filename: 'video.mp4', size: 2048, ...extra});
const imageItem = () => ({id: 'img-1', type: 'image', path: 'medias/image.jpg', url: 'https://cdn.test/medias/image.jpg', mime_type: 'image/jpeg', original_filename: 'image.jpg'});

interface PostOptions {
  contentType?: string;
  content?: string | null;
  media?: unknown[];
  meta?: Record<string, unknown>;
  errorContext?: PostContext | null;
  scopes?: unknown;
}
const makePost = (options: PostOptions = {}): PublishablePost => ({
  id: 'post-1',
  content: options.content === undefined ? 'Short title' : options.content,
  contentType: options.contentType ?? 'youtube_short',
  meta: options.meta ?? {},
  media: options.media === undefined ? [videoItem()] : options.media,
  errorContext: options.errorContext ?? null,
  account: {platformUserId: 'UC_channel_123', platform: 'YOUTUBE', metaLogin: 'INSTAGRAM', scopes: options.scopes ?? SCOPES},
});

/** The stored video as the publisher reads it: a size and blocks of `blockBytes` from an offset (filled with `x`). */
function relayOf(size: number | null, blockBytes = size ?? 0) {
  const reads: number[] = [];
  const relay: NonNullable<YouTubePublisherOptions['relay']> = {
    size: async () => size,
    async *blocks(_key: string, from = 0): AsyncGenerator<RelayBlock> {
      reads.push(from);
      const total = size ?? 0;
      for (let start = from; start < total; start += blockBytes) {
        const end = Math.min(start + blockBytes, total) - 1;
        yield {start, end, total, data: Buffer.alloc(end - start + 1, 'x')};
      }
    },
  };
  return {relay, reads};
}

function setup(script: Record<string, Reply | Reply[]> = {}, options: {relay?: YouTubePublisherOptions['relay']; size?: number; blockBytes?: number; owned?: string[]} = {}) {
  const google = scriptedGoogle({[INIT]: created, [PUT]: uploaded(), ...script});
  const logs: string[] = [];
  const publisher = new YouTubePublisher({
    accessToken: 'yt-token-secret',
    baseUrl: BASE,
    fetch: google.fetch as unknown as typeof globalThis.fetch,
    relay: options.relay ?? relayOf(options.size ?? 2048, options.blockBytes).relay,
    ownedPaths: options.owned ?? ['medias/video.mp4'],
    uploadHosts: ['example.test'],
    log: {warn: message => void logs.push(message), error: message => void logs.push(message)},
  });
  return {publisher, google, logs};
}

const publish = async (post: PublishablePost, script: Record<string, Reply | Reply[]> = {}, options: Parameters<typeof setup>[1] = {}) => {
  const env = setup(script, options);
  let error: unknown;
  let result: Awaited<ReturnType<YouTubePublisher['publish']>> | undefined;
  try {
    result = await env.publisher.publish(post);
  } catch (caught) {
    error = caught;
  }
  return {...env, result, error};
};

const metadata = (google: ReturnType<typeof scriptedGoogle>) => google.of(INIT)[0]!.body as {snippet: Record<string, unknown>; status: Record<string, unknown>};

// Ported from TryPost: tests/Feature/Services/Social/YouTubePublisherTest.php and tests/Feature/Services/YouTubePublisherTest.php. The Google
// client TryPost uses is replaced by the resumable upload protocol itself (Google's resumable upload guide), scripted here.
describe('the YouTube upload', () => {
  it('starts a resumable session with the metadata, sends the video and answers with the Shorts address', async () => {
    const {result, google, error} = await publish(makePost({content: 'Short title', meta: {description: 'Full text\nhttps://example.com'}}));
    expect(error).toBeUndefined();
    expect(result).toEqual({id: 'short-id', url: 'https://www.youtube.com/shorts/short-id'});
    const init = google.of(INIT)[0]!;
    expect(init.query).toMatchObject({uploadType: 'resumable', part: 'snippet,status'});
    expect(init.headers).toMatchObject({Authorization: 'Bearer yt-token-secret', 'X-Upload-Content-Length': '2048', 'X-Upload-Content-Type': 'video/mp4'});
    expect(metadata(google).snippet).toMatchObject({title: 'Short title', description: 'Full text\nhttps://example.com', categoryId: '22'});
    expect(metadata(google).status).toMatchObject({privacyStatus: 'public', selfDeclaredMadeForKids: false});
    const put = google.of(PUT)[0]!;
    expect(put.headers).toMatchObject({'Content-Range': 'bytes 0-2047/2048', Authorization: 'Bearer yt-token-secret'});
    expect(put.bytes).toBe(2048);
  });

  it('answers a normal video with its watch address', async () => {
    const {result} = await publish(makePost({contentType: 'youtube_video'}), {[PUT]: uploaded('vid-1')});
    expect(result).toEqual({id: 'vid-1', url: 'https://www.youtube.com/watch?v=vid-1'});
  });

  it('never puts the token in a URL or a body', async () => {
    const {google} = await publish(makePost());
    for (const call of google.calls) {
      expect(call.url).not.toContain('yt-token-secret');
      expect(JSON.stringify(call.body)).not.toContain('yt-token-secret');
    }
  });

  it('sends a video of several blocks one block at a time, each with its own range, and finishes on the last', async () => {
    const size = 2 * MB + 1000;
    const {result, google} = await publish(makePost({media: [videoItem({size})]}), {[PUT]: [partial(MB - 1), partial(2 * MB - 1), uploaded('big-id')]}, {size, blockBytes: MB});
    expect(result?.id).toBe('big-id');
    expect(google.of(PUT).map(call => call.headers['Content-Range'])).toEqual([`bytes 0-${MB - 1}/${size}`, `bytes ${MB}-${2 * MB - 1}/${size}`, `bytes ${2 * MB}-${size - 1}/${size}`]);
    expect(google.of(INIT)).toHaveLength(1);
  });

  it('sends again from where YouTube says it stopped when a block was only partly taken', async () => {
    const size = 2000;
    const {result, google} = await publish(makePost({media: [videoItem({size})]}), {[PUT]: [partial(999), uploaded()]}, {size, blockBytes: 2000});
    expect(result?.id).toBe('short-id');
    expect(google.of(PUT).map(call => [call.headers['Content-Range'], call.bytes])).toEqual([['bytes 0-1999/2000', 2000], ['bytes 1000-1999/2000', 1000]]);
  });

  it('refuses a video that is not one of the post\'s own', async () => {
    const {error, google} = await publish(makePost({media: [videoItem({path: 'medias/other.mp4'})]}));
    expect(error).toBeInstanceOf(YouTubePublishError);
    expect(google.fetch).not.toHaveBeenCalled();
  });
});

describe('what the post must hold', () => {
  it.each([
    ['youtube_short', 'YouTube Shorts requires a video to publish.'],
    ['youtube_video', 'YouTube requires a video to publish.'],
  ])('refuses a %s without media', async (contentType, message) => {
    const {error, google} = await publish(makePost({contentType, media: []}));
    expect(error).toMatchObject({userMessage: message, category: 'media_format'});
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['youtube_short', 'YouTube Shorts only supports video content.'],
    ['youtube_video', 'YouTube only supports video content.'],
  ])('refuses a %s whose media is not a video', async (contentType, message) => {
    const {error, google} = await publish(makePost({contentType, media: [imageItem()]}));
    expect(error).toMatchObject({userMessage: message, category: 'media_format'});
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it('refuses a post type YouTube does not have', async () => {
    const {error} = await publish(makePost({contentType: 'youtube_story'}));
    expect(error).toMatchObject({category: 'media_format'});
  });

  it('refuses a post with neither a title nor any text', async () => {
    const {error, google} = await publish(makePost({content: null, meta: {description: 'A valid description is not a title'}}));
    expect(error).toMatchObject({userMessage: 'Add a title for the video, or write the post text.', category: 'content_policy'});
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it('holds the post back when the channel lacks the publish scope, and when the caption is too long', async () => {
    expect((await publish(makePost({scopes: ['https://www.googleapis.com/auth/youtube.readonly']}))).error).toBeInstanceOf(MissingPermissionError);
    expect((await publish(makePost({content: 'a'.repeat(5001)}))).error).toBeInstanceOf(ContentLimitError);
  });

  it.each([
    ['an empty file', 0],
    ['a file of 5 bytes', 5],
    ['a file under 1 KB', 1023],
  ])('aborts before any upload for %s', async (_name, size) => {
    const {error, google} = await publish(makePost({media: [videoItem({size})]}), {}, {size});
    expect(error).toMatchObject({category: 'media_format'});
    expect((error as YouTubePublishError).userMessage).toContain('too small or empty');
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['the stored video is gone', relayOf(null).relay, 'media_format'],
    [
      'the storage cannot be read',
      {size: async () => Promise.reject(new Error('R2 down')), blocks: async function* () {}} as unknown as NonNullable<YouTubePublisherOptions['relay']>,
      'server_error',
    ],
  ])('fails without starting an upload when %s', async (_name, relay, category) => {
    const {error, google} = await publish(makePost(), {}, {relay});
    expect(error).toBeInstanceOf(YouTubePublishError);
    expect((error as YouTubePublishError).category).toBe(category);
    expect(google.fetch).not.toHaveBeenCalled();
  });
});

describe('the description and title', () => {
  it.each([
    ['multibyte overflow', 'é'.repeat(2501), 'The YouTube description must not exceed 5,000 bytes.'],
    ['ascii overflow', 'a'.repeat(5001), 'The YouTube description must not exceed 5,000 bytes.'],
    ['emoji overflow', '😀'.repeat(1251), 'The YouTube description must not exceed 5,000 bytes.'],
    ['invalid metadata type', ['invalid'], 'The YouTube description must be valid text.'],
  ])('rejects stored invalid data before any network work: %s', async (_name, description, message) => {
    const {error, google} = await publish(makePost({meta: {description}}));
    expect(error).toMatchObject({userMessage: message, category: 'content_policy'});
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['custom multiline description', 'Full text\nhttps://example.com', 'Full text\nhttps://example.com'],
    ['programming text', 'if (a < b && c > d) {}', 'if (a < b && c > d) {}'],
    ['literal markup', '<p>Text about HTML</p>', '<p>Text about HTML</p>'],
    ['multibyte byte limit', 'é'.repeat(2500), 'é'.repeat(2500)],
    ['emoji byte limit', '😀'.repeat(1250), '😀'.repeat(1250)],
    ['surrounding whitespace', '  Full text\nhttps://example.com  ', '  Full text\nhttps://example.com  '],
    ['null description', null, 'Short title'],
    ['empty description', '', 'Short title'],
    ['blank description', ' \n ', 'Short title'],
    ['non-breaking spaces', '  ', 'Short title'],
  ])('puts the description in the upload request: %s', async (_name, description, expected) => {
    const {google, error} = await publish(makePost({content: 'Short title', meta: {description}}));
    expect(error).toBeUndefined();
    expect(metadata(google).snippet).toMatchObject({title: 'Short title', description: expected});
  });

  it('builds the metadata of two posts independently', async () => {
    const first = await publish(makePost({meta: {description: 'First channel description'}}));
    const second = await publish(makePost({meta: {description: 'Second channel description'}}));
    expect(metadata(first.google).snippet.description).toBe('First channel description');
    expect(metadata(second.google).snippet.description).toBe('Second channel description');
  });

  it('derives the title from the first non-empty line, in characters and not bytes', async () => {
    const accented = 'ção'.repeat(40);
    const {google} = await publish(makePost({content: accented}));
    expect(metadata(google).snippet.title).toBe(Array.from(accented).slice(0, 100).join(''));
    expect(Buffer.byteLength(accented)).toBeGreaterThan(100);
  });

  it.each([
    ['single line', 'My awesome short video', 'My awesome short video'],
    ['keeps every sentence of the line', 'First sentence. Second part.\nSecond line', 'First sentence. Second part.'],
    ['cuts at 100 characters', 'A'.repeat(200), 'A'.repeat(100)],
  ])('uses the caption as the title: %s', async (_name, content, expected) => {
    const {google} = await publish(makePost({content}));
    expect(metadata(google).snippet.title).toBe(expected);
  });

  it('takes the title the composer fills in for the same caption', async () => {
    const {google} = await publish(makePost({content: '<p></p><p>First &amp; best</p><p>Second</p>'}));
    expect(metadata(google).snippet.title).toBe('First & best');
  });

  it('sends the explicit title, even for a post without content', async () => {
    const {google, error} = await publish(makePost({content: null, meta: {title: 'Only a title'}}));
    expect(error).toBeUndefined();
    expect(metadata(google).snippet.title).toBe('Only a title');
  });

  it('fails a stored title with angle brackets before any upload', async () => {
    const {error, google} = await publish(makePost({meta: {title: 'a <b> title'}}));
    expect(error).toMatchObject({userMessage: 'The YouTube title cannot contain < or >.', category: 'content_policy'});
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it('turns a long content into the description while the title stays short', async () => {
    const {google} = await publish(makePost({content: 'word '.repeat(400)}));
    expect(Array.from(String(metadata(google).snippet.title)).length).toBeLessThanOrEqual(100);
    expect(metadata(google).snippet.description).toBe('word '.repeat(400).trim());
  });
});

describe('the video metadata', () => {
  it('reaches videos.insert', async () => {
    const {google} = await publish(
      makePost({content: 'Short title. More text', meta: {title: 'My explicit title', category_id: '27', privacy_status: 'unlisted', license: 'creativeCommon', notify_subscribers: false, embeddable: false, made_for_kids: true, is_ai_generated: true}}),
    );
    expect(google.of(INIT)[0]!.query.notifySubscribers).toBe('false');
    expect(metadata(google).snippet).toMatchObject({title: 'My explicit title', categoryId: '27'});
    expect(metadata(google).status).toEqual({privacyStatus: 'unlisted', license: 'creativeCommon', embeddable: false, selfDeclaredMadeForKids: true, containsSyntheticMedia: true});
  });

  it('publishes a post without metadata with today\'s defaults', async () => {
    const {google} = await publish(makePost({content: 'Short title. More text'}));
    expect(google.of(INIT)[0]!.query).not.toHaveProperty('notifySubscribers');
    expect(metadata(google).snippet).toMatchObject({title: 'Short title. More text', categoryId: '22'});
    expect(metadata(google).status).toEqual({privacyStatus: 'public', license: 'youtube', embeddable: true, selfDeclaredMadeForKids: false, containsSyntheticMedia: false});
  });

  it('sends a category YouTube does not list as People & Blogs', async () => {
    const {google} = await publish(makePost({meta: {category_id: '999'}}));
    expect(metadata(google).snippet.categoryId).toBe('22');
  });
});

describe('what Google answers', () => {
  it.each([
    ['an invalid description at initialization', INIT, 400, 'invalidDescription', 'Video description is invalid.'],
    ['an invalid description during the upload', PUT, 400, 'invalidDescription', 'Video description is invalid.'],
  ])('reports %s', async (_name, route, status, reason, message) => {
    const {error} = await publish(makePost(), {[route]: googleError(status, reason, 'Invalid request')});
    expect(error).toBeInstanceOf(YouTubePublishError);
    expect(error).toMatchObject({userMessage: message, category: 'content_policy', platformErrorCode: reason});
  });

  it.each([
    ['at initialization', INIT],
    ['during the upload', PUT],
  ])('turns a 401 %s into an expired token', async (_name, route) => {
    const {error} = await publish(makePost(), {[route]: googleError(401, 'authError', 'Invalid request')});
    expect(error).toBeInstanceOf(TokenExpiredError);
  });

  it('turns the authError reason of a 403 into an expired token', async () => {
    expect((await publish(makePost(), {[INIT]: googleError(403, 'authError')})).error).toBeInstanceOf(TokenExpiredError);
  });

  it('answers a session without a Location as a server error', async () => {
    const {error} = await publish(makePost(), {[INIT]: {status: 200}});
    expect(error).toMatchObject({category: 'server_error'});
  });

  it('fails when the last answer carries no video', async () => {
    const {error} = await publish(makePost(), {[PUT]: {status: 200, body: {}}});
    expect(error).toMatchObject({userMessage: 'YouTube upload failed: no video object returned', category: 'server_error'});
  });

  it('never logs the token or the body of a failed upload', async () => {
    const {logs} = await publish(makePost(), {[PUT]: googleError(400, 'invalidDescription', 'yt-token-secret leaked')});
    expect(logs.join(' ')).not.toContain('yt-token-secret');
  });
});

describe('a server error is retried only while the video cannot exist', () => {
  it.each([
    ['starting the upload session', INIT, 2048],
    ['a block before the last one', PUT, 2 * MB],
  ])('retries after a Google 503 while %s', async (_name, route, size) => {
    const {error, logs} = await publish(makePost({media: [videoItem({size})]}), {[route]: googleError(503, 'backendError', 'Backend Error')}, {size, blockBytes: MB});
    expect(error).toBeInstanceOf(PlatformUnavailableError);
    expect((error as PlatformUnavailableError).httpStatus).toBe(503);
    expect(logs.join(' ')).not.toContain('YouTube upload failed');
  });

  it('retries a backendError below 500 without an http status', async () => {
    const {error} = await publish(makePost(), {[INIT]: googleError(400, 'backendError', 'Backend Error')});
    expect(error).toBeInstanceOf(PlatformUnavailableError);
    expect((error as PlatformUnavailableError).httpStatus).toBeNull();
  });

  it('retries a dropped connection before the last block, and when the session starts', async () => {
    expect((await publish(makePost(), {[INIT]: dropped})).error).toBeInstanceOf(PlatformUnavailableError);
    const size = 2 * MB;
    expect((await publish(makePost({media: [videoItem({size})]}), {[PUT]: dropped}, {size, blockBytes: MB})).error).toBeInstanceOf(PlatformUnavailableError);
  });

  it('does not retry a 5xx on the last block, because the video may exist', async () => {
    const {error} = await publish(makePost(), {[PUT]: googleError(503, 'backendError', 'Backend Error')});
    expect(error).toBeInstanceOf(YouTubePublishError);
    expect(error).toMatchObject({category: 'server_error', userMessage: UPLOAD_UNCONFIRMED_MESSAGE, platformErrorCode: 'backendError'});
  });

  it('does not retry a dropped connection on the last block either', async () => {
    const {error} = await publish(makePost(), {[PUT]: dropped});
    expect(error).toMatchObject({category: 'server_error', userMessage: UPLOAD_UNCONFIRMED_MESSAGE});
  });

  it('treats a 501 as permanent, never as an outage', async () => {
    const {error} = await publish(makePost(), {[INIT]: googleError(501, 'notImplemented', 'Not implemented')});
    expect(error).toBeInstanceOf(YouTubePublishError);
    expect(error).toMatchObject({category: 'unknown'});
  });

  it('retries when the storage cannot be read in the middle of the video', async () => {
    const size = 2 * MB;
    const relay: NonNullable<YouTubePublisherOptions['relay']> = {
      size: async () => size,
      async *blocks() {
        yield {start: 0, end: MB - 1, total: size, data: Buffer.alloc(MB)};
        throw new MediaRelayError('media_read_failed', 'The stored media could not be read');
      },
    };
    const {error} = await publish(makePost({media: [videoItem({size})]}), {[PUT]: partial(MB - 1)}, {relay});
    expect(error).toBeInstanceOf(PlatformUnavailableError);
  });

  it('fails a video that changed while it was being read', async () => {
    const size = 2 * MB;
    const relay: NonNullable<YouTubePublisherOptions['relay']> = {
      size: async () => size,
      blocks: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.reject(new MediaRelayError('media_changed', 'The stored media changed while it was being read')),
        }),
      }),
    };
    const {error} = await publish(makePost({media: [videoItem({size})]}), {}, {relay});
    expect(error).toMatchObject({category: 'server_error'});
  });
});

// Decision D5: what YouTube answered is stored before anything else happens.
describe('checkpoints (decision D5)', () => {
  const holder = (post: PublishablePost): {ctx: PublishContext; writes: PostContext[]} => {
    const writes: PostContext[] = [];
    return {ctx: createPublishContext(post, async (_id, context) => void writes.push(JSON.parse(JSON.stringify(context)) as PostContext)), writes};
  };
  const stepsOf = (context: PostContext | null | undefined) => (context?.publish_steps ?? {}) as Record<string, unknown>;

  it('stores the session and then the video id before the publication is returned', async () => {
    const post = makePost();
    const {ctx, writes} = holder(post);
    const {publisher} = setup();
    await publisher.publish(post, ctx);
    expect(stepsOf(writes[0])).toEqual({upload_session: {uri: SESSION}});
    expect(stepsOf(writes.at(-1))).toEqual({upload_session: {uri: SESSION}, upload: {id: 'short-id'}});
  });

  it('does not upload again once the video id is stored: a new run only answers with it', async () => {
    const post = makePost();
    const {ctx} = holder(post);
    const first = setup();
    await first.publisher.publish(post, ctx);
    const second = setup();
    const result = await second.publisher.publish(post, ctx);
    expect(result).toEqual({id: 'short-id', url: 'https://www.youtube.com/shorts/short-id'});
    expect(second.google.fetch).not.toHaveBeenCalled();
  });

  it('does not upload again when a crash left the video id stored and the post unpublished', async () => {
    const post = makePost({errorContext: {publish_steps: {upload_session: {uri: SESSION}, upload: {id: 'kept-id'}}}});
    const {google, publisher} = setup();
    const result = await publisher.publish(post, holder(post).ctx);
    expect(result.id).toBe('kept-id');
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it('resumes a stored session from what YouTube already holds, and reads only the rest from storage', async () => {
    const size = 3 * MB;
    const post = makePost({media: [videoItem({size})], errorContext: {publish_steps: {upload_session: {uri: SESSION}}}});
    const source = relayOf(size, MB);
    const {google, publisher} = setup({[PUT]: [partial(MB - 1), partial(2 * MB - 1), uploaded('resumed')]}, {relay: source.relay, size});
    const result = await publisher.publish(post, holder(post).ctx);
    expect(result.id).toBe('resumed');
    expect(google.count(INIT)).toBe(0);
    const [query, ...blocks] = google.of(PUT);
    expect(query!.headers['Content-Range']).toBe(`bytes */${size}`);
    expect(blocks.map(call => call.headers['Content-Range'])).toEqual([`bytes ${MB}-${2 * MB - 1}/${size}`, `bytes ${2 * MB}-${size - 1}/${size}`]);
    expect(source.reads).toEqual([MB]);
  });

  it('answers with the video when the stored session says the upload had finished', async () => {
    const post = makePost({errorContext: {publish_steps: {upload_session: {uri: SESSION}}}});
    const {google, publisher} = setup({[PUT]: uploaded('already-there')});
    const result = await publisher.publish(post, holder(post).ctx);
    expect(result.id).toBe('already-there');
    expect(google.count(PUT)).toBe(1);
  });

  it('starts a new session when the stored one is gone', async () => {
    const post = makePost({errorContext: {publish_steps: {upload_session: {uri: SESSION}}}});
    const {ctx, writes} = holder(post);
    const {google, publisher} = setup({[PUT]: [googleError(404, 'notFound'), uploaded('fresh')]});
    const result = await publisher.publish(post, ctx);
    expect(result.id).toBe('fresh');
    expect(google.count(INIT)).toBe(1);
    expect(stepsOf(writes.at(-1))).toMatchObject({upload: {id: 'fresh'}});
  });

  it('retries the outage of the status question, and does not discard a session that cannot be asked about now', async () => {
    const post = makePost({errorContext: {publish_steps: {upload_session: {uri: SESSION}}}});
    const {google, publisher} = setup({[PUT]: googleError(503, 'backendError')});
    await expect(publisher.publish(post, holder(post).ctx)).rejects.toBeInstanceOf(PlatformUnavailableError);
    expect(google.count(INIT)).toBe(0);
  });

  it('keeps the session when the upload fails after it, so a retry resumes instead of starting over', async () => {
    const size = 2 * MB;
    const post = makePost({media: [videoItem({size})]});
    const {ctx, writes} = holder(post);
    const {publisher} = setup({[PUT]: googleError(503, 'backendError')}, {size, blockBytes: MB});
    await expect(publisher.publish(post, ctx)).rejects.toBeInstanceOf(PlatformUnavailableError);
    expect(stepsOf(writes.at(-1))).toEqual({upload_session: {uri: SESSION}});
  });

  it('runs without a context (a publish outside the job)', async () => {
    const {publisher} = setup();
    await expect(publisher.publish(makePost())).resolves.toMatchObject({id: 'short-id'});
  });
});
