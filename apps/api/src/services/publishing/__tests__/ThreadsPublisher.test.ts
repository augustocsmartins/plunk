import {describe, expect, it, vi} from 'vitest';

import {GraphClient} from '../GraphClient.js';
import {MediaTransforms} from '../../media/MediaTransforms.js';
import type {PublishablePost} from '../NetworkPublisher.js';
import {createPublishContext} from '../PublishContext.js';
import {hasPublishedRoot, type PostContext, publishedSegments, PUBLISH_STEPS, segmentHash, THREAD_PROGRESS} from '../PublishCheckpoint.js';
import {ContentLimitError, MissingPermissionError, PlatformUnavailableError, TokenExpiredError} from '../PublishErrors.js';
import {THREADS_FACTORY, ThreadsPublisher} from '../ThreadsPublisher.js';
import {ThreadsMediaContainerNotFoundError, ThreadsPublishError} from '../ThreadsErrors.js';
import {dropped, fail, graphError, item, MEDIA_BASE, ok, type Reply, scriptedGraph, TRANSFORMS} from './harness.js';

vi.mock('../../S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`}));

const USER = '123456789';
const BASE = 'https://graph.threads.net/v1.0';
const CREATE = `POST /${USER}/threads`;
const PUBLISH = `POST /${USER}/threads_publish`;
const MISSING = graphError(24, 4279009);

type Script = Record<string, Reply | Reply[]>;

const post = (overrides: Partial<PublishablePost> & {scopes?: unknown} = {}): PublishablePost => {
  const {scopes, ...rest} = overrides;
  return {
    id: 'post-1',
    content: 'Hello from Threads!',
    contentType: 'threads_post',
    meta: {},
    media: [],
    errorContext: null,
    account: {platformUserId: USER, platform: 'THREADS', username: 'testuser', metaLogin: 'INSTAGRAM', scopes: scopes ?? []},
    ...rest,
  };
};

/** A Graph where every container is ready and every publication answers its id, as a straight run needs. */
const flow = (containers: string[] = ['container-1'], posts: string[] = ['post-1'], extra: Script = {}): Script => ({
  [CREATE]: containers.map(id => ok({id})),
  [PUBLISH]: posts.map(id => ok({id})),
  ...Object.fromEntries(containers.map(id => [`GET /${id}`, ok({status: 'FINISHED'})])),
  ...Object.fromEntries(posts.map(id => [`GET /${id}`, ok({permalink: `https://www.threads.net/@testuser/post/${id}`})])),
  ...extra,
});

async function publish(subject: PublishablePost, script: Script = flow(), options: {transforms?: typeof TRANSFORMS} = {}) {
  const graph = scriptedGraph(script);
  const sleeps: number[] = [];
  const written: PostContext[] = [];
  const logs: Array<{level: string; message: string}> = [];
  const ctx = createPublishContext(subject, async (_id, context) => void written.push(JSON.parse(JSON.stringify(context)) as PostContext));
  const publisher = new ThreadsPublisher({
    client: new GraphClient('threads-token', {fetch: graph.fetch as unknown as typeof globalThis.fetch, sleep: async () => undefined, retryDelayMs: 0}),
    baseUrl: BASE,
    transforms: new MediaTransforms(options.transforms ?? TRANSFORMS),
    sleep: async ms => void sleeps.push(ms),
    log: {warn: message => void logs.push({level: 'warn', message}), error: message => void logs.push({level: 'error', message})},
  });
  let result: Awaited<ReturnType<ThreadsPublisher['publish']>> | undefined;
  let error: unknown;
  try {
    result = await publisher.publish(subject, ctx);
  } catch (caught) {
    error = caught;
  }
  const containers = graph.calls.filter(call => call.key === CREATE).map(call => call.body);
  return {graph, result, error, sleeps, written, logs, containers};
}

const photo = (id: string, extra: Record<string, unknown> = {}) => item('image', {id, path: `plunk/w1/${id}.jpg`, ...extra});
const clip = (id: string, extra: Record<string, unknown> = {}) => item('video', {id, path: `plunk/w1/${id}.mp4`, ...extra});

// Ported from TryPost: tests/Feature/Services/Social/ThreadsPublisherTest.php.
describe('a single post', () => {
  it('publishes a text-only post and reads its permalink', async () => {
    const run = await publish(post());
    expect(run.result).toEqual({id: 'post-1', url: 'https://www.threads.net/@testuser/post/post-1'});
    expect(run.containers).toEqual([{media_type: 'TEXT', text: 'Hello from Threads!'}]);
    expect(run.graph.calls[0]!.headers.Authorization).toBe('Bearer threads-token');
    expect(run.graph.calls.map(call => call.key)).toEqual([CREATE, 'GET /container-1', PUBLISH, 'GET /post-1']);
  });

  it.each([
    ['the connection drops', dropped],
    ['the read fails', fail(500, {error: {message: 'Unavailable'}})],
    ['the link is missing', ok({})],
  ])('keeps the published id when the permalink lookup fails (%s)', async (_name, reply) => {
    const run = await publish(post(), flow(['container-1'], ['post-1'], {'GET /post-1': reply}));
    expect(run.result).toEqual({id: 'post-1', url: null});
    expect(run.graph.count(PUBLISH)).toBe(1);
  });

  it('publishes an image, scaled by Cloudflare, and waits for the container', async () => {
    const run = await publish(post({media: [photo('m1')]}), flow(['container-1'], ['post-1'], {'GET /container-1': [ok({status: 'IN_PROGRESS'}), ok({status: 'IN_PROGRESS'}), ok({status: 'FINISHED'})]}));
    expect(run.result?.id).toBe('post-1');
    expect(run.containers[0]).toMatchObject({media_type: 'IMAGE', text: 'Hello from Threads!'});
    expect(run.containers[0]!.image_url).toBe(`${MEDIA_BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1440/plunk/w1/m1.jpg`);
    expect(run.sleeps).toEqual([3000, 3000, 2000]);
  });

  it('publishes a video by its own URL', async () => {
    const run = await publish(post({media: [clip('v1')]}));
    expect(run.containers[0]).toMatchObject({media_type: 'VIDEO', video_url: 'https://media.example.com/plunk/w1/v1.mp4'});
  });

  it.each([['image', photo('m1')], ['video', clip('v1')]])('publishes a %s with no text', async (_kind, media) => {
    const run = await publish(post({content: null, media: [media]}));
    expect(run.result?.id).toBe('post-1');
    expect(run.containers[0]).not.toHaveProperty('text');
  });

  it('refuses a text post with no content before calling Threads', async () => {
    const run = await publish(post({content: null}));
    expect(run.error).toBeInstanceOf(ThreadsPublishError);
    expect((run.error as ThreadsPublishError).userMessage).toBe('Threads text posts require content. Please add text to your post.');
    expect(run.graph.calls).toHaveLength(0);
  });

  it('keeps links intact', async () => {
    const run = await publish(post({content: 'New post: https://acme.com/blog'}));
    expect(run.containers[0]!.text).toBe('New post: https://acme.com/blog');
  });

  it('refuses a text longer than the Threads limit before calling it', async () => {
    const run = await publish(post({content: 'x'.repeat(501)}));
    expect(run.error).toBeInstanceOf(ContentLimitError);
    expect(run.graph.calls).toHaveLength(0);
  });
});

describe('alt text', () => {
  it('sends the alt text capped to the network limit on a single image', async () => {
    const run = await publish(post({media: [photo('m1', {meta: {alt_text: 'a'.repeat(1500)}})]}));
    expect(String(run.containers[0]!.alt_text)).toHaveLength(1000);
  });

  it('omits alt_text when none is set', async () => {
    const run = await publish(post({media: [photo('m1')]}));
    expect(run.containers[0]).not.toHaveProperty('alt_text');
  });

  it('sends alt text on image and video carousel children and on a single video', async () => {
    const carousel = await publish(post({media: [photo('a', {meta: {alt_text: 'First'}}), clip('b', {meta: {alt_text: 'Second'}})]}), flow(['child-a', 'child-b', 'carousel']));
    expect(carousel.containers.map(body => body.alt_text)).toEqual(['First', 'Second', undefined]);
    const single = await publish(post({media: [clip('v', {meta: {alt_text: 'A clip'}})]}));
    expect(single.containers[0]).toMatchObject({media_type: 'VIDEO', alt_text: 'A clip'});
  });
});

describe('carousels', () => {
  const three = [photo('a'), photo('b'), photo('c')];

  it('creates one container per item and waits for each before the carousel', async () => {
    const run = await publish(post({media: three}), flow(['child-1', 'child-2', 'child-3', 'carousel']));
    expect(run.containers.map(body => body.media_type)).toEqual(['IMAGE', 'IMAGE', 'IMAGE', 'CAROUSEL']);
    expect(run.containers.slice(0, 3).map(body => body.is_carousel_item)).toEqual(['true', 'true', 'true']);
    expect(run.containers[3]).toMatchObject({children: 'child-1,child-2,child-3', text: 'Hello from Threads!'});
    const order = run.graph.calls.map(call => call.key);
    expect(order.indexOf('GET /carousel')).toBeLessThan(order.indexOf(PUBLISH));
    expect(run.result?.id).toBe('post-1');
  });

  it('stops creating items when Threads rejects the first one', async () => {
    const run = await publish(post({media: three}), {[CREATE]: graphError(100, undefined, {message: 'Upload failed'})});
    expect(run.error).toBeInstanceOf(ThreadsPublishError);
    expect(run.graph.calls).toHaveLength(1);
  });

  it('recreates the complete carousel after a missing final container', async () => {
    const run = await publish(post({media: [photo('a'), photo('b')]}), flow(['c1', 'c2', 'k1', 'c3', 'c4', 'k2'], ['post-1'], {[PUBLISH]: [MISSING, ok({id: 'post-1'})]}));
    expect(run.result?.id).toBe('post-1');
    expect(run.containers.map(body => body.media_type)).toEqual(['IMAGE', 'IMAGE', 'CAROUSEL', 'IMAGE', 'IMAGE', 'CAROUSEL']);
    expect(run.graph.count(PUBLISH)).toBe(2);
  });
});

describe('a container Threads lost', () => {
  it('recreates a missing image container before publishing again', async () => {
    const run = await publish(post({media: [photo('m1')]}), flow(['container-1', 'container-2'], ['post-after-retry'], {[PUBLISH]: [MISSING, ok({id: 'post-after-retry'})]}));
    expect(run.result?.id).toBe('post-after-retry');
    expect(run.graph.count(CREATE)).toBe(2);
    expect(run.graph.count(PUBLISH)).toBe(2);
    expect(run.sleeps).toEqual([2000, 2000]);
    expect(run.logs.filter(entry => entry.level === 'warn')).toHaveLength(1);
    expect(run.logs.filter(entry => entry.level === 'error')).toHaveLength(0);
  });

  it('waits for a text container before publishing and recreates it when Threads cannot find it', async () => {
    const run = await publish(post({contentType: 'threads_ghost_post'}), flow(['container-1', 'container-2'], ['post-1'], {[PUBLISH]: [MISSING, ok({id: 'post-1'})]}));
    expect(run.result?.id).toBe('post-1');
    expect(run.graph.calls.slice(0, 3).map(call => call.key)).toEqual([CREATE, 'GET /container-1', PUBLISH]);
    expect(run.graph.count(CREATE)).toBe(2);
  });

  it('does not retry a missing media answer from container creation', async () => {
    const run = await publish(post({media: [photo('m1')]}), {[CREATE]: MISSING});
    expect(run.error).toBeInstanceOf(ThreadsPublishError);
    expect(run.graph.count(CREATE)).toBe(1);
  });

  it('stops after three missing media containers', async () => {
    const run = await publish(post({media: [photo('m1')]}), flow(['container-1', 'container-2', 'container-3'], ['post-1'], {[PUBLISH]: MISSING}));
    expect(run.error).toBeInstanceOf(ThreadsMediaContainerNotFoundError);
    expect(run.graph.count(CREATE)).toBe(3);
    expect(run.graph.count(PUBLISH)).toBe(3);
  });

  it('does not retry unrelated client errors', async () => {
    const run = await publish(post({media: [photo('m1')]}), flow(['container-1'], ['post-1'], {[PUBLISH]: graphError(100, undefined, {message: 'Invalid parameter'})}));
    expect((run.error as ThreadsPublishError).userMessage).toBe('Invalid parameter');
    expect(run.graph.count(CREATE)).toBe(1);
    expect(run.graph.count(PUBLISH)).toBe(1);
  });
});

describe('refusals and the wait for a container', () => {
  it('throws the refusal of the API', async () => {
    const run = await publish(post(), {[CREATE]: graphError(100, undefined, {message: 'Invalid parameter'})});
    expect(run.error).toBeInstanceOf(ThreadsPublishError);
  });

  it('throws an expired token on code 190', async () => {
    const run = await publish(post(), {[CREATE]: graphError(190, undefined, {message: 'Error validating access token'}, 401)});
    expect(run.error).toBeInstanceOf(TokenExpiredError);
  });

  it('fails when the container ends in ERROR', async () => {
    const run = await publish(post({media: [photo('m1')]}), flow(['container-1'], ['post-1'], {'GET /container-1': ok({status: 'ERROR', error_message: 'Media upload failed'})}));
    expect((run.error as ThreadsPublishError).userMessage).toBe('Threads media processing failed. Please try a different file.');
    expect(run.graph.count(PUBLISH)).toBe(0);
  });

  it('gives up after 30 status checks, 3 s apart', async () => {
    const run = await publish(post(), flow(['container-1'], ['post-1'], {'GET /container-1': ok({status: 'IN_PROGRESS'})}));
    expect((run.error as ThreadsPublishError).userMessage).toBe('Threads took too long to process the media. Please try again.');
    expect(run.graph.count('GET /container-1')).toBe(30);
    expect(run.sleeps).toEqual(Array(30).fill(3000));
  });

  it('keeps asking when a status check fails', async () => {
    const run = await publish(post(), flow(['container-1'], ['post-1'], {'GET /container-1': [fail(500, {}), dropped, ok({status: 'FINISHED'})]}));
    expect(run.result?.id).toBe('post-1');
    expect(run.sleeps).toEqual([3000, 3000, 2000]);
  });

  it('waits for a rate limit instead of failing at once, and reads Threads reset', async () => {
    const run = await publish(post(), {[CREATE]: fail(429, {error: {message: 'slow down', code: 4}}, {'retry-after': '120'})});
    expect(run.error).toMatchObject({category: 'rate_limit'});
    expect((run.error as ThreadsPublishError).retryAt).toBeInstanceOf(Date);
  });

  it('retries later when the container request never gets an answer', async () => {
    const run = await publish(post(), {[CREATE]: dropped});
    expect(run.error).toBeInstanceOf(PlatformUnavailableError);
    expect(run.graph.count(PUBLISH)).toBe(0);
  });

  it('does not publish again when the publish call drops: the user checks first', async () => {
    const run = await publish(post(), flow(['container-1'], ['post-1'], {[PUBLISH]: dropped}));
    expect(run.error).toBeInstanceOf(ThreadsPublishError);
    expect(run.graph.count(PUBLISH)).toBe(1);
  });
});

describe('ghost posts, topic and polls', () => {
  const FLOW = flow();

  it('sends a ghost post as a text container flagged as ghost, without the topic', async () => {
    const run = await publish(post({contentType: 'threads_ghost_post', meta: {topic_tag: 'laravel'}}), FLOW);
    expect(run.containers[0]).toEqual({media_type: 'TEXT', text: 'Hello from Threads!', is_ghost_post: 'true'});
  });

  it('sends a ghost post with a link as is', async () => {
    const run = await publish(post({contentType: 'threads_ghost_post', content: 'Read https://example.com/article'}), FLOW);
    expect(run.containers[0]).toMatchObject({is_ghost_post: 'true', media_type: 'TEXT'});
    expect(String(run.containers[0]!.text)).toContain('https://example.com/article');
  });

  it('refuses a ghost post with media, with replies or with no text before calling Threads', async () => {
    const withMedia = await publish(post({contentType: 'threads_ghost_post', media: [photo('m')]}));
    expect(withMedia.error).toBeInstanceOf(ThreadsPublishError);
    const withReplies = await publish(post({contentType: 'threads_ghost_post', meta: {thread_replies: ['Second']}}));
    expect(withReplies.error).toBeInstanceOf(ContentLimitError);
    expect((withReplies.error as ContentLimitError).userMessage).toMatch(/ghost post can't have replies/);
    const empty = await publish(post({contentType: 'threads_ghost_post', content: null}));
    expect(empty.error).toBeInstanceOf(ThreadsPublishError);
    for (const run of [withMedia, withReplies, empty]) expect(run.graph.calls).toHaveLength(0);
  });

  it('sends the topic without its hash on text, image and carousel containers, never on the children', async () => {
    const text = await publish(post({meta: {topic_tag: '#laravel'}}));
    expect(text.containers[0]).toEqual({media_type: 'TEXT', text: 'Hello from Threads!', topic_tag: 'laravel'});
    const image = await publish(post({media: [photo('m')], meta: {topic_tag: 'laravel'}}));
    expect(image.containers[0]).toMatchObject({media_type: 'IMAGE', topic_tag: 'laravel'});
    const carousel = await publish(post({media: [photo('a'), photo('b')], meta: {topic_tag: 'laravel'}}), flow(['c1', 'c2', 'k']));
    expect(carousel.containers.map(body => body.topic_tag)).toEqual([undefined, undefined, 'laravel']);
  });

  it('sends only the type and the text when the post has no topic', async () => {
    const run = await publish(post());
    expect(Object.keys(run.containers[0]!)).toEqual(['media_type', 'text']);
  });

  it('sends a poll as a text container with its choices as option_a to option_d', async () => {
    const three = await publish(post({content: 'Tabs or spaces?', contentType: 'threads_poll', meta: {poll: {options: ['Tabs', 'Spaces', 'Both']}, topic_tag: 'laravel'}}));
    expect(three.containers[0]).toMatchObject({media_type: 'TEXT', text: 'Tabs or spaces?', topic_tag: 'laravel'});
    expect(JSON.parse(String(three.containers[0]!.poll_attachment))).toEqual({option_a: 'Tabs', option_b: 'Spaces', option_c: 'Both'});
    const four = await publish(post({content: 'Pick a color', contentType: 'threads_poll', meta: {poll: {options: ['Red', 'Green', 'Blue', 'Gold']}}}));
    expect(JSON.parse(String(four.containers[0]!.poll_attachment))).toEqual({option_a: 'Red', option_b: 'Green', option_c: 'Blue', option_d: 'Gold'});
  });

  it.each([
    ['media', {media: [photo('m')]}, "This post type can't include media"],
    ['one choice', {meta: {poll: {options: ['Tabs']}}}, 'Add at least 2 choices to your poll.'],
    ['repeated choices', {meta: {poll: {options: ['Tabs', ' tabs']}}}, 'Each poll choice must be different'],
    ['no question', {content: ''}, 'Write your poll question in the post text.'],
  ])('refuses a poll that cannot go (%s) before calling Threads', async (_name, changes, message) => {
    const run = await publish(post({content: 'Tabs or spaces?', contentType: 'threads_poll', meta: {poll: {options: ['Tabs', 'Spaces']}}, ...changes}));
    expect(run.error).toBeInstanceOf(ThreadsPublishError);
    expect((run.error as ThreadsPublishError).userMessage).toContain(message);
    expect(run.graph.calls).toHaveLength(0);
  });
});

describe('threads of replies', () => {
  const REPLIES = {thread_replies: ['Second', {text: 'Third', media: []}]};

  it('publishes each reply under the post before it, with the topic on the first post only', async () => {
    const run = await publish(post({content: 'First', meta: {topic_tag: 'laravel', ...REPLIES}}), flow(['c1', 'c2', 'c3'], ['post-1', 'post-2', 'post-3']));
    expect(run.result).toEqual({id: 'post-1', url: 'https://www.threads.net/@testuser/post/post-1', thread_reply_ids: ['post-2', 'post-3']});
    expect(run.containers.map(body => body.text)).toEqual(['First', 'Second', 'Third']);
    expect(run.containers.map(body => body.reply_to_id)).toEqual([undefined, 'post-1', 'post-2']);
    expect(run.containers.map(body => body.topic_tag)).toEqual(['laravel', undefined, undefined]);
  });

  it.each([
    ['image', photo('m'), {media_type: 'IMAGE'}],
    ['video', clip('m'), {media_type: 'VIDEO', video_url: 'https://media.example.com/plunk/w1/m.mp4'}],
  ])('gives a reply its own single %s', async (_kind, media, expected) => {
    const run = await publish(post({content: 'First', meta: {thread_replies: [{text: 'Look', media: [media]}]}}), flow(['c1', 'c2'], ['post-1', 'post-2']));
    expect(run.containers.at(-1)).toMatchObject({...expected, reply_to_id: 'post-1'});
  });

  it('makes a reply with several images a carousel under the post before it', async () => {
    const run = await publish(post({content: 'First', meta: {thread_replies: [{text: 'Look', media: [photo('a'), photo('b')]}]}}), flow(['container-1', 'child-a', 'child-b', 'carousel'], ['post-1', 'post-2']));
    expect(run.result?.thread_reply_ids).toEqual(['post-2']);
    expect(run.containers.map(body => body.is_carousel_item)).toEqual([undefined, 'true', 'true', undefined]);
    expect(run.containers.at(-1)).toMatchObject({media_type: 'CAROUSEL', children: 'child-a,child-b', reply_to_id: 'post-1'});
  });

  it.each([
    ['a rejected item', graphError(100, undefined, {message: 'Invalid parameter'})],
    ['a missing container id', ok({})],
  ])('does not publish a carousel reply with missing media (%s)', async (_name, broken) => {
    const run = await publish(
      post({content: 'First', meta: {thread_replies: [{text: 'Look', media: [photo('a'), photo('b'), photo('c')]}]}}),
      {...flow(['container-1', 'child-a', 'child-c', 'carousel'], ['post-1']), [CREATE]: [ok({id: 'container-1'}), ok({id: 'child-a'}), broken, ok({id: 'child-c'})]},
    );
    expect(run.error).toBeInstanceOf(ThreadsPublishError);
    expect(run.graph.count(PUBLISH)).toBe(1);
    expect(publishedSegments(run.written.at(-1)).map(segment => segment.id)).toEqual(['post-1']);
    expect(run.containers).toHaveLength(3);
  });

  it('sends a reply poll as a text reply with its choices', async () => {
    const run = await publish(post({content: 'First', meta: {thread_replies: [{text: 'Tabs or spaces?', media: [], poll: {options: ['Tabs', 'Spaces']}}]}}), flow(['c1', 'c2'], ['post-1', 'post-2']));
    const last = run.containers.at(-1)!;
    expect(last).toMatchObject({media_type: 'TEXT', reply_to_id: 'post-1'});
    expect(JSON.parse(String(last.poll_attachment))).toEqual({option_a: 'Tabs', option_b: 'Spaces'});
  });

  it('resumes after the posts already live', async () => {
    const errorContext = {
      [THREAD_PROGRESS]: [
        {hash: segmentHash('First'), id: 'previous-root', url: 'https://www.threads.net/@testuser/post/A'},
        {hash: segmentHash('Second'), id: 'previous-reply'},
      ],
    };
    const run = await publish(post({content: 'First', meta: {thread_replies: ['Second', 'Third']}, errorContext}), flow(['c1'], ['post-1']));
    expect(run.containers).toEqual([{media_type: 'TEXT', text: 'Third', reply_to_id: 'previous-reply'}]);
    expect(run.result).toMatchObject({id: 'previous-root', thread_reply_ids: ['previous-reply', 'post-1']});
  });

  it('keeps the live post checkpointed when Threads refuses a reply', async () => {
    const run = await publish(post({content: 'First', meta: {thread_replies: ['Second']}}), {...flow(['c1'], ['post-1']), [CREATE]: [ok({id: 'c1'}), graphError(100, undefined, {message: 'Invalid parameter'})]});
    expect(run.error).toBeInstanceOf(ThreadsPublishError);
    const progress = publishedSegments(run.written.at(-1));
    expect(progress.map(segment => segment.id)).toEqual(['post-1']);
    expect(hasPublishedRoot(run.written.at(-1))).toBe(true);
  });

  it('fails before calling Threads when the account lacks the replies permission, and still publishes a single post', async () => {
    const scopes = ['threads_basic', 'threads_content_publish', 'threads_manage_insights'];
    const blocked = await publish(post({scopes, meta: {thread_replies: ['Second']}}));
    expect(blocked.error).toBeInstanceOf(MissingPermissionError);
    expect((blocked.error as MissingPermissionError).message).toContain('Threads');
    expect(blocked.graph.calls).toHaveLength(0);
    const single = await publish(post({scopes}));
    expect(single.result?.id).toBe('post-1');
  });

  it('blocks replies but allows single posts when the install leaves the replies scope out', async () => {
    vi.stubEnv('THREADS_SCOPES', 'threads_basic,threads_content_publish,threads_manage_insights');
    try {
      const blocked = await publish(post({meta: {thread_replies: ['Second']}}));
      expect(blocked.error).toBeInstanceOf(ContentLimitError);
      expect((blocked.error as ContentLimitError).userMessage).toBe('This network does not take replies.');
      expect(blocked.graph.calls).toHaveLength(0);
      expect((await publish(post())).result?.id).toBe('post-1');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses 25 replies and a reply poll that carries media', async () => {
    const tooMany = await publish(post({meta: {thread_replies: Array.from({length: 25}, () => 'x')}}));
    expect((tooMany.error as ContentLimitError).userMessage).toBe('Up to 24 replies can follow this post.');
    const pollWithMedia = await publish(post({meta: {thread_replies: [{text: 'Q?', media: [photo('m')], poll: {options: ['a', 'b']}}]}}));
    expect(pollWithMedia.error).toBeInstanceOf(ContentLimitError);
    expect(tooMany.graph.calls.length + pollWithMedia.graph.calls.length).toBe(0);
  });
});

describe('never publishing twice (D5)', () => {
  it('stores the id threads_publish returned before the permalink is read', async () => {
    const run = await publish(post(), flow(['container-1'], ['post-1'], {'GET /post-1': dropped}));
    const steps = (run.written[0]![PUBLISH_STEPS] ?? {}) as Record<string, unknown>;
    expect(Object.values(steps)).toEqual([{id: 'post-1'}]);
  });

  it('resumes a stored publication without creating or publishing anything again', async () => {
    const first = await publish(post(), flow());
    const errorContext = first.written.at(-1)!;
    const second = await publish(post({errorContext}), flow());
    expect(second.result).toEqual({id: 'post-1', url: 'https://www.threads.net/@testuser/post/post-1'});
    expect(second.graph.calls.map(call => call.key)).toEqual(['GET /post-1']);
  });

  it('resumes a reply whose publication was stored but not checkpointed as a segment', async () => {
    const reply = {text: 'Second', media: []};
    const first = await publish(post({content: 'First', meta: {thread_replies: [reply]}}), {...flow(['c1', 'c2'], ['post-1', 'post-2']), 'GET /post-2': dropped});
    // The run ended after the reply's id was stored: the next one finds it and posts nothing.
    const context = {...first.written.at(-1)!};
    delete context[THREAD_PROGRESS];
    const second = await publish(post({content: 'First', meta: {thread_replies: [reply]}, errorContext: context}), flow(['c9'], ['post-9']));
    expect(second.graph.count(PUBLISH)).toBe(0);
    expect(second.result).toMatchObject({id: 'post-1', thread_reply_ids: ['post-2']});
  });
});

describe('the registry row', () => {
  it('turns Threads on with a publisher built from the credentials', () => {
    expect(THREADS_FACTORY.implemented).toBe(true);
    const publisher = THREADS_FACTORY.createPublisher({accessToken: 't', baseUrl: BASE}, {} as never, {} as never);
    expect(publisher).toBeInstanceOf(ThreadsPublisher);
  });
});
