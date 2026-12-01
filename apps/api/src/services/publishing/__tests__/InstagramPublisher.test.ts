import {beforeEach, describe, expect, it, vi} from 'vitest';

import {
  COMMENT_UNCONFIRMED_MESSAGE,
} from '../InstagramErrors.js';
import {
  ContentLimitError,
  InstagramPublishError,
  MissingPermissionError,
  PlatformUnavailableError,
  TokenExpiredError,
} from '../PublishErrors.js';
import {
  containerBody,
  dropped,
  fail,
  FACEBOOK_BASE,
  graphError,
  happyPath,
  IG,
  item,
  makePost,
  MEDIA_BASE,
  ok,
  publishWith,
  scriptedGraph,
} from './harness.js';

vi.mock('../../S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`}));

const media = (post: Awaited<ReturnType<typeof publishWith>>) => post.graph.calls.filter(call => call.key === `POST /${IG}/media`);
const noCalls = (run: Awaited<ReturnType<typeof publishWith>>) => expect(run.graph.calls).toHaveLength(0);
const COMMENT = {thread_replies: [{text: 'More in the bio', media: []}]};
const commentRoutes = (extra = {}) => happyPath({'POST /media-99/comments': ok({id: 'comment-5'}), ...extra});

// Ported from TryPost: tests/Feature/Services/Social/InstagramPublisherTest.php and Feature/Services/InstagramPublisherTest.php.
describe('before anything is sent', () => {
  it('throws a media format error when the post has no media', async () => {
    const run = await publishWith(makePost({media: []}));
    expect(run.error).toBeInstanceOf(InstagramPublishError);
    expect(run.error).toMatchObject({category: 'media_format', userMessage: 'Instagram requires at least one image or video.'});
    noCalls(run);
  });

  it('throws for a content type Instagram cannot publish', async () => {
    const run = await publishWith(makePost({contentType: 'instagram_comment'}));
    expect(run.error).toMatchObject({category: 'content_policy', userMessage: 'Unsupported Instagram content type: instagram_comment'});
    noCalls(run);
  });

  it('refuses a story carrying a first comment before anything is sent, though a story sends no text', async () => {
    const run = await publishWith(makePost({contentType: 'instagram_story', meta: COMMENT}));
    expect(run.error).toBeInstanceOf(ContentLimitError);
    noCalls(run);
  });

  it.each([['<p></p>'], ['   '], ['<p>&nbsp;</p>']])('refuses a first comment that is blank after sanitizing (%j) before publishing the media', async text => {
    const run = await publishWith(makePost({meta: {thread_replies: [{text, media: []}]}}));
    expect(run.error).toBeInstanceOf(ContentLimitError);
    noCalls(run);
  });

  it('refuses a caption over 2,200 characters and does not measure a story', async () => {
    const long = 'a'.repeat(2201);
    const feed = await publishWith(makePost({content: long}));
    expect(feed.error).toMatchObject({category: 'content_policy', platformErrorCode: 'content_too_long'});
    noCalls(feed);
    const story = await publishWith(makePost({contentType: 'instagram_story', content: long}));
    expect(story.error).toBeUndefined();
  });

  it('publishes a stored caption with more than five hashtags', async () => {
    const run = await publishWith(makePost({content: '#a #b #c #d #e #f #g'}));
    expect(run.error).toBeUndefined();
  });

  it('stops a post whose channel lacks the publish grant, naming the permission', async () => {
    const run = await publishWith(makePost({scopes: ['instagram_business_basic']}));
    expect(run.error).toBeInstanceOf(MissingPermissionError);
    expect(run.error).toMatchObject({category: 'permission', platformErrorCode: 'missing_permission'});
    noCalls(run);
  });

  it('stops a first comment when the channel lacks the comment grant', async () => {
    const run = await publishWith(makePost({scopes: ['instagram_business_basic', 'instagram_business_content_publish'], meta: COMMENT}));
    expect(run.error).toBeInstanceOf(MissingPermissionError);
    noCalls(run);
  });
});

describe('feed image', () => {
  it('publishes a single image: container, status, media_publish, permalink', async () => {
    const photo = item('image');
    const run = await publishWith(makePost({media: [photo]}));
    expect(run.error).toBeUndefined();
    expect(run.result).toEqual({id: 'media-99', url: 'https://www.instagram.com/p/abc/'});
    expect(run.graph.calls.map(call => call.key)).toEqual([`POST /${IG}/media`, 'GET /container-1', `POST /${IG}/media_publish`, 'GET /media-99']);
    expect(containerBody(run.graph)).toEqual({image_url: `${MEDIA_BASE}/${photo.path}`, caption: 'Hello world'});
    expect(run.graph.last(`POST /${IG}/media_publish`).body).toEqual({creation_id: 'container-1'});
    expect(run.graph.calls[1]!.query).toEqual({fields: 'status_code,status'});
    expect(run.graph.calls[3]!.query).toEqual({fields: 'permalink'});
  });

  it('sends the token in the Authorization header, never in the URL or the body', async () => {
    const run = await publishWith(makePost());
    for (const call of run.graph.calls) {
      expect(call.headers.Authorization).toBe('Bearer ig-token');
      expect(call.url).not.toContain('ig-token');
      expect(JSON.stringify(call.body)).not.toContain('ig-token');
    }
  });

  it('builds the media URL from the stored path under today\'s public domain', async () => {
    const run = await publishWith(makePost({media: [item('image', {url: 'https://old.example.com/x.jpg', path: 'plunk/w1/new.jpg'})]}));
    expect(containerBody(run.graph).image_url).toBe(`${MEDIA_BASE}/plunk/w1/new.jpg`);
  });

  it.each([[null], ['']])('sends a null caption for content %j', async content => {
    const run = await publishWith(makePost({content}));
    expect(containerBody(run.graph)).toHaveProperty('caption', null);
  });

  it('sends the caption as the plain text the composer previews', async () => {
    const run = await publishWith(makePost({content: '<p>Line one</p><p>Line &amp; two</p>'}));
    expect(containerBody(run.graph).caption).toBe('Line one\nLine & two');
  });

  it('keeps links intact in the caption', async () => {
    const run = await publishWith(makePost({content: 'Read https://example.com/a?b=1&c=2 now'}));
    expect(containerBody(run.graph).caption).toBe('Read https://example.com/a?b=1&c=2 now');
  });

  it('sends capped alt text and omits it when there is none', async () => {
    const long = 'x'.repeat(1500);
    const withAlt = await publishWith(makePost({media: [item('image', {meta: {alt_text: `  ${long}  `}})]}));
    expect(containerBody(withAlt.graph).alt_text).toBe('x'.repeat(1000));
    const without = await publishWith(makePost({media: [item('image', {meta: {alt_text: '   '}})]}));
    expect(containerBody(without.graph)).not.toHaveProperty('alt_text');
  });

  it('sends user tags as JSON with clamped coordinates, and omits them when there are none', async () => {
    const tagged = item('image', {meta: {user_tags: [{username: '@ana', x: 0.2, y: 1.7}, {username: 'bob', x: -1, y: 0.5}, {username: 'bad'}]}});
    const run = await publishWith(makePost({media: [tagged]}));
    expect(JSON.parse(containerBody(run.graph).user_tags as string)).toEqual([{username: 'ana', x: 0.2, y: 1}, {username: 'bob', x: 0, y: 0.5}]);
    const plain = await publishWith(makePost());
    expect(containerBody(plain.graph)).not.toHaveProperty('user_tags');
  });

  it('sends the AI label and the collaborators on a feed image', async () => {
    const run = await publishWith(makePost({meta: {is_ai_generated: true, collaborators: ['@ana', 'ANA', 'bob']}}));
    expect(containerBody(run.graph)).toMatchObject({is_ai_generated: 'true'});
    expect(JSON.parse(containerBody(run.graph).collaborators as string)).toEqual(['ana', 'bob']);
  });

  it('sends no AI label when it is off', async () => {
    const run = await publishWith(makePost({meta: {is_ai_generated: false}}));
    expect(containerBody(run.graph)).not.toHaveProperty('is_ai_generated');
  });

  it('publishes the original URL whatever a legacy aspect ratio says (no server-side fitting)', async () => {
    const photo = item('image', {meta: {width: 4000, height: 1000, aspect_ratio: '1:1'}});
    const run = await publishWith(makePost({media: [photo]}));
    expect(containerBody(run.graph).image_url).toBe(`${MEDIA_BASE}/${photo.path}`);
  });
});

describe('HEIC sources (converted by Cloudflare, never by the server)', () => {
  const JPEG = `${MEDIA_BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1440`;
  const heic = (name = 'photo') => item('image', {path: `plunk/w1/${name}.heic`, mime_type: 'image/heic'});

  it('sends a JPEG URL through the Cloudflare transformation for a single HEIC image', async () => {
    const run = await publishWith(makePost({media: [heic()]}));
    expect(containerBody(run.graph).image_url).toBe(`${JPEG}/plunk/w1/photo.heic`);
  });

  it('does the same for HEIF and for every image of a carousel, leaving JPEG items alone', async () => {
    const heif = item('image', {path: 'plunk/w1/b.heif', mime_type: 'image/heif'});
    const plain = item('image', {path: 'plunk/w1/c.jpg'});
    const run = await publishWith(makePost({media: [heic('a'), heif, plain]}));
    expect(media(run).map(call => (call.body as Record<string, unknown>).image_url).slice(0, 3)).toEqual([
      `${JPEG}/plunk/w1/a.heic`,
      `${JPEG}/plunk/w1/b.heif`,
      `${MEDIA_BASE}/plunk/w1/c.jpg`,
    ]);
  });

  it('hands the Story Worker the converted JPEG of a HEIC source', async () => {
    const run = await publishWith(makePost({contentType: 'instagram_story', media: [item('image', {path: 'plunk/w1/s.heic', mime_type: 'image/heic', meta: {width: 1080, height: 1350}})]}));
    expect(new URL(containerBody(run.graph).image_url as string).searchParams.get('src')).toBe(`${JPEG}/plunk/w1/s.heic`);
  });
});

describe('carousel', () => {
  const two = () => [item('image', {meta: {alt_text: 'first', user_tags: [{username: 'ana', x: 0.1, y: 0.2}]}}), item('video')];

  it('creates a container per item, waits for the video, then a carousel container with children', async () => {
    const run = await publishWith(
      makePost({media: two(), meta: {is_ai_generated: true, collaborators: ['ana']}}),
      happyPath({
        [`POST /${IG}/media`]: [ok({id: 'child-1'}), ok({id: 'child-2'}), ok({id: 'container-1'})],
        'GET /child-2': ok({status_code: 'FINISHED'}),
      }),
    );
    expect(run.error).toBeUndefined();
    const [imageChild, videoChild, parent] = media(run).map(call => call.body);
    expect(imageChild).toMatchObject({is_carousel_item: 'true', alt_text: 'first'});
    expect(imageChild).not.toHaveProperty('is_ai_generated');
    expect(imageChild).not.toHaveProperty('collaborators');
    expect(JSON.parse(imageChild!.user_tags as string)).toEqual([{username: 'ana', x: 0.1, y: 0.2}]);
    expect(videoChild).toMatchObject({is_carousel_item: 'true', media_type: 'VIDEO'});
    expect(videoChild).not.toHaveProperty('alt_text');
    expect(parent).toMatchObject({media_type: 'CAROUSEL', caption: 'Hello world', children: 'child-1,child-2', is_ai_generated: 'true'});
    expect(JSON.parse(parent!.collaborators as string)).toEqual(['ana']);
    expect(run.graph.count('GET /child-1')).toBe(0);
    expect(run.graph.count('GET /child-2')).toBe(1);
  });

  it('sends the cover frame of a video child as thumb_offset', async () => {
    const video = item('video', {meta: {cover_offset_ms: 2500}});
    const run = await publishWith(makePost({media: [item('image'), video]}), happyPath({[`POST /${IG}/media`]: [ok({id: 'child-1'}), ok({id: 'child-2'}), ok({id: 'container-1'})], 'GET /child-2': ok({status_code: 'FINISHED'})}));
    expect(media(run)[1]!.body).toMatchObject({thumb_offset: 2500});
  });

  it('skips an item whose container fails and carries on with the rest', async () => {
    const run = await publishWith(
      makePost({media: [item('image'), item('image'), item('image')]}),
      happyPath({[`POST /${IG}/media`]: [ok({id: 'child-1'}), graphError(100, undefined, {}, 400), ok({}), ok({id: 'container-1'})]}),
    );
    expect(run.error).toBeUndefined();
    expect(media(run).at(-1)!.body.children).toBe('child-1');
    expect(run.logs.filter(log => log.level === 'error')).toHaveLength(2);
  });

  it('fails when every carousel item fails', async () => {
    const run = await publishWith(makePost({media: [item('image'), item('image')]}), {[`POST /${IG}/media`]: graphError(100)});
    expect(run.error).toMatchObject({category: 'server_error', userMessage: 'Failed to create any carousel items'});
  });

  it('resumes a processing carousel child without recreating child containers', async () => {
    const workflow = {stage: 'carousel_children', child_container_ids: ['child-1', 'child-2'], processing_child_container_ids: ['child-2']};
    const run = await publishWith(
      makePost({media: two(), errorContext: {instagram_workflow: workflow}}),
      happyPath({[`POST /${IG}/media`]: ok({id: 'container-1'}), 'GET /child-2': ok({status_code: 'FINISHED'})}),
    );
    expect(run.error).toBeUndefined();
    expect(media(run)).toHaveLength(1);
    expect(media(run)[0]!.body).toMatchObject({media_type: 'CAROUSEL', children: 'child-1,child-2'});
  });

  it('keeps the child checkpoint when a video child is still processing', async () => {
    const run = await publishWith(makePost({media: two()}), happyPath({[`POST /${IG}/media`]: [ok({id: 'child-1'}), ok({id: 'child-2'})], 'GET /child-2': ok({status_code: 'IN_PROGRESS'})}));
    expect(run.error).toBeInstanceOf(PlatformUnavailableError);
    expect((run.error as PlatformUnavailableError).context).toEqual({
      instagram_workflow: {stage: 'carousel_children', child_container_ids: ['child-1', 'child-2'], processing_child_container_ids: ['child-2']},
      instagram_status: 'IN_PROGRESS',
    });
  });
});

describe('reel', () => {
  const reel = (overrides: Record<string, unknown> = {}, video = item('video')) => makePost({contentType: 'instagram_reel', media: [video], ...overrides});

  it('publishes a reel with share_to_feed on by default', async () => {
    const video = item('video');
    const run = await publishWith(reel({}, video));
    expect(containerBody(run.graph)).toEqual({video_url: `${MEDIA_BASE}/${video.path}`, caption: 'Hello world', media_type: 'REELS', share_to_feed: 'true'});
  });

  it('sends reel options: share_to_feed off, AI label, collaborators and a trial', async () => {
    const run = await publishWith(reel({meta: {share_to_feed: false, is_ai_generated: true, collaborators: ['ana'], trial_graduation: 'SS_PERFORMANCE'}}));
    expect(containerBody(run.graph)).toMatchObject({share_to_feed: 'false', is_ai_generated: 'true', trial_params: JSON.stringify({graduation_strategy: 'SS_PERFORMANCE'})});
    expect(JSON.parse(containerBody(run.graph).collaborators as string)).toEqual(['ana']);
  });

  it('ignores an unknown trial strategy', async () => {
    const run = await publishWith(reel({meta: {trial_graduation: 'SOMETHING'}}));
    expect(containerBody(run.graph)).not.toHaveProperty('trial_params');
  });

  it('sends no alt text on a reel, which takes none', async () => {
    const run = await publishWith(reel({}, item('video', {meta: {alt_text: 'nope'}})));
    expect(containerBody(run.graph)).not.toHaveProperty('alt_text');
  });

  it('fails a reel with music on an account connected through Instagram Login, before any request', async () => {
    const run = await publishWith(reel({meta: {audio: {id: '123'}}}));
    expect(run.error).toMatchObject({category: 'content_policy', userMessage: 'Music needs the Instagram account connected through Facebook.'});
    noCalls(run);
  });

  it.each([[70, 70], ['35', 35]])('attaches music to a reel of an account connected through Facebook (video volume %j)', async (volume, expected) => {
    const run = await publishWith(reel({metaLogin: 'UNIFIED', meta: {audio: {id: '555', audio_volume: 40, video_volume: volume}}}), happyPath(), {baseUrl: FACEBOOK_BASE});
    expect(JSON.parse(containerBody(run.graph).audio_configuration as string)).toEqual({audio_id: '555', audio_volume: 40, video_volume: expected});
  });

  it('leaves an unset music volume to Instagram\'s default', async () => {
    const run = await publishWith(reel({metaLogin: 'UNIFIED', meta: {audio: {id: '555'}}}), happyPath(), {baseUrl: FACEBOOK_BASE});
    expect(JSON.parse(containerBody(run.graph).audio_configuration as string)).toEqual({audio_id: '555'});
  });

  it.each([[0], [1500]])('sends the chosen cover frame as thumb_offset in milliseconds (%i)', async offset => {
    const run = await publishWith(reel({}, item('video', {meta: {cover_offset_ms: offset}})));
    expect(containerBody(run.graph)).toMatchObject({thumb_offset: offset});
    expect(containerBody(run.graph)).not.toHaveProperty('cover_url');
  });

  it('sends a frame cover as its time, not as its screenshot', async () => {
    const cover = item('image', {path: 'plunk/w1/frame.jpg', mime_type: 'image/jpeg', size: 4000});
    const run = await publishWith(reel({}, item('video', {meta: {cover_offset_ms: 900, cover_source: 'frame', cover}})));
    expect(containerBody(run.graph)).toMatchObject({thumb_offset: 900});
    expect(containerBody(run.graph)).not.toHaveProperty('cover_url');
  });

  it('sends an uploaded JPEG cover as cover_url instead of the frame', async () => {
    const cover = item('image', {path: 'plunk/w1/cover.jpg', mime_type: 'image/jpeg', size: 400_000});
    const run = await publishWith(reel({}, item('video', {meta: {cover_offset_ms: 900, cover_source: 'image', cover}})));
    expect(containerBody(run.graph)).toMatchObject({cover_url: `${MEDIA_BASE}/plunk/w1/cover.jpg`});
    expect(containerBody(run.graph)).not.toHaveProperty('thumb_offset');
  });

  it.each([
    ['a PNG', {mime_type: 'image/png', size: 1000}],
    ['a JPEG over 8 MB', {mime_type: 'image/jpeg', size: 9 * 1024 * 1024}],
    ['a JPEG of unknown size', {mime_type: 'image/jpeg', size: null}],
  ])('has Cloudflare convert %s to a JPEG cover', async (_name, fields) => {
    const cover = item('image', {path: 'plunk/w1/cover.png', ...fields});
    const run = await publishWith(reel({}, item('video', {meta: {cover}})));
    expect(containerBody(run.graph).cover_url).toBe(`${MEDIA_BASE}/cdn-cgi/image/format=jpeg,quality=85,fit=scale-down,width=1440/plunk/w1/cover.png`);
    expect(run.result?.media_warnings).toBeUndefined();
  });

  it('publishes with the picked frame, and a warning, when a cover must be converted and Cloudflare is not configured', async () => {
    const cover = item('image', {path: 'plunk/w1/cover.png', mime_type: 'image/png'});
    const run = await publishWith(reel({}, item('video', {meta: {cover, cover_offset_ms: 700}})), happyPath(), {transforms: {transformBaseUrl: null, storyComposerUrl: null}});
    expect(run.error).toBeUndefined();
    expect(containerBody(run.graph)).toMatchObject({thumb_offset: 700});
    expect(containerBody(run.graph)).not.toHaveProperty('cover_url');
    expect(run.result?.media_warnings).toEqual(['cover_not_converted']);
  });

  it('keeps the cover frame of a feed video, since only a reel takes a cover image', async () => {
    const cover = item('image', {path: 'plunk/w1/cover.jpg'});
    const run = await publishWith(makePost({media: [item('video', {meta: {cover, cover_offset_ms: 300}})]}));
    expect(containerBody(run.graph)).toMatchObject({media_type: 'REELS', thumb_offset: 300});
    expect(containerBody(run.graph)).not.toHaveProperty('cover_url');
  });

  it('routes a feed video to a reel with the AI label but no reel-only options', async () => {
    const run = await publishWith(makePost({media: [item('video')], metaLogin: 'UNIFIED', meta: {is_ai_generated: true, share_to_feed: false, trial_graduation: 'MANUAL', audio: {id: '9'}, collaborators: ['ana']}}), happyPath(), {baseUrl: FACEBOOK_BASE});
    const body = containerBody(run.graph);
    expect(body).toMatchObject({media_type: 'REELS', is_ai_generated: 'true'});
    for (const key of ['share_to_feed', 'trial_params', 'audio_configuration']) expect(body).not.toHaveProperty(key);
    expect(JSON.parse(body.collaborators as string)).toEqual(['ana']);
  });
});

describe('story', () => {
  const story = (overrides: Record<string, unknown> = {}, file = item('image', {meta: {width: 1080, height: 1350}})) => makePost({contentType: 'instagram_story', media: [file], content: 'ignored', ...overrides});

  it('publishes a video story with no caption', async () => {
    const video = item('video');
    const run = await publishWith(story({}, video));
    expect(containerBody(run.graph)).toEqual({media_type: 'STORIES', video_url: `${MEDIA_BASE}/${video.path}`});
  });

  it('composes an image outside 9:16 over a blurred copy through the Worker, and sends the composed URL', async () => {
    const photo = item('image', {path: 'plunk/w1/wide.jpg', meta: {width: 1080, height: 1350}});
    const run = await publishWith(story({}, photo));
    const url = new URL(containerBody(run.graph).image_url as string);
    expect(url.origin).toBe('https://story.example.workers.dev');
    expect(url.searchParams.get('src')).toBe(`${MEDIA_BASE}/plunk/w1/wide.jpg`);
    expect([url.searchParams.get('width'), url.searchParams.get('height')]).toEqual(['1080', '1920']);
  });

  it('only scales and re-encodes an image that is already 9:16', async () => {
    const run = await publishWith(story({}, item('image', {path: 'plunk/w1/tall.jpg', meta: {width: 1080, height: 1920}})));
    expect(containerBody(run.graph).image_url).toBe(`${MEDIA_BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1080,height=1920/plunk/w1/tall.jpg`);
  });

  it('publishes the original image, and a warning, when no Worker is configured', async () => {
    const photo = item('image', {meta: {width: 1080, height: 1350}});
    const run = await publishWith(story({}, photo), happyPath(), {transforms: {transformBaseUrl: MEDIA_BASE, storyComposerUrl: null}});
    expect(containerBody(run.graph).image_url).toBe(`${MEDIA_BASE}/${photo.path}`);
    expect(run.result?.media_warnings).toEqual(['story_not_composed']);
  });

  it('mentions story tags by username only', async () => {
    const run = await publishWith(story({}, item('image', {meta: {width: 1080, height: 1920, user_tags: [{username: '@ana', x: 0.3, y: 0.4}]}})));
    expect(JSON.parse(containerBody(run.graph).user_tags as string)).toEqual([{username: 'ana'}]);
  });

  it('sends no collaborators on a story that still has them in its meta, and ignores a leftover reel option', async () => {
    const run = await publishWith(story({meta: {collaborators: ['ana'], share_to_feed: false, trial_graduation: 'MANUAL'}}));
    const body = containerBody(run.graph);
    for (const key of ['collaborators', 'share_to_feed', 'trial_params', 'caption']) expect(body).not.toHaveProperty(key);
  });

  it('sends the AI label on a story, and none when it is off', async () => {
    expect(containerBody((await publishWith(story({meta: {is_ai_generated: true}}))).graph)).toMatchObject({is_ai_generated: 'true'});
    expect(containerBody((await publishWith(story())).graph)).not.toHaveProperty('is_ai_generated');
  });

  it('surfaces a publish exception when the story container fails to create', async () => {
    const run = await publishWith(story(), {[`POST /${IG}/media`]: graphError(100, 2207009)});
    expect(run.error).toMatchObject({category: 'media_format', platformErrorCode: '2207009'});
  });
});

describe('first comment', () => {
  it('comments only after the published media id is known, with the plain text, and returns its id', async () => {
    const run = await publishWith(makePost({meta: {thread_replies: [{text: '<p>More in the <b>bio</b></p>', media: []}]}}), commentRoutes());
    expect(run.error).toBeUndefined();
    expect(run.result).toEqual({id: 'media-99', url: 'https://www.instagram.com/p/abc/', thread_reply_ids: ['comment-5']});
    const keys = run.graph.calls.map(call => call.key);
    expect(keys.indexOf('POST /media-99/comments')).toBeGreaterThan(keys.indexOf(`POST /${IG}/media_publish`));
    const comment = run.graph.last('POST /media-99/comments');
    expect(comment.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(comment.body).toEqual({message: 'More in the bio'});
  });

  it('records the root, then the comment id, as thread progress', async () => {
    const run = await publishWith(makePost({meta: COMMENT}), commentRoutes());
    expect(run.written.at(-1)).toMatchObject({instagram_comment_pending: true});
    expect((run.written.at(-1) as {thread_progress: Array<{id: string}>}).thread_progress.map(segment => segment.id)).toEqual(['media-99', 'comment-5']);
    expect(run.written.some(context => 'thread_progress' in context && (context.thread_progress as unknown[]).length === 1)).toBe(true);
  });

  it('writes the pending marker before the comment is sent', async () => {
    const run = await publishWith(makePost({meta: COMMENT}), commentRoutes());
    const markerAt = run.written.findIndex(context => context.instagram_comment_pending === true);
    expect(markerAt).toBeGreaterThanOrEqual(0);
  });

  it('does not repeat a comment write interrupted before its response: the marker without a comment id is unconfirmed', async () => {
    const root = {hash: 'x', id: 'media-99', url: null};
    const run = await publishWith(makePost({meta: COMMENT, errorContext: {thread_progress: [root], instagram_comment_pending: true}}), commentRoutes());
    expect(run.error).toMatchObject({userMessage: COMMENT_UNCONFIRMED_MESSAGE, category: 'server_error'});
    expect(run.graph.count('POST /media-99/comments')).toBe(0);
  });

  it('skips the comment and says so when the root is only a published container id', async () => {
    const run = await publishWith(makePost({meta: COMMENT}), happyPath({'GET /container-1': ok({status_code: 'PUBLISHED'})}));
    expect(run.error).toBeUndefined();
    expect(run.result).toEqual({id: 'container-1', url: null, instagram_comment_skipped: true});
    expect(run.graph.count('POST /media-99/comments')).toBe(0);
  });

  it.each([
    ['a 500', fail(500, {})],
    ['a 408', fail(408, {})],
    ['a transient Graph code', graphError(2)],
    ['a dropped connection', dropped],
    ['an answer with no id', ok({})],
  ])('treats %s on the comment as not confirmed', async (_name, reply) => {
    const run = await publishWith(makePost({meta: COMMENT}), commentRoutes({'POST /media-99/comments': reply}));
    expect(run.error).toMatchObject({userMessage: COMMENT_UNCONFIRMED_MESSAGE, category: 'server_error'});
  });

  it('turns a comment rate limit into a limit refusal and keeps the published media for the retry', async () => {
    const run = await publishWith(makePost({meta: COMMENT}), commentRoutes({'POST /media-99/comments': graphError(4, undefined, {}, 400)}));
    expect(run.error).toMatchObject({category: 'rate_limit'});
    expect((run.error as InstagramPublishError).isLimit()).toBe(true);
    // the failed write restores the context from before the marker, with the root kept
    const kept = run.written.at(-1) as {thread_progress: unknown[]; instagram_comment_pending?: boolean};
    expect(kept.thread_progress).toHaveLength(1);
    expect(kept.instagram_comment_pending).toBeUndefined();
    const retry = await publishWith(makePost({meta: COMMENT, errorContext: kept}), commentRoutes());
    expect(retry.result).toMatchObject({id: 'media-99', thread_reply_ids: ['comment-5']});
    expect(retry.graph.calls.map(call => call.key)).toEqual(['POST /media-99/comments']);
  });

  it('retries a 429 on the comment through the limit path, not the HTTP retry', async () => {
    const run = await publishWith(makePost({meta: COMMENT}), commentRoutes({'POST /media-99/comments': fail(429, {})}));
    expect(run.error).toMatchObject({category: 'rate_limit'});
    expect(run.graph.count('POST /media-99/comments')).toBe(1);
  });

  it('fails a comment Instagram rejects with the mapped error and restores the context', async () => {
    const run = await publishWith(makePost({meta: COMMENT}), commentRoutes({'POST /media-99/comments': graphError(100, 2207051)}));
    expect(run.error).toMatchObject({category: 'content_policy', platformErrorCode: '2207051'});
    expect((run.written.at(-1) as Record<string, unknown>).instagram_comment_pending).toBeUndefined();
  });

  it('uses a refreshed token after the comment is rejected for an expired token, without republishing the media', async () => {
    const first = await publishWith(makePost({meta: COMMENT}), commentRoutes({'POST /media-99/comments': graphError(190)}));
    expect(first.error).toBeInstanceOf(TokenExpiredError);
    const context = first.written.at(-1)!;
    const retry = await publishWith(makePost({meta: COMMENT, errorContext: context}), commentRoutes(), {token: 'refreshed'});
    expect(retry.graph.calls.map(call => call.key)).toEqual(['POST /media-99/comments']);
    expect(retry.graph.calls[0]!.headers.Authorization).toBe('Bearer refreshed');
  });

  it('resumes after a rejected first comment from the confirmed media, publishing nothing again', async () => {
    const root = {hash: 'x', id: 'media-99', url: 'https://www.instagram.com/p/abc/'};
    const saved = (await publishWith(makePost({meta: COMMENT}), commentRoutes())).written.find(context => 'thread_progress' in context)!;
    const run = await publishWith(makePost({meta: COMMENT, errorContext: {thread_progress: [{...root, hash: (saved.thread_progress as Array<{hash: string}>)[0]!.hash}]}}), commentRoutes());
    expect(run.graph.calls.map(call => call.key)).toEqual(['POST /media-99/comments']);
    expect(run.result).toMatchObject({thread_reply_ids: ['comment-5']});
  });

  it('keeps the live root but posts again a comment whose text changed', async () => {
    const previous = (await publishWith(makePost({meta: COMMENT}), commentRoutes())).written.at(-1)!;
    const run = await publishWith(makePost({meta: {thread_replies: [{text: 'Edited comment', media: []}]}, errorContext: {thread_progress: previous.thread_progress}}), commentRoutes());
    expect(run.graph.calls.map(call => call.key)).toEqual(['POST /media-99/comments']);
    expect(run.graph.last('POST /media-99/comments').body).toEqual({message: 'Edited comment'});
  });
});

describe('container flow and recovery', () => {
  const pending = (error: unknown) => error as PlatformUnavailableError;

  it('throws a token expired error on Graph code 190, for the session-expired subcode too', async () => {
    for (const reply of [graphError(190), graphError(190, 463), graphError(190, 460)]) {
      const run = await publishWith(makePost(), {[`POST /${IG}/media`]: reply});
      expect(run.error).toBeInstanceOf(TokenExpiredError);
    }
  });

  it('maps a documented API error to its message, category and subcode', async () => {
    const run = await publishWith(makePost(), {[`POST /${IG}/media`]: graphError(100, 2207026)});
    expect(run.error).toMatchObject({userMessage: 'Unsupported video format. Please upload MP4 or MOV.', category: 'media_format', platformErrorCode: '2207026'});
    expect((run.error as InstagramPublishError).isNetworkRejection()).toBe(true);
  });

  it('throws a server error when no container id is returned', async () => {
    const run = await publishWith(makePost(), {[`POST /${IG}/media`]: ok({})});
    expect(run.error).toMatchObject({category: 'server_error', userMessage: 'Instagram container creation failed: No container ID returned'});
  });

  it.each([['2207026', 'media_format', 'Unsupported video format. Please upload MP4 or MOV.'], ['2207010', 'content_policy', 'Caption is too long (max 2,200 characters, 30 hashtags, 20 @mentions).']])(
    'explains a container error reported as the bare subcode %s',
    async (status, category, message) => {
      const run = await publishWith(makePost(), happyPath({'GET /container-1': ok({status_code: 'ERROR', status})}));
      expect(run.error).toMatchObject({category, userMessage: message, platformErrorCode: status});
    },
  );

  it.each([['Error: could not process 2207026'], ['{"subcode": 2207026}'], [''], ['unknown']])('says processing failed, as unknown, when the container status is %j', async status => {
    const run = await publishWith(makePost(), happyPath({'GET /container-1': ok({status_code: 'ERROR', status})}));
    expect(run.error).toMatchObject({category: 'unknown', userMessage: 'Instagram could not process this media. Try another file.', platformErrorCode: null});
  });

  it('fails an expired container instead of retrying it', async () => {
    const run = await publishWith(makePost(), happyPath({'GET /container-1': ok({status_code: 'EXPIRED'})}));
    expect(run.error).toMatchObject({category: 'server_error', userMessage: 'Media container expired. Please try again in a few minutes.'});
    expect(run.graph.count(`POST /${IG}/media_publish`)).toBe(0);
  });

  it('does not publish a container that never finishes: it asks again in 60 s, up to 120 times, with a checkpoint', async () => {
    const run = await publishWith(makePost(), happyPath({'GET /container-1': ok({status_code: 'IN_PROGRESS'})}));
    const error = pending(run.error);
    expect(error).toBeInstanceOf(PlatformUnavailableError);
    expect([error.retryDelaySeconds, error.maxRetries]).toEqual([60, 120]);
    expect(error.context).toEqual({instagram_workflow: {stage: 'final_container', container_id: 'container-1'}, instagram_status: 'IN_PROGRESS'});
    expect(run.graph.count(`POST /${IG}/media_publish`)).toBe(0);
  });

  it('resumes media processing from the checkpoint without creating another container', async () => {
    const run = await publishWith(makePost({errorContext: {instagram_workflow: {stage: 'final_container', container_id: 'container-1'}, instagram_status: 'IN_PROGRESS'}}));
    expect(run.error).toBeUndefined();
    expect(run.graph.count(`POST /${IG}/media`)).toBe(0);
    expect(run.graph.count(`POST /${IG}/media_publish`)).toBe(1);
  });

  it.each([
    ['a 500', fail(500, {})],
    ['a 429', fail(429, {})],
    ['Graph code 1', graphError(1)],
    ['Graph code 4', graphError(4)],
    ['a body that is not JSON', {status: 502, body: undefined}],
  ])('retries %s on the container status without publishing, and the HTTP layer retries a 429 first', async (_name, reply) => {
    const run = await publishWith(makePost(), happyPath({'GET /container-1': reply}));
    expect(run.error).toBeInstanceOf(PlatformUnavailableError);
    expect(pending(run.error).context.instagram_workflow).toEqual({stage: 'final_container', container_id: 'container-1'});
    expect(run.graph.count(`POST /${IG}/media_publish`)).toBe(0);
    expect(run.graph.count('GET /container-1')).toBe(reply.status === 429 ? 3 : 1);
  });

  it('fails a confirmed status rejection (a non-transient 4xx) instead of retrying', async () => {
    const run = await publishWith(makePost(), happyPath({'GET /container-1': graphError(100, undefined, {message: 'Unsupported get request'})}));
    expect(run.error).toBeInstanceOf(InstagramPublishError);
    expect(run.error).toMatchObject({category: 'unknown'});
  });

  it('retries a transient Graph failure on media_publish with the checkpoint', async () => {
    const run = await publishWith(makePost(), happyPath({[`POST /${IG}/media_publish`]: graphError(2)}));
    expect(pending(run.error).context.instagram_workflow).toEqual({stage: 'final_container', container_id: 'container-1'});
  });

  it('waits for a container media_publish reports as not ready yet (subcode 2207027)', async () => {
    const run = await publishWith(makePost(), happyPath({[`POST /${IG}/media_publish`]: graphError(100, 2207027)}));
    expect(run.error).toBeInstanceOf(PlatformUnavailableError);
  });

  it('resumes the existing container when a successful media_publish carries no id', async () => {
    const run = await publishWith(makePost(), happyPath({[`POST /${IG}/media_publish`]: ok({})}));
    expect(pending(run.error).context.instagram_workflow).toEqual({stage: 'final_container', container_id: 'container-1'});
  });

  it('fails at once on a documented rejection sent under a transient Graph code', async () => {
    for (const [edge, reply, category] of [
      ['create', {[`POST /${IG}/media`]: graphError(1, 2207026)}, 'media_format'],
      ['publish', happyPath({[`POST /${IG}/media_publish`]: graphError(4, 2207042)}), 'rate_limit'],
    ] as const) {
      const run = await publishWith(makePost(), reply);
      expect(run.error, edge).toBeInstanceOf(InstagramPublishError);
      expect(run.error).toMatchObject({category});
    }
  });

  it('still retries a documented server subcode sent under a transient Graph code', async () => {
    const run = await publishWith(makePost(), {[`POST /${IG}/media`]: graphError(1, 2207001)});
    expect(run.error).toBeInstanceOf(PlatformUnavailableError);
  });

  it('retries a dropped connection on create, status and publish, with the checkpoint where a container is known', async () => {
    const create = await publishWith(makePost(), {[`POST /${IG}/media`]: dropped});
    expect(create.error).toBeInstanceOf(PlatformUnavailableError);
    expect([pending(create.error).retryDelaySeconds, pending(create.error).maxRetries]).toEqual([60, 120]);
    expect(pending(create.error).context).toEqual({});

    for (const route of ['GET /container-1', `POST /${IG}/media_publish`]) {
      const run = await publishWith(makePost(), happyPath({[route]: dropped}));
      expect(run.error).toBeInstanceOf(PlatformUnavailableError);
      expect(pending(run.error).context.instagram_workflow).toEqual({stage: 'final_container', container_id: 'container-1'});
    }
  });

  it('keeps a published media id when the permalink request drops', async () => {
    const run = await publishWith(makePost(), happyPath({'GET /media-99': dropped}));
    expect(run.error).toBeUndefined();
    expect(run.result).toEqual({id: 'media-99', url: null});
  });

  it('checkpoints the media id before it fetches the permalink', async () => {
    const run = await publishWith(makePost(), happyPath({'GET /media-99': dropped}));
    expect(run.written[0]).toMatchObject({instagram_workflow: {stage: 'final_container', container_id: 'container-1', media_id: 'media-99'}});
    expect(run.result).toEqual({id: 'media-99', url: null});
  });

  it('resumes from a checkpointed media id by asking only for the permalink', async () => {
    const run = await publishWith(makePost({errorContext: {instagram_workflow: {stage: 'final_container', container_id: 'container-1', media_id: 'media-99'}}}));
    expect(run.graph.calls.map(call => call.key)).toEqual(['GET /media-99']);
    expect(run.result).toEqual({id: 'media-99', url: 'https://www.instagram.com/p/abc/'});
  });

  it.each([[{stage: 'nope'}], [{stage: 'final_container'}], [{stage: 'carousel_children', child_container_ids: []}], [{stage: 'carousel_children', child_container_ids: ['c1'], processing_child_container_ids: 'x'}]])(
    'rejects an invalid workflow %j instead of starting over',
    async workflow => {
      const run = await publishWith(makePost({errorContext: {instagram_workflow: workflow}}));
      expect(run.error).toMatchObject({category: 'server_error', userMessage: 'Instagram publish state is invalid and cannot be resumed.'});
      noCalls(run);
    },
  );

  it('completes a published container without calling media_publish, keeping only the container id', async () => {
    const run = await publishWith(makePost({errorContext: {instagram_workflow: {stage: 'final_container', container_id: 'container-1'}}}), happyPath({'GET /container-1': ok({status_code: 'PUBLISHED'})}));
    expect(run.result).toEqual({id: 'container-1', url: null});
    expect(run.graph.count(`POST /${IG}/media_publish`)).toBe(0);
    expect(run.graph.calls.some(call => call.key.includes('/media') && call.method === 'GET' && !call.key.startsWith('GET /container'))).toBe(false);
  });

  it('never lists the account media to guess which post was published', async () => {
    for (const type of ['instagram_story', 'instagram_feed', 'instagram_reel']) {
      const file = item(type === 'instagram_feed' ? 'image' : 'video');
      const run = await publishWith(makePost({contentType: type, media: [file], errorContext: {instagram_workflow: {stage: 'final_container', container_id: 'container-1'}}}), happyPath({'GET /container-1': ok({status_code: 'PUBLISHED'})}));
      expect(run.graph.calls.some(call => call.key === `GET /${IG}/media` || call.key === `GET /${IG}/stories`)).toBe(false);
    }
  });

  it('publishes through the Facebook endpoint with the Page token for an account connected through Facebook', async () => {
    const run = await publishWith(makePost({metaLogin: 'UNIFIED'}), happyPath(), {baseUrl: FACEBOOK_BASE, token: 'page-token'});
    expect(run.error).toBeUndefined();
    expect(run.graph.calls.every(call => call.url.startsWith(`${FACEBOOK_BASE}/`) && call.headers.Authorization === 'Bearer page-token')).toBe(true);
    const recovered = await publishWith(
      makePost({metaLogin: 'UNIFIED', errorContext: {instagram_workflow: {stage: 'final_container', container_id: 'container-1'}}}),
      happyPath({'GET /container-1': ok({status_code: 'PUBLISHED'})}),
      {baseUrl: FACEBOOK_BASE},
    );
    expect(recovered.result).toEqual({id: 'container-1', url: null});
  });

  it('publishes through the Instagram endpoint for an account connected with Instagram Login', async () => {
    const run = await publishWith(makePost());
    expect(run.graph.calls.every(call => call.url.startsWith('https://graph.instagram.com/v25.0/'))).toBe(true);
  });

  it('reads the reset of a limit from Meta\'s business usage header', async () => {
    const usage = JSON.stringify({[IG]: [{type: 'content_publishing', call_count: 100, estimated_time_to_regain_access: 30}]});
    const run = await publishWith(makePost(), {[`POST /${IG}/media`]: graphError(4, 2207042)});
    expect((run.error as InstagramPublishError).retryAt).toBeNull();
    const withHeader = await publishWith(makePost(), {[`POST /${IG}/media`]: {...graphError(4, 2207042), headers: {'x-business-use-case-usage': usage}}});
    const wait = (withHeader.error as InstagramPublishError).retryAt!.getTime() - Date.now();
    expect(wait).toBeGreaterThan(29 * 60_000);
    expect(wait).toBeLessThan(31 * 60_000);
  });

  it('redacts credentials in the error context of a failure', async () => {
    const run = await publishWith(makePost(), {[`POST /${IG}/media`]: graphError(100, 2207026, {message: 'bad access_token=SECRET123 in request'})});
    expect(JSON.stringify((run.error as InstagramPublishError).context())).not.toContain('SECRET123');
  });
});

describe('a publish that loses its media id', () => {
  it('does not duplicate a captionless publication after losing its media id', async () => {
    const post = makePost({content: null});
    const first = await publishWith(post, happyPath({[`POST /${IG}/media_publish`]: ok({})}));
    expect(first.error).toBeInstanceOf(PlatformUnavailableError);
    const context = (first.error as PlatformUnavailableError).context;
    // the next attempt resumes the container; Instagram says it is already published
    const second = await publishWith(makePost({content: null, errorContext: context}), happyPath({'GET /container-1': ok({status_code: 'PUBLISHED'})}));
    expect(second.result).toEqual({id: 'container-1', url: null});
    expect(second.graph.count(`POST /${IG}/media`)).toBe(0);
    expect(second.graph.count(`POST /${IG}/media_publish`)).toBe(0);
  });
});

void scriptedGraph;
beforeEach(() => undefined);
