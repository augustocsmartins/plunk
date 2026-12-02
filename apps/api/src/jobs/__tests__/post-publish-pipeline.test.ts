import {randomUUID} from 'node:crypto';

import {Worker} from 'bullmq';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import type {InstagramConfig} from '../../app/instagramConfig.js';
import {account, prisma, resetStorage, s3Mock, setup, storage, upload} from '../../services/posts/__tests__/support';
import {
  enqueuePostPublish,
  POST_PUBLISH_QUEUE,
  createPostPublishQueue,
  startPublish,
} from '../../services/publishing/PostPublishQueue.js';
import {setSettledNotifier} from '../../services/publishing/PublicationState.js';
import {graphBaseUrl} from '../../services/publishing/PublishCredentials.js';
import {PlatformUnavailableError} from '../../services/publishing/PublishErrors.js';
import {happyPath, IG, scriptedGraph, type Reply, ok} from '../../services/publishing/__tests__/harness.js';
import {createPostPublishWorker, defaultPublishDeps, type PublishProcessorDeps, runPostPublish} from '../post-publish-processor.js';
import {claimDueScheduledPosts} from '../post-publish-scheduler.js';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const {setPublishDispatcher} = await import('../../services/posts/PublishDispatch.js');
const {createPosts} = await import('../../services/posts/CreatePosts.js');
const {updatePost} = await import('../../services/posts/UpdatePost.js');

const config = {
  appId: '1', appSecret: 's', facebookAppSecret: 's', webhookVerifyToken: 't', tokenEncryptionKey: 'ab'.repeat(32), graphApiVersion: 'v25.0',
  redirectUri: 'https://x/cb', webhookUri: 'https://x/wh', dashboardSettingsUrl: 'https://x/s',
  facebook: {appId: '2', appSecret: 's', graphApiVersion: 'v24.0', redirectUri: 'https://x/fb'},
} as InstagramConfig;
const SCOPES = {
  INSTAGRAM: ['instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_comments'],
  UNIFIED: ['instagram_basic', 'pages_read_engagement', 'instagram_content_publish', 'instagram_manage_comments'],
};

const ready: string[] = [];
let queued: string[];

/** The real processor and publisher over a scripted Graph: only the token step and the queue are stubbed. */
function pipelineDeps(graph: ReturnType<typeof scriptedGraph>): PublishProcessorDeps {
  const base = defaultPublishDeps({fetch: graph.fetch as unknown as typeof globalThis.fetch, sleep: async () => undefined, retryDelayMs: 0});
  return {
    ...base,
    config: () => config,
    resolveCredentials: async acct => ({accessToken: `token-${acct.metaLogin}`, baseUrl: graphBaseUrl(config, acct)}),
    verifyCredentials: async () => undefined,
    enqueue: async (postId, uniqueAttempt, delayMs) => void ready.push(`${postId}:${uniqueAttempt}:${delayMs}`),
    log: {warn: () => undefined, error: () => undefined},
  };
}

async function channel(workspaceId: string, metaLogin: 'INSTAGRAM' | 'UNIFIED' = 'INSTAGRAM') {
  return account(workspaceId, {platformUserId: IG, metaLogin, scopes: SCOPES[metaLogin], postingSchedule: undefined, meta: metaLogin === 'UNIFIED' ? {pageId: '123'} : undefined});
}

beforeEach(() => {
  resetStorage();
  ready.length = 0;
  queued = [];
  setSettledNotifier(() => undefined);
  setPublishDispatcher(post => startPublish(post.id, async id => void queued.push(id)));
});

afterEach(() => setPublishDispatcher(() => undefined));

const reel = async (workspaceId: string, metaOverrides: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => {
  const video = await upload(workspaceId, {type: 'video', meta: {width: 1080, height: 1920, duration: 20, alt_text: 'ignored'}});
  return {item: {...video.item, meta: {cover_offset_ms: 1200}}, extra, metaOverrides};
};

// Ported from TryPost: tests/Feature/Parity/FullPostParityTest.php (publish-time cases) and SocialPublishingPipelineTest.php.
describe('a complete post reaches the network with every setting', () => {
  const settings = {is_ai_generated: true, share_to_feed: false, collaborators: ['@ana', 'bob'], thread_replies: [{text: 'First comment', media: []}]};

  it('publish now: one queue entry, then every setting on the Instagram container and the comment', async () => {
    const {user, workspace} = await setup();
    const ig = await channel(workspace.id);
    const {item} = await reel(workspace.id);
    const [post] = await createPosts(workspace.id, user.id, {status: 'publishing', content: '<p>Caption</p>', media: [item], destinations: [{social_account_id: ig.id, content_type: 'instagram_reel', meta: settings}]});
    expect(queued).toEqual([post!.id]);

    const graph = scriptedGraph(happyPath({'POST /media-99/comments': ok({id: 'comment-1'})}));
    await runPostPublish(post!.id, pipelineDeps(graph));

    const container = graph.calls.find(call => call.key === `POST /${IG}/media`)!;
    expect(container.url).toContain('https://graph.instagram.com/v25.0/');
    expect(container.headers.Authorization).toBe('Bearer token-INSTAGRAM');
    expect(container.body).toMatchObject({media_type: 'REELS', caption: 'Caption', is_ai_generated: 'true', share_to_feed: 'false', thumb_offset: 1200});
    expect(JSON.parse(container.body.collaborators as string)).toEqual(['ana', 'bob']);
    expect(graph.last('POST /media-99/comments').body).toEqual({message: 'First comment'});
    expect(await prisma.post.findUniqueOrThrow({where: {id: post!.id}})).toMatchObject({status: 'published', publishStatus: 'published', platformPostId: 'media-99', platformUrl: 'https://www.instagram.com/p/abc/', threadReplyIds: ['comment-1']});
  });

  it('scheduled: nothing is queued until the minute sweep claims it once due', async () => {
    const {user, workspace} = await setup();
    const ig = await channel(workspace.id);
    const {item} = await reel(workspace.id);
    const when = new Date(Date.now() + 3_600_000).toISOString();
    const [post] = await createPosts(workspace.id, user.id, {status: 'scheduled', scheduled_at: when, content: 'Later', media: [item], destinations: [{social_account_id: ig.id, content_type: 'instagram_reel', meta: settings}]});
    expect(queued).toEqual([]);
    await claimDueScheduledPosts({now: () => new Date(), start: id => startPublish(id, async queuedId => void queued.push(queuedId)), enqueueRetry: async () => undefined});
    expect(queued).toEqual([]);

    await prisma.post.update({where: {id: post!.id}, data: {scheduledAt: new Date(Date.now() - 1000)}});
    await claimDueScheduledPosts({now: () => new Date(), start: id => startPublish(id, async queuedId => void queued.push(queuedId)), enqueueRetry: async () => undefined});
    expect(queued).toEqual([post!.id]);

    const graph = scriptedGraph(happyPath({'POST /media-99/comments': ok({id: 'comment-1'})}));
    await runPostPublish(post!.id, pipelineDeps(graph));
    expect(graph.calls.find(call => call.key === `POST /${IG}/media`)!.body).toMatchObject({is_ai_generated: 'true', caption: 'Later'});
    expect((await prisma.post.findUniqueOrThrow({where: {id: post!.id}})).status).toBe('published');
  });

  it('a draft completed and published through an update reaches the network with its settings', async () => {
    const {user, workspace} = await setup();
    const ig = await channel(workspace.id);
    const {item} = await reel(workspace.id);
    const [draft] = await createPosts(workspace.id, user.id, {status: 'draft', content: 'Draft', destinations: [{social_account_id: ig.id, content_type: 'instagram_reel'}]});
    expect(queued).toEqual([]);
    await updatePost(workspace.id, draft!.id, {status: 'publishing', content: 'Done', media: [item], meta: settings}, user.id);
    expect(queued).toEqual([draft!.id]);
    const graph = scriptedGraph(happyPath({'POST /media-99/comments': ok({id: 'c'})}));
    await runPostPublish(draft!.id, pipelineDeps(graph));
    expect(graph.calls.find(call => call.key === `POST /${IG}/media`)!.body).toMatchObject({caption: 'Done', is_ai_generated: 'true', share_to_feed: 'false'});
  });

  it('an account connected through Facebook publishes on graph.facebook.com with its Page token, music and a trial reel', async () => {
    const {user, workspace} = await setup();
    const ig = await channel(workspace.id, 'UNIFIED');
    const {item} = await reel(workspace.id);
    const [post] = await createPosts(workspace.id, user.id, {
      status: 'publishing',
      content: 'Music',
      media: [item],
      destinations: [{social_account_id: ig.id, content_type: 'instagram_reel', meta: {trial_graduation: 'MANUAL', audio: {id: '555', audio_volume: 30}}}],
    });
    const graph = scriptedGraph(happyPath());
    await runPostPublish(post!.id, pipelineDeps(graph));
    const container = graph.calls.find(call => call.key === `POST /${IG}/media`)!;
    expect(container.url).toContain('https://graph.facebook.com/v24.0/');
    expect(container.headers.Authorization).toBe('Bearer token-UNIFIED');
    expect(container.body).toMatchObject({trial_params: JSON.stringify({graduation_strategy: 'MANUAL'}), audio_configuration: JSON.stringify({audio_id: '555', audio_volume: 30})});
    expect((await prisma.post.findUniqueOrThrow({where: {id: post!.id}})).publishStatus).toBe('published');
  });

  it('publishing a stored reel with music and no track id is refused, nothing is queued', async () => {
    const {user, workspace} = await setup();
    const ig = await channel(workspace.id, 'UNIFIED');
    const {item} = await reel(workspace.id);
    const stored = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: ig.id, platform: 'INSTAGRAM', contentType: 'instagram_reel', content: 'x', status: 'draft', media: [item] as never, meta: {audio: {title: 'no id'}}}});
    await expect(updatePost(workspace.id, stored.id, {status: 'publishing'}, user.id)).rejects.toMatchObject({errors: expect.arrayContaining([expect.objectContaining({field: expect.stringContaining('audio')})])});
    expect(queued).toEqual([]);
    expect((await prisma.post.findUniqueOrThrow({where: {id: stored.id}})).status).toBe('draft');
  });
});

describe('instagram does not duplicate a publication', () => {
  it('a captionless publication that loses its media id resumes the container and publishes once', async () => {
    const {workspace} = await setup();
    const ig = await channel(workspace.id);
    const photo = await upload(workspace.id);
    const row = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: ig.id, platform: 'INSTAGRAM', contentType: 'instagram_feed', content: null, status: 'publishing', media: [photo.item] as never, meta: {}}});
    await prisma.media.update({where: {id: photo.row.id}, data: {postId: row.id, uploadToken: null}});

    const first = scriptedGraph(happyPath({[`POST /${IG}/media_publish`]: ok({})}));
    await runPostPublish(row.id, pipelineDeps(first));
    const waiting = await prisma.post.findUniqueOrThrow({where: {id: row.id}});
    expect(waiting.publishStatus).toBe('retrying');
    expect(waiting.errorContext).toMatchObject({instagram_workflow: {stage: 'final_container', container_id: 'container-1'}});
    expect(ready).toEqual([`${row.id}:1:60000`]);

    const second = scriptedGraph(happyPath({'GET /container-1': ok({status_code: 'PUBLISHED'})}));
    await runPostPublish(row.id, pipelineDeps(second));
    expect(second.count(`POST /${IG}/media`)).toBe(0);
    expect(second.count(`POST /${IG}/media_publish`)).toBe(0);
    expect(await prisma.post.findUniqueOrThrow({where: {id: row.id}})).toMatchObject({publishStatus: 'published', platformPostId: 'container-1', platformUrl: null, status: 'published'});
  });

  it('a story with a media id checkpoint never guesses the post from the account media', async () => {
    const {workspace} = await setup();
    const ig = await channel(workspace.id);
    const video = await upload(workspace.id, {type: 'video'});
    const row = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: ig.id, platform: 'INSTAGRAM', contentType: 'instagram_story', content: null, status: 'publishing', publishStatus: 'retrying', media: [video.item] as never, meta: {}, errorContext: {instagram_workflow: {stage: 'final_container', container_id: 'container-1', media_id: 'media-99'}}}});
    const graph = scriptedGraph(happyPath());
    await runPostPublish(row.id, pipelineDeps(graph));
    expect(graph.calls.map(call => call.key)).toEqual(['GET /media-99']);
    expect((await prisma.post.findUniqueOrThrow({where: {id: row.id}})).platformPostId).toBe('media-99');
  });
});

describe('the publish queue consumes scheduled posts and delayed retries through the worker', () => {
  it('runs a queued publish, drops a duplicate dispatch of the same attempt and takes a different attempt', async () => {
    const queue = createPostPublishQueue();
    await queue.obliterate({force: true}).catch(() => undefined);
    const postId = randomUUID();
    await enqueuePostPublish(postId, 0, 60_000, queue);
    await enqueuePostPublish(postId, 0, 60_000, queue);
    expect(await queue.getDelayedCount()).toBe(1);
    await enqueuePostPublish(postId, 1, 60_000, queue);
    expect(await queue.getDelayedCount()).toBe(2);
    await queue.obliterate({force: true});
    await queue.close();
  });

  it('publishes a post taken from the queue, then a delayed retry after an outage', async () => {
    const queue = createPostPublishQueue();
    await queue.obliterate({force: true}).catch(() => undefined);
    const {workspace} = await setup();
    const ig = await channel(workspace.id);
    const photo = await upload(workspace.id);
    const row = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: ig.id, platform: 'INSTAGRAM', contentType: 'instagram_feed', content: 'Queue', status: 'publishing', media: [photo.item] as never, meta: {}}});
    await prisma.media.update({where: {id: photo.row.id}, data: {postId: row.id, uploadToken: null}});

    let attempts = 0;
    const deps: PublishProcessorDeps = {
      ...pipelineDeps(scriptedGraph(happyPath())),
      createPublisher: () => ({
        publish: async () => {
          if (++attempts === 1) throw new PlatformUnavailableError('down', {retryDelaySeconds: 1, maxRetries: 3});
          return {id: 'media-5', url: null};
        },
      }),
      enqueue: async (postId, uniqueAttempt, delayMs) => enqueuePostPublish(postId, uniqueAttempt, delayMs, queue),
    };
    const worker: Worker = createPostPublishWorker(deps);
    try {
      await enqueuePostPublish(row.id, 0, 0, queue);
      const deadline = Date.now() + 20_000;
      let current = await prisma.post.findUniqueOrThrow({where: {id: row.id}});
      while (current.publishStatus !== 'published' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 250));
        current = await prisma.post.findUniqueOrThrow({where: {id: row.id}});
      }
      expect(attempts).toBe(2);
      expect(current).toMatchObject({publishStatus: 'published', status: 'published', platformPostId: 'media-5'});
    } finally {
      await worker.close();
      await queue.obliterate({force: true});
      await queue.close();
    }
  }, 30_000);

  it('uses the instagram network queue name', () => {
    expect(POST_PUBLISH_QUEUE).toBe('social-instagram');
  });
});

void (undefined as unknown as Reply);
void s3Mock;
void storage;
