import {randomUUID} from 'node:crypto';

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {runPostPublish, type PublishProcessorDeps, type PublisherLike} from '../../../jobs/post-publish-processor.js';
import {setSettledNotifier} from '../../publishing/PublicationState.js';
import {WorkflowVersionService} from '../../WorkflowVersionService.js';
import {bindPublishedReel, publishesAsReel} from '../InstagramNextReelService.js';
import {encryptSocialToken} from '../socialTokenCrypto.js';

vi.mock('../../S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`}));

const db = getPrismaClient();
const platformUserId = '17841400002';
const armed = new Date(Date.now() - 600_000);
const SCOPES = ['instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_comments'];

async function setup(mode: 'ACTIVE' | 'OFF' = 'ACTIVE') {
  const {workspace} = await factories.createUserWithWorkspace();
  const account = await db.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId, accessToken: encryptSocialToken('token', 'a'.repeat(64)), scopes: SCOPES, connectedAt: new Date(Date.now() - 3_600_000)}});
  await db.instagramAutomationChannel.create({data: {platformUserId, workspaceId: workspace.id, socialAccountId: account.id, epoch: 1, mode, activatedAt: new Date(Date.now() - 1_800_000)}});
  return {workspaceId: workspace.id, socialAccountId: account.id};
}

async function armNextReel(scope: {workspaceId: string; socialAccountId: string}, armedAt = armed) {
  const workflow = await WorkflowVersionService.saveInstagramDraft(scope.workspaceId, {
    name: 'Comment LINK',
    triggerConfig: {socialAccountId: scope.socialAccountId, sources: ['COMMENT'], commentScope: {type: 'NEXT_REEL'}, match: {mode: 'WHOLE_WORD', keywords: ['preco']}},
    steps: [{type: 'INSTAGRAM_PUBLIC_REPLY', name: 'Reply', config: {variations: ['Thanks']}}, {type: 'INSTAGRAM_DM', name: 'DM', config: {text: 'Thanks'}}],
  });
  const version = await WorkflowVersionService.publish(scope.workspaceId, workflow.id);
  await db.workflow.update({where: {id: workflow.id}, data: {enabled: true}});
  await db.instagramNextReelBinding.updateMany({where: {workflowVersionId: version.id}, data: {armedAt}});
  return db.instagramNextReelBinding.findFirstOrThrow({where: {workflowVersionId: version.id}});
}

const bindingOf = (id: string) => db.instagramNextReelBinding.findUniqueOrThrow({where: {id}});

describe('a Reel published by Plunk binds the automations armed for the next Reel', () => {
  it('gives the pending binding the media id of the Reel that went out after it was armed', async () => {
    const scope = await setup();
    const binding = await armNextReel(scope);
    const count = await bindPublishedReel({...scope, mediaId: 'reel-1', publishedAt: new Date()});
    expect(count).toBe(1);
    expect(await bindingOf(binding.id)).toMatchObject({mediaId: 'reel-1', boundAt: expect.any(Date)});
  });

  it('leaves alone a binding armed after the Reel went out, and one already bound', async () => {
    const scope = await setup();
    const late = await armNextReel(scope, new Date(Date.now() + 60_000));
    expect(await bindPublishedReel({...scope, mediaId: 'reel-1', publishedAt: new Date()})).toBe(0);
    expect(await bindingOf(late.id)).toMatchObject({mediaId: null, boundAt: null});
    const early = await armNextReel(scope);
    await bindPublishedReel({...scope, mediaId: 'reel-1', publishedAt: new Date()});
    await bindPublishedReel({...scope, mediaId: 'reel-2', publishedAt: new Date()});
    expect((await bindingOf(early.id)).mediaId).toBe('reel-1');
  });

  it('binds nothing when the channel is off, belongs to another workspace, or is another account', async () => {
    const off = await setup('OFF');
    const binding = await armNextReel(off);
    expect(await bindPublishedReel({...off, mediaId: 'reel-1', publishedAt: new Date()})).toBe(0);
    expect(await bindPublishedReel({workspaceId: randomUUID(), socialAccountId: off.socialAccountId, mediaId: 'reel-1', publishedAt: new Date()})).toBe(0);
    expect(await bindPublishedReel({...off, socialAccountId: randomUUID(), mediaId: 'reel-1', publishedAt: new Date()})).toBe(0);
    expect(await bindingOf(binding.id)).toMatchObject({mediaId: null});
  });

  it('knows which publications go out as Reels', () => {
    const video = [{type: 'video', mime_type: 'video/mp4'}];
    expect(publishesAsReel({contentType: 'instagram_reel', media: video})).toBe(true);
    expect(publishesAsReel({contentType: 'instagram_feed', media: video})).toBe(true);
    expect(publishesAsReel({contentType: 'instagram_feed', media: [{type: 'image', mime_type: 'image/jpeg'}]})).toBe(false);
    expect(publishesAsReel({contentType: 'instagram_feed', media: [...video, ...video]})).toBe(false);
    expect(publishesAsReel({contentType: 'instagram_story', media: video})).toBe(false);
    expect(publishesAsReel({contentType: null, media: []})).toBe(false);
  });
});

describe('the publish job hands its Reel to the automations', () => {
  const config = {tokenEncryptionKey: 'ab'.repeat(32), graphApiVersion: 'v25.0'} as never;

  async function publishPost(contentType: string, kind: 'video' | 'image', bindReel?: PublishProcessorDeps['bindReel']) {
    const scope = await setup();
    const binding = await armNextReel(scope);
    const path = `plunk/${scope.workspaceId}/a.${kind === 'video' ? 'mp4' : 'jpg'}`;
    const media = [{id: randomUUID(), path, url: `https://media.example.com/${path}`, type: kind, mime_type: kind === 'video' ? 'video/mp4' : 'image/jpeg', original_filename: 'a', size: 1000, meta: kind === 'video' ? {width: 1080, height: 1920, duration: 20} : {width: 1080, height: 1350}}];
    const post = await db.post.create({data: {workspaceId: scope.workspaceId, socialAccountId: scope.socialAccountId, platform: 'INSTAGRAM', contentType, content: 'Hi', status: 'publishing', publishStatus: 'pending', media: media as never, meta: {}} as never});
    await db.media.create({data: {workspaceId: scope.workspaceId, postId: post.id, type: kind, path, originalFilename: 'a', mimeType: media[0]!.mime_type, size: BigInt(1000)}});
    const deps: PublishProcessorDeps = {
      config: () => config,
      createPublisher: () => ({publish: async () => ({id: 'media-77', url: null})}) as unknown as PublisherLike,
      resolveCredentials: async () => ({accessToken: 't', baseUrl: 'https://graph.instagram.com/v25.0'}),
      verifyCredentials: async () => undefined,
      enqueue: async () => undefined,
      report: () => undefined,
      now: () => new Date(),
      log: {warn: () => undefined, error: () => undefined},
      ...(bindReel ? {bindReel} : {}),
    };
    await runPostPublish(post.id, deps);
    return {post, binding};
  }

  beforeEach(() => setSettledNotifier(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it('a published Reel becomes the next Reel of the armed automation', async () => {
    const {post, binding} = await publishPost('instagram_reel', 'video');
    expect((await db.post.findUniqueOrThrow({where: {id: post.id}})).status).toBe('published');
    expect(await bindingOf(binding.id)).toMatchObject({mediaId: 'media-77', boundAt: expect.any(Date)});
  });

  it('a published image does not bind anything', async () => {
    const {binding} = await publishPost('instagram_feed', 'image');
    expect(await bindingOf(binding.id)).toMatchObject({mediaId: null, boundAt: null});
  });

  it('a failure while binding never fails the publication', async () => {
    const {post} = await publishPost('instagram_reel', 'video', async () => { throw new Error('db down'); });
    expect(await db.post.findUniqueOrThrow({where: {id: post.id}})).toMatchObject({status: 'published', platformPostId: 'media-77'});
  });
});
