import {describe, expect, it, vi} from 'vitest';

import {GraphClient} from '../GraphClient.js';
import {MediaTransforms} from '../../media/MediaTransforms.js';
import {MEDIA_WARNINGS_RESULT, type PublishablePost} from '../NetworkPublisher.js';
import {type PostContext, PUBLISH_STEPS, TIKTOK_INIT_AT, TIKTOK_PUBLISH_ID, TIKTOK_STATUS} from '../PublishCheckpoint.js';
import {createPublishContext} from '../PublishContext.js';
import {ContentLimitError, MissingPermissionError, PlatformUnavailableError, TokenExpiredError} from '../PublishErrors.js';
import {TIKTOK_FACTORY} from '../TikTokFactory.js';
import {TikTokPublisher, TIKTOK_STATUS_MAX_RETRIES} from '../TikTokPublisher.js';
import {TikTokPublishError, tiktokPublishStatus, TIKTOK_PUBLISH_STATUSES, TIKTOK_UNCONFIRMED_MESSAGE} from '../TikTokErrors.js';
import {dropped, fail, item, MEDIA_BASE, ok, type Reply, scriptedGraph, TRANSFORMS} from './harness.js';

vi.mock('../../S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`}));

const BASE = 'https://open.tiktokapis.com/v2';
const VIDEO_INIT = 'POST /post/publish/video/init/';
const PHOTO_INIT = 'POST /post/publish/content/init/';
const STATUS = 'POST /post/publish/status/fetch/';
const T0 = Date.parse('2026-10-10T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

type Script = Record<string, Reply | Reply[]>;

const post = (overrides: Partial<PublishablePost> & {username?: string | null; scopes?: unknown} = {}): PublishablePost => {
  const {username, scopes, ...rest} = overrides;
  return {
    id: 'post-1',
    content: 'Check out this TikTok video!',
    contentType: 'tiktok_video',
    meta: {privacy_level: 'SELF_ONLY'},
    media: [],
    errorContext: null,
    account: {platformUserId: 'tiktok123', platform: 'TIKTOK', username: username === undefined ? 'tiktoker' : username, metaLogin: 'INSTAGRAM', scopes: scopes ?? ['video.publish']},
    ...rest,
  };
};

const clip = (extra: Record<string, unknown> = {}) => item('video', {id: 'clip-1', path: 'medias/test-video.mp4', ...extra});
const photo = (id: string, meta: Record<string, unknown> = {width: 1080, height: 1080}, extra: Record<string, unknown> = {}) => item('image', {id, path: `medias/${id}.jpg`, meta, ...extra});
const done = (data: Record<string, unknown> = {}): Reply => ok({data: {status: 'PUBLISH_COMPLETE', ...data}});
const refused = (code: string, status = 400): Reply => ({status, body: {error: {code, message: code}}});
const INVALID_PUBLISH_ID = refused('invalid_params');

/** A straight run: the init answers its publish id and the first status check says it is done. */
const flow = (publishId = 'pub_123', data: Record<string, unknown> = {}, init = VIDEO_INIT): Script => ({[init]: ok({data: {publish_id: publishId}}), [STATUS]: done(data)});

async function publish(subject: PublishablePost, script: Script = flow(), options: {transforms?: typeof TRANSFORMS} = {}) {
  const graph = scriptedGraph(script);
  const sleeps: number[] = [];
  const written: PostContext[] = [];
  const logs: Array<{level: string; message: string}> = [];
  let clock = T0;
  const ctx = createPublishContext(subject, async (_id, context) => void written.push(JSON.parse(JSON.stringify(context)) as PostContext));
  const publisher = new TikTokPublisher({
    client: new GraphClient('tiktok-token', {fetch: graph.fetch as unknown as typeof globalThis.fetch, sleep: async () => undefined, retryDelayMs: 0}),
    baseUrl: BASE,
    transforms: new MediaTransforms(options.transforms ?? TRANSFORMS),
    sleep: async ms => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => new Date(clock),
    log: {warn: message => void logs.push({level: 'warn', message}), error: message => void logs.push({level: 'error', message})},
  });
  let result: Awaited<ReturnType<TikTokPublisher['publish']>> | undefined;
  let error: unknown;
  try {
    result = await publisher.publish(subject, ctx);
  } catch (caught) {
    error = caught;
  }
  const bodyOf = (key: string) => graph.calls.find(call => call.key === key)?.body as Record<string, any> | undefined;
  return {graph, result, error, sleeps, written, logs, bodyOf, publisher, ctx};
}

const resumed = (publishId: string, extra: PostContext = {}): PostContext => ({[TIKTOK_PUBLISH_ID]: publishId, ...extra});
const sinceAccepted = (seconds: number) => iso(T0 - seconds * 1000);
const pending = (error: unknown) => {
  expect(error).toBeInstanceOf(PlatformUnavailableError);
  return error as PlatformUnavailableError;
};

// Ported from TryPost: tests/Feature/Services/Social/TikTokPublisherTest.php (and PublishStatusTest).
describe('which post it publishes', () => {
  it('needs media', async () => {
    const run = await publish(post());
    expect(run.error).toBeInstanceOf(TikTokPublishError);
    expect(run.error).toMatchObject({userMessage: 'TikTok requires media (video or photos) to publish.', category: 'media_format'});
    expect(run.graph.calls).toHaveLength(0);
  });

  it('refuses media that is neither a video nor an image', async () => {
    const run = await publish(post({media: [item('image', {id: 'doc', path: 'medias/doc.pdf', type: 'document', mime_type: 'application/pdf'})]}));
    expect(run.error).toMatchObject({userMessage: 'TikTok only supports video or image content.', category: 'media_format'});
    expect(run.graph.calls).toHaveLength(0);
  });

  it('decides the format by the first media: a video first is a video post, an image first is a photo post of the images only', async () => {
    const video = await publish(post({media: [clip(), photo('p1')]}));
    expect(video.graph.calls[0]!.key).toBe(VIDEO_INIT);
    const photos = await publish(post({media: [photo('p1'), clip(), photo('p2')]}), flow('pub_p', {}, PHOTO_INIT));
    expect(photos.graph.calls[0]!.key).toBe(PHOTO_INIT);
    expect(photos.bodyOf(PHOTO_INIT)!.source_info.photo_images).toHaveLength(2);
  });
});

describe('a video post', () => {
  it('pulls the video from its public URL, waits five seconds and reads the status', async () => {
    const run = await publish(post({media: [clip()]}));
    expect(run.result).toEqual({id: 'pub_123', url: 'https://www.tiktok.com/@tiktoker'});
    expect(run.bodyOf(VIDEO_INIT)).toEqual({
      post_info: {title: 'Check out this TikTok video!', privacy_level: 'SELF_ONLY', disable_duet: true, disable_comment: true, disable_stitch: true},
      source_info: {source: 'PULL_FROM_URL', video_url: 'https://media.example.com/medias/test-video.mp4'},
    });
    expect(run.graph.calls.map(call => call.key)).toEqual([VIDEO_INIT, STATUS]);
    expect(run.graph.calls[0]!.headers.Authorization).toBe('Bearer tiktok-token');
    expect(run.bodyOf(STATUS)).toEqual({publish_id: 'pub_123'});
    expect(run.sleeps).toEqual([5000]);
  });

  it('sends the caption in the title field, never the description, and keeps links intact', async () => {
    const run = await publish(post({content: 'New post: https://acme.com/blog', media: [clip()]}));
    expect(run.bodyOf(VIDEO_INIT)!.post_info.title).toBe('New post: https://acme.com/blog');
    expect(run.bodyOf(VIDEO_INIT)!.post_info).not.toHaveProperty('description');
  });

  it('sends the meta settings of the post', async () => {
    const run = await publish(post({media: [clip()], meta: {privacy_level: 'PUBLIC_TO_EVERYONE', allow_comments: true, allow_duet: false, allow_stitch: true, is_aigc: true, brand_content_toggle: true, brand_organic_toggle: false}}));
    const info = run.bodyOf(VIDEO_INIT)!.post_info;
    expect(info).toMatchObject({privacy_level: 'PUBLIC_TO_EVERYONE', disable_comment: false, disable_duet: true, disable_stitch: false, is_aigc: true, brand_content_toggle: true});
    expect(info).not.toHaveProperty('brand_organic_toggle');
  });

  it('turns every interaction off by default and leaves out the flags that are off', async () => {
    const run = await publish(post({media: [clip()], meta: {privacy_level: 'PUBLIC_TO_EVERYONE'}}));
    const info = run.bodyOf(VIDEO_INIT)!.post_info;
    expect(info).toMatchObject({privacy_level: 'PUBLIC_TO_EVERYONE', disable_comment: true, disable_duet: true, disable_stitch: true});
    for (const key of ['is_aigc', 'brand_content_toggle', 'brand_organic_toggle']) expect(info).not.toHaveProperty(key);
  });

  it('does not send auto_add_music for a video', async () => {
    const run = await publish(post({media: [clip()], meta: {privacy_level: 'SELF_ONLY', auto_add_music: true}}));
    expect(run.bodyOf(VIDEO_INIT)!.post_info).not.toHaveProperty('auto_add_music');
  });

  it.each([
    ['1.5 s', 1500, true],
    ['no offset', undefined, false],
  ])('sends the chosen cover frame as video_cover_timestamp_ms (%s)', async (_name, offset, sent) => {
    const run = await publish(post({media: [clip({meta: {duration: 10, ...(offset === undefined ? {} : {cover_offset_ms: offset})}})]}));
    const info = run.bodyOf(VIDEO_INIT)!.post_info;
    expect('video_cover_timestamp_ms' in info).toBe(sent);
    if (sent) expect(info.video_cover_timestamp_ms).toBe(offset);
  });

  it('publishes with the privacy the user picked and never asks TikTok for the creator info', async () => {
    const run = await publish(post({media: [clip()]}), {...flow('pub_fallback_123'), 'POST /post/publish/creator_info/query/': fail(500, {error: {code: 'internal_error'}})});
    expect(run.result!.id).toBe('pub_fallback_123');
    expect(run.bodyOf(VIDEO_INIT)!.post_info.privacy_level).toBe('SELF_ONLY');
    expect(run.graph.calls.map(call => call.key)).not.toContain('POST /post/publish/creator_info/query/');
  });

  it('keeps the profile url while TikTok has not reported the video id, and no url without a username', async () => {
    for (const data of [{publicaly_available_post_id: []}, {}, {publicaly_available_post_id: [null]}, {publicaly_available_post_id: ['']}, {publicaly_available_post_id: ['   ']}]) {
      const run = await publish(post({media: [clip()], meta: {privacy_level: 'PUBLIC_TO_EVERYONE'}}), flow('v_pub_url~v2-1.missing-id', data));
      expect(run.result).toEqual({id: 'v_pub_url~v2-1.missing-id', url: 'https://www.tiktok.com/@tiktoker'});
    }
    const anonymous = await publish(post({media: [clip()], username: null}));
    expect(anonymous.result).toEqual({id: 'pub_123', url: null});
  });

  it.each([
    ['an integer', '[7694308097568836885]'],
    ['a string', '["7694308097568836885"]'],
  ])('keeps the public post id returned as %s, without losing digits to a JSON number', async (_name, list) => {
    // The id is a 64-bit integer: it is read from the text of the answer, since a JavaScript number cannot hold it.
    const calls: string[] = [];
    const fetch = async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(`{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":${list}}}`, {status: 200});
    };
    const publisher = new TikTokPublisher({client: new GraphClient('t', {fetch: fetch as unknown as typeof globalThis.fetch}), baseUrl: BASE, transforms: new MediaTransforms(TRANSFORMS), sleep: async () => undefined});
    expect(await publisher.publish(post({errorContext: resumed('p_pub_url~123')}))).toEqual({id: '7694308097568836885', url: 'https://www.tiktok.com/@tiktoker/video/7694308097568836885'});
    expect(calls).toHaveLength(1);
  });
});

describe('a photo post', () => {
  it('pulls the photos by URL as a direct post and sends the caption as the description', async () => {
    const run = await publish(post({contentType: 'tiktok_photo', media: [photo('p1')]}), flow('pub_photo_123', {}, PHOTO_INIT));
    expect(run.result!.id).toBe('pub_photo_123');
    expect(run.bodyOf(PHOTO_INIT)).toEqual({
      post_info: {description: 'Check out this TikTok video!', privacy_level: 'SELF_ONLY', disable_comment: true},
      source_info: {source: 'PULL_FROM_URL', photo_cover_index: 0, photo_images: ['https://media.example.com/medias/p1.jpg']},
      post_mode: 'DIRECT_POST',
      media_type: 'PHOTO',
    });
  });

  it('sends auto_add_music and no duet, stitch, AI or title field', async () => {
    const run = await publish(post({media: [photo('p1')], meta: {privacy_level: 'SELF_ONLY', allow_comments: true, auto_add_music: true, allow_duet: true, allow_stitch: true, is_aigc: true}}), flow('pub_music_123', {}, PHOTO_INIT));
    const info = run.bodyOf(PHOTO_INIT)!.post_info;
    expect(info).toMatchObject({auto_add_music: true, disable_comment: false});
    for (const key of ['disable_duet', 'disable_stitch', 'is_aigc', 'title']) expect(info).not.toHaveProperty(key);
    expect(info).toHaveProperty('description');
  });

  it('passes a photo within the limit through as it is, with nothing downloaded or hosted', async () => {
    const run = await publish(post({media: [photo('ok', {width: 1080, height: 1920})]}), flow('pub_pass', {}, PHOTO_INIT));
    expect(run.bodyOf(PHOTO_INIT)!.source_info.photo_images).toEqual(['https://media.example.com/medias/ok.jpg']);
    expect(run.graph.calls.map(call => call.key)).toEqual([PHOTO_INIT, STATUS]);
  });

  it.each([
    ['wider than 1080 px', {width: 1254, height: 1254}],
    ['of unknown size', {}],
  ])('asks Cloudflare for a photo %s at 1080 px, so nothing is decoded or hosted here', async (_name, meta) => {
    const run = await publish(post({media: [photo('big', meta)]}), flow('pub_resize', {}, PHOTO_INIT));
    expect(run.bodyOf(PHOTO_INIT)!.source_info.photo_images).toEqual([`${MEDIA_BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1080/medias/big.jpg`]);
    expect(run.graph.calls.map(call => call.key)).toEqual([PHOTO_INIT, STATUS]);
  });

  it('resizes only the oversized photos of a carousel and keeps their order', async () => {
    const run = await publish(post({media: [photo('big', {width: 1254, height: 1254}), photo('small')]}), flow('pub_mixed', {}, PHOTO_INIT));
    expect(run.bodyOf(PHOTO_INIT)!.source_info.photo_images).toEqual([`${MEDIA_BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1080/medias/big.jpg`, 'https://media.example.com/medias/small.jpg']);
  });

  it('converts a PNG, which TikTok does not take, even when it is small', async () => {
    const run = await publish(post({media: [photo('shot', {width: 800, height: 800}, {mime_type: 'image/png', path: 'medias/shot.png'})]}), flow('pub_png', {}, PHOTO_INIT));
    expect(run.bodyOf(PHOTO_INIT)!.source_info.photo_images[0]).toContain('/cdn-cgi/image/format=jpeg');
  });

  it('sends the original and records a warning when Cloudflare Images is not configured', async () => {
    const run = await publish(post({media: [photo('big', {width: 1254, height: 1254})]}), flow('pub_warn', {}, PHOTO_INIT), {transforms: {transformBaseUrl: null, storyComposerUrl: null}});
    expect(run.bodyOf(PHOTO_INIT)!.source_info.photo_images).toEqual(['https://media.example.com/medias/big.jpg']);
    expect(run.result![MEDIA_WARNINGS_RESULT]).toEqual(['image_not_resized']);
  });
});

describe('the privacy level', () => {
  const media = [clip()];
  it.each([
    ['is missing', {}],
    ['is not one TikTok has', {privacy_level: 'EVERYONE'}],
    ['is private on a branded post', {privacy_level: 'SELF_ONLY', brand_content_toggle: true}],
  ])('refuses a post whose privacy level %s, before anything is sent', async (_name, meta) => {
    const run = await publish(post({media, meta}));
    expect(run.error).toBeInstanceOf(TikTokPublishError);
    expect(run.error).toMatchObject({category: 'content_policy'});
    expect(run.graph.calls).toHaveLength(0);
  });

  it('says what is wrong in the words of the composer', async () => {
    expect(((await publish(post({media, meta: {}}))).error as Error).message).toBe('TikTok privacy level is required when publishing.');
    expect(((await publish(post({media, meta: {privacy_level: 'SELF_ONLY', brand_content_toggle: true}}))).error as Error).message).toBe('Branded content visibility cannot be set to private.');
  });
});

describe('what is checked before anything is sent', () => {
  it('holds back a channel that lacks the publish grant', async () => {
    const run = await publish(post({media: [clip()], scopes: ['user.info.basic']}));
    expect(run.error).toBeInstanceOf(MissingPermissionError);
    expect(run.graph.calls).toHaveLength(0);
  });

  it('refuses a caption longer than TikTok takes', async () => {
    const run = await publish(post({media: [clip()], content: 'a'.repeat(2201)}));
    expect(run.error).toBeInstanceOf(ContentLimitError);
    expect(run.graph.calls).toHaveLength(0);
  });
});

describe('what TikTok refuses the init with', () => {
  it('throws an error that says what TikTok said', async () => {
    const run = await publish(post({media: [clip()]}), {[VIDEO_INIT]: fail(400, {error: {code: 'invalid_request', message: 'Invalid request'}})});
    expect(run.error).toBeInstanceOf(TikTokPublishError);
    expect(run.error).toMatchObject({userMessage: 'Invalid request', category: 'unknown'});
    expect(run.written).toHaveLength(0);
  });

  it('throws an expired token on an invalid access token, before anything is kept', async () => {
    const run = await publish(post({media: [clip()]}), {[VIDEO_INIT]: fail(401, {error: {code: 'access_token_invalid', message: 'Access token is invalid'}})});
    expect(run.error).toBeInstanceOf(TokenExpiredError);
    expect(run.written).toHaveLength(0);
  });

  it.each([
    ['an app that is not audited', 'unaudited_client_can_only_post_to_private_accounts', 'App not approved for public posting.'],
    ['a domain that is not verified', 'url_ownership_unverified', 'Domain ownership not verified.'],
  ])('says %s in words the user can act on', async (_name, code, message) => {
    const run = await publish(post({media: [clip()]}), {[VIDEO_INIT]: fail(403, {error: {code, message: code}})});
    expect(run.error).toMatchObject({userMessage: message, category: 'permission', platformErrorCode: code});
  });

  it('fails a photo post on a TikTok server error and hosts nothing', async () => {
    const run = await publish(post({media: [photo('big', {width: 1254, height: 1254})]}), {[PHOTO_INIT]: fail(500, {error: {code: 'internal_error', message: 'boom'}})});
    expect(run.error).toMatchObject({category: 'server_error'});
  });

  it('fails an init that answers no publish id', async () => {
    const run = await publish(post({media: [clip()]}), {[VIDEO_INIT]: ok({data: {}})});
    expect(run.error).toMatchObject({userMessage: 'TikTok did not return a publish_id', category: 'server_error'});
  });

  it('does not send the post again after a dropped connection: it may have been accepted, so the user checks the profile', async () => {
    const run = await publish(post({media: [clip()]}), {[VIDEO_INIT]: dropped});
    expect(run.error).toBeInstanceOf(TikTokPublishError);
    expect(run.error).toMatchObject({userMessage: TIKTOK_UNCONFIRMED_MESSAGE, category: 'unknown'});
    expect(run.graph.count(VIDEO_INIT)).toBe(1);
  });
});

describe('the checkpoint after the init', () => {
  it('stores the publish id and the moment TikTok accepted it before the first wait', async () => {
    const run = await publish(post({media: [clip()]}), flow('pub_checked_later'));
    expect(run.written[0]).toMatchObject({[TIKTOK_PUBLISH_ID]: 'pub_checked_later', [TIKTOK_INIT_AT]: iso(T0)});
    expect(run.sleeps).toEqual([5000]);
  });

  it('checkpoints a video publish id when the status fetch reports an expired token, and a photo publish id before polling', async () => {
    const video = await publish(post({media: [clip()]}), {[VIDEO_INIT]: ok({data: {publish_id: 'pub_video_401'}}), [STATUS]: fail(401, {error: {code: 'access_token_invalid', message: 'Access token is invalid'}})});
    expect(video.error).toBeInstanceOf(TokenExpiredError);
    expect(video.written.at(-1)![TIKTOK_PUBLISH_ID]).toBe('pub_video_401');
    expect(video.graph.count(PHOTO_INIT)).toBe(0);
    const photos = await publish(post({media: [photo('p1')]}), {[PHOTO_INIT]: ok({data: {publish_id: 'pub_photo_processing'}}), [STATUS]: ok({data: {status: 'PROCESSING_DOWNLOAD'}})});
    pending(photos.error);
    expect(photos.written.at(-1)![TIKTOK_PUBLISH_ID]).toBe('pub_photo_processing');
    expect(photos.graph.count(VIDEO_INIT)).toBe(0);
  });

  it('after a crash picks up from the stored publish id: no second init, the status only', async () => {
    const subject = post({media: [clip()]});
    const first = await publish(subject, {[VIDEO_INIT]: ok({data: {publish_id: 'pub_crash'}}), [STATUS]: dropped});
    pending(first.error);
    expect(subject.errorContext).toMatchObject({[TIKTOK_PUBLISH_ID]: 'pub_crash'});
    const again = await publish(subject, {[VIDEO_INIT]: ok({data: {publish_id: 'pub_other'}}), [STATUS]: done({publicaly_available_post_id: ['7000000000000000123']})});
    expect(again.result).toEqual({id: '7000000000000000123', url: 'https://www.tiktok.com/@tiktoker/video/7000000000000000123'});
    expect(again.graph.count(VIDEO_INIT)).toBe(0);
    expect(again.sleeps).toEqual([]);
  });

  it('resumes an existing publish without creating a duplicate', async () => {
    const run = await publish(post({errorContext: resumed('pub_existing')}), {[STATUS]: done({publicaly_available_post_id: ['7000000000000000123']})});
    expect(run.result).toEqual({id: '7000000000000000123', url: 'https://www.tiktok.com/@tiktoker/video/7000000000000000123'});
    expect(run.graph.calls.map(call => call.key)).toEqual([STATUS]);
  });

  it('keeps the checkpoint through the steps of the D5 contract it does not use', async () => {
    const run = await publish(post({media: [clip()]}), flow());
    expect(run.written.every(context => !(PUBLISH_STEPS in context))).toBe(true);
  });
});

describe('waiting for TikTok to process the publish', () => {
  it('does not report success before processing completes: the next check is in 25 s, up to 61 times', async () => {
    const run = await publish(post({media: [clip()]}), {[VIDEO_INIT]: ok({data: {publish_id: 'pub_processing'}}), [STATUS]: ok({data: {status: 'PROCESSING_DOWNLOAD'}})});
    const error = pending(run.error);
    expect(error.context).toEqual({[TIKTOK_PUBLISH_ID]: 'pub_processing', [TIKTOK_STATUS]: 'PROCESSING_DOWNLOAD'});
    expect(error.retryDelaySeconds).toBe(25);
    expect(error.maxRetries).toBe(61);
    expect(TIKTOK_STATUS_MAX_RETRIES).toBe(61);
    expect(run.graph.calls).toHaveLength(2);
  });

  it('does not record a status TikTok did not name', async () => {
    const run = await publish(post({errorContext: resumed('pub_x', {[TIKTOK_INIT_AT]: sinceAccepted(10)})}), {[STATUS]: ok({data: {}})});
    expect(pending(run.error).context).toEqual({[TIKTOK_PUBLISH_ID]: 'pub_x'});
  });

  it.each([
    ['just accepted', 0, 5],
    ['at 5 s', 5, 25],
    ['at 30 s', 30, 30],
    ['at 1 min', 60, 60],
    ['past 1 min', 75, 45],
    ['at 2 min', 120, 60],
    ['at 10 min', 600, 60],
  ])('checks the status at 5 s, 30 s, 1 min and then every minute after TikTok accepted the publish (%s)', async (_name, elapsed, next) => {
    const run = await publish(post({errorContext: resumed('pub_existing', {[TIKTOK_INIT_AT]: sinceAccepted(elapsed)})}), {[STATUS]: ok({data: {status: 'PROCESSING_UPLOAD'}})});
    expect(pending(run.error).retryDelaySeconds).toBe(next);
  });

  it('retries a server-error status fetch and a rate-limited one without creating a duplicate', async () => {
    for (const status of [503, 429]) {
      const run = await publish(post({errorContext: resumed('pub_existing')}), {[STATUS]: fail(status, {error: {code: status === 429 ? 'rate_limit' : 'internal_error'}})});
      const error = pending(run.error);
      expect(error.httpStatus).toBe(status);
      expect(error.context[TIKTOK_PUBLISH_ID]).toBe('pub_existing');
      expect(run.graph.count(VIDEO_INIT) + run.graph.count(PHOTO_INIT)).toBe(0);
    }
  });

  it('keeps asking for a status it cannot reach and never sends the publish again', async () => {
    const run = await publish(post({errorContext: resumed('pub_existing', {[TIKTOK_INIT_AT]: sinceAccepted(30)})}), {[STATUS]: dropped});
    const error = pending(run.error);
    expect(error.retryDelaySeconds).toBe(30);
    expect(error.context[TIKTOK_PUBLISH_ID]).toBe('pub_existing');
  });

  it('waits for a publish TikTok refuses to report right after accepting it', async () => {
    const run = await publish(post({media: [clip()]}), {[VIDEO_INIT]: ok({data: {publish_id: 'pub_not_known_yet'}}), [STATUS]: INVALID_PUBLISH_ID});
    const error = pending(run.error);
    expect(error.httpStatus).toBe(400);
    expect(error.context[TIKTOK_PUBLISH_ID]).toBe('pub_not_known_yet');
    expect(error.retryDelaySeconds).toBe(25);
    expect(run.graph.count(VIDEO_INIT)).toBe(1);
  });

  it.each([
    ['at 30 s', 30, 30],
    ['at 1 min', 60, 60],
    ['at 4 min', 240, 60],
    ['just before 5 min', 299, 1],
  ])('keeps checking a refused status until five minutes after TikTok accepted the publish (%s)', async (_name, elapsed, next) => {
    const run = await publish(post({errorContext: resumed('pub_existing', {[TIKTOK_INIT_AT]: sinceAccepted(elapsed)})}), {[STATUS]: INVALID_PUBLISH_ID});
    expect(pending(run.error).retryDelaySeconds).toBe(next);
    expect(run.graph.count(VIDEO_INIT)).toBe(0);
  });

  it('fails a publish TikTok still refuses to report five minutes after accepting it, without sending it again', async () => {
    const run = await publish(post({errorContext: resumed('pub_existing', {[TIKTOK_INIT_AT]: sinceAccepted(300)})}), {[STATUS]: INVALID_PUBLISH_ID});
    expect(run.error).toBeInstanceOf(TikTokPublishError);
    expect(run.error).toMatchObject({userMessage: TIKTOK_UNCONFIRMED_MESSAGE, platformErrorCode: 'invalid_params'});
    expect(run.graph.calls.map(call => call.key)).toEqual([STATUS]);
  });

  it.each([
    ['missing permissions', 'scope_not_authorized', 'Missing required permissions. Please reconnect with all scopes.'],
    ['an account barred from posting', 'spam_risk_user_banned_from_posting', 'Account is banned from posting.'],
  ])('fails at once when TikTok refuses the status for a reason only the user can fix (%s)', async (_name, code, message) => {
    const run = await publish(post({errorContext: resumed('pub_existing', {[TIKTOK_INIT_AT]: sinceAccepted(30)})}), {[STATUS]: refused(code, 403)});
    expect(run.error).toBeInstanceOf(TikTokPublishError);
    expect((run.error as TikTokPublishError).userMessage).toBe(message);
  });

  it.each(['invalid_params', 'invalid_param', 'invalid_publish_id', 'rate_limit_exceeded'])('keeps checking a status refused with %s, a code that only names the request', async code => {
    const run = await publish(post({errorContext: resumed('pub_existing', {[TIKTOK_INIT_AT]: sinceAccepted(30)})}), {[STATUS]: refused(code)});
    pending(run.error);
  });

  it('times a publish checkpointed without its start from the resume, and keeps timing it from there', async () => {
    const subject = post({errorContext: resumed('pub_from_before')});
    const first = await publish(subject, {[STATUS]: INVALID_PUBLISH_ID});
    expect(pending(first.error).retryDelaySeconds).toBe(5);
    expect(first.written.at(-1)![TIKTOK_INIT_AT]).toBe(iso(T0));
    // The next resume, 30 s after the first: the start was kept, so 30 s have passed.
    subject.errorContext = {...subject.errorContext, [TIKTOK_INIT_AT]: sinceAccepted(30)};
    const second = await publish(subject, {[STATUS]: ok({data: {status: 'PROCESSING_UPLOAD'}})});
    expect(pending(second.error).retryDelaySeconds).toBe(30);
  });

  it('treats a start it cannot read as no start', async () => {
    const run = await publish(post({errorContext: resumed('pub_x', {[TIKTOK_INIT_AT]: 'yesterday-ish'})}), {[STATUS]: ok({data: {status: 'PROCESSING_UPLOAD'}})});
    expect(pending(run.error).retryDelaySeconds).toBe(5);
  });

  it('fails with the reason TikTok gave when the publish failed', async () => {
    const run = await publish(post({media: [clip()]}), {[VIDEO_INIT]: ok({data: {publish_id: 'pub_123'}}), [STATUS]: ok({data: {status: 'FAILED', fail_reason: 'video_rejected'}})});
    expect(run.error).toBeInstanceOf(TikTokPublishError);
    expect(run.error).toMatchObject({platformErrorCode: 'video_rejected'});
    expect((run.error as TikTokPublishError).rawResponse).toContain('video_rejected');
    const photo422 = await publish(post({media: [photo('p1')]}), {[PHOTO_INIT]: ok({data: {publish_id: 'pub_p'}}), [STATUS]: ok({data: {status: 'FAILED', fail_reason: 'photo_pull_failed'}})});
    expect(photo422.error).toMatchObject({category: 'server_error'});
    expect(photo422.written.at(-1)![TIKTOK_PUBLISH_ID]).toBe('pub_p');
  });

  it('fails with an unknown reason when TikTok gave none', async () => {
    const run = await publish(post({errorContext: resumed('pub_x')}), {[STATUS]: ok({data: {status: 'FAILED'}})});
    expect(run.error).toMatchObject({userMessage: 'Unknown error'});
  });
});

describe('publish status', () => {
  it('mirrors the status fetch values and accepts only those', () => {
    expect(TIKTOK_PUBLISH_STATUSES).toEqual(['PROCESSING_UPLOAD', 'PROCESSING_DOWNLOAD', 'SEND_TO_USER_INBOX', 'PUBLISH_COMPLETE', 'FAILED']);
    for (const status of TIKTOK_PUBLISH_STATUSES) expect(tiktokPublishStatus(status)).toBe(status);
    expect(tiktokPublishStatus('UNKNOWN')).toBeNull();
    expect(tiktokPublishStatus('')).toBeNull();
    expect(tiktokPublishStatus(undefined)).toBeNull();
  });
});

describe('the public video id of a publish id', () => {
  const asked = async (reply: Reply) => {
    const graph = scriptedGraph({[STATUS]: reply});
    const publisher = new TikTokPublisher({client: new GraphClient('t', {fetch: graph.fetch as unknown as typeof globalThis.fetch, retryDelayMs: 0}), baseUrl: BASE, transforms: new MediaTransforms(TRANSFORMS)});
    return {id: await publisher.publicVideoId('v_pub_url~v2-1.pending'), graph};
  };

  it.each([
    ['reported as a string', ok({data: {status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['7694860629638940686']}}), '7694860629638940686'],
    ['still in moderation', ok({data: {status: 'PUBLISH_COMPLETE', publicaly_available_post_id: []}}), null],
    ['status fetch rejected', fail(401, {error: {code: 'access_token_invalid'}}), null],
    ['status fetch unavailable', fail(503, {error: {code: 'internal_error'}}), null],
    ['not a video id', ok({data: {status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['v_pub_url~v2-1.pending']}}), null],
  ])('reads the video id TikTok reports (%s)', async (_name, reply, expected) => {
    const {id, graph} = await asked(reply);
    expect(id).toBe(expected);
    expect(graph.last(STATUS).body).toEqual({publish_id: 'v_pub_url~v2-1.pending'});
    expect(graph.calls.map(call => call.key)).toEqual([STATUS]);
  });

  it('reads no video id when TikTok cannot be reached', async () => {
    expect((await asked(dropped)).id).toBeNull();
  });
});

describe('the registry row', () => {
  it('publishes for real, resumes from the publish id without checking the media again, and uses the connection token', () => {
    expect(TIKTOK_FACTORY).toMatchObject({network: 'TIKTOK', label: 'TikTok', implemented: true, resumeCheckpoints: [TIKTOK_PUBLISH_ID]});
    const publisher = TIKTOK_FACTORY.createPublisher({accessToken: 't', baseUrl: BASE}, {medias: []} as never, {} as never);
    expect(publisher).toBeInstanceOf(TikTokPublisher);
  });
});
