/**
 * TryPost `ProcessItemTest` (block G2): one post per destination from one downloaded video, publish and draft modes, approval, retries that leave
 * nothing behind, and no secret in a stored error. The video is streamed to the bucket as bytes (the block F importer); nothing is decoded.
 */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {getPrismaClient} from '../../../../../../test/helpers';
import {applyEnv, bytesResponse, calls, dnsModule, dnsTable, MP4, resetHarness, restoreEnv, s3Module, storage as harnessStorage, stubFetch, TEXT} from '../../../controllers/__tests__/mediaSourcesHarness';
import {approvalScene, mailbox} from '../../posts/__tests__/approvalSupport';
import {account, prisma as postsPrisma, resetStorage, s3Mock} from '../../posts/__tests__/support';

vi.mock('../../../database/prisma.js', async () => ({prisma: (await import('../../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../S3Service.js', async () => ({...(await import('../../../controllers/__tests__/mediaSourcesHarness')).s3Module(), ...(await import('../../posts/__tests__/support')).s3Mock}));
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('../../posts/__tests__/support')).mediaQueueMock(importOriginal));
vi.mock('node:dns/promises', async () => (await import('../../../controllers/__tests__/mediaSourcesHarness')).dnsModule());

const {processItem, failItem, runProcess, adaptCaption} = await import('../RepurposeJobs.js');
const {PostEvents} = await import('../../posts/PostEvents.js');
const prisma = getPrismaClient();
void s3Module;
void dnsModule;
void s3Mock;
void postsPrisma;

const URL1 = 'https://cdn.example.com/v.mp4?sig=SECRET123';

beforeEach(() => {
  applyEnv();
  resetHarness();
  resetStorage();
  dnsTable['cdn.example.com'] = '93.184.216.34';
  stubFetch(() => bytesResponse(MP4));
});
afterEach(() => {
  restoreEnv();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup(over: Record<string, unknown> = {}, userId: string | null = null) {
  const scene = await approvalScene();
  const source = await account(scene.workspace.id, {username: 'source', platformUserId: 'src'});
  const second = await account(scene.workspace.id, {username: 'second', platformUserId: 'second'});
  const repurpose = await prisma.repurpose.create({
    data: {workspaceId: scene.workspace.id, userId: userId ?? scene.publisher.id, sourceSocialAccountId: source.id, sourceFormat: 'reel', publishMode: 'publish', status: 'active', activatedAt: new Date(), destinations: [{social_account_id: scene.ig.id, content_type: 'instagram_reel', meta: null}, {social_account_id: second.id, content_type: 'instagram_reel', meta: {}}], ...over} as never,
  });
  const item = await prisma.repurposeItem.create({data: {repurposeId: repurpose.id, sourceMediaId: 'm1', status: 'pending'}});
  return {...scene, source, second, repurpose, item};
}
const postsOf = (itemId: string) => prisma.post.findMany({where: {repurposeItemId: itemId}, orderBy: {createdAt: 'asc'}});

describe('processItem', () => {
  it('creates one post per destination, each owning its own copy of the video, and schedules them now; the video is fetched once', async () => {
    const emit = vi.spyOn(PostEvents, 'emit').mockResolvedValue(undefined as never);
    const {item, workspace, publisher} = await setup();
    await processItem(item.id, URL1, 'My caption');
    const posts = await postsOf(item.id);
    expect(posts).toHaveLength(2);
    for (const post of posts) {
      expect(post).toMatchObject({status: 'scheduled', scheduleMode: 'custom', createdVia: 'repurpose', userId: publisher.id, workspaceId: workspace.id, content: 'My caption', contentType: 'instagram_reel'});
      expect(post.scheduledAt).not.toBeNull();
    }
    expect(calls).toHaveLength(1);
    const media = await prisma.media.findMany({where: {postId: {in: posts.map(p => p.id)}}});
    expect(media).toHaveLength(2);
    expect(new Set(media.map(m => m.path)).size).toBe(2);
    expect(await prisma.repurposeItem.findUniqueOrThrow({where: {id: item.id}})).toMatchObject({status: 'published', reason: null, error: null});
    expect(emit).toHaveBeenCalledWith('post.scheduled', expect.objectContaining({id: posts[0]!.id}));
  });

  it('carries destination meta, tolerates null meta, and shortens a caption only for the post that needs it', async () => {
    const {item, second, ig} = await setup();
    await prisma.repurpose.update({where: {id: item.repurposeId}, data: {destinations: [{social_account_id: ig.id, content_type: 'instagram_reel', meta: {share_to_feed: false}}, {social_account_id: second.id, content_type: 'instagram_reel', meta: null}]}});
    await processItem(item.id, URL1, 'word '.repeat(600));
    const posts = await postsOf(item.id);
    expect(posts[0]!.meta).toMatchObject({share_to_feed: false});
    for (const post of posts) expect([...post.content!].length).toBeLessThanOrEqual(2200);
    expect(await adaptCaption('short', 'INSTAGRAM', null)).toBe('short');
    expect(await adaptCaption('a'.repeat(3000), 'INSTAGRAM', null)).toHaveLength(2200);
    expect(await adaptCaption('one two three', 'THREADS', null)).toBe('one two three');
    expect((await adaptCaption('x '.repeat(400), 'THREADS', null)).length).toBeLessThanOrEqual(500);
  });

  it('in draft mode (a person reviews it) the caption is shortened by the AI once for destinations that share a limit', async () => {
    vi.stubEnv('WAVESPEED_API_KEY', 'test-key');
    vi.stubEnv('WAVESPEED_LLM_BASE_URL', 'https://llm.example.test/v1');
    const {item} = await setup({publishMode: 'draft'});
    stubFetch(url => (url.hostname === 'llm.example.test' ? new Response(JSON.stringify({choices: [{message: {content: 'Tight & short <3'}}]}), {status: 200}) : bytesResponse(MP4)));
    await processItem(item.id, URL1, 'palavra '.repeat(600));
    expect(calls.filter(call => call.url.startsWith('https://llm.example.test'))).toHaveLength(1);
    const posts = await postsOf(item.id);
    expect(posts.map(post => post.content)).toEqual(['Tight &amp; short &lt;3', 'Tight &amp; short &lt;3']);
    vi.unstubAllEnvs();
  });

  it('in draft mode a workspace that is not allowed to use the AI makes no provider call: the caption is the word-boundary cut', async () => {
    vi.stubEnv('WAVESPEED_API_KEY', 'test-key');
    vi.stubEnv('WAVESPEED_LLM_BASE_URL', 'https://llm.example.test/v1');
    const {item, workspace} = await setup({publishMode: 'draft'});
    await prisma.workspace.update({where: {id: workspace.id}, data: {disabled: true}});
    stubFetch(url => (url.hostname === 'llm.example.test' ? new Response(JSON.stringify({choices: [{message: {content: 'AI WROTE THIS'}}]}), {status: 200}) : bytesResponse(MP4)));
    await processItem(item.id, URL1, 'palavra '.repeat(600));
    expect(calls.filter(call => call.url.startsWith('https://llm.example.test'))).toHaveLength(0);
    const posts = await postsOf(item.id);
    expect(posts).toHaveLength(2);
    for (const post of posts) expect(post.content).toBe(('palavra '.repeat(600)).slice(0, 2200).replace(/\s\S*$/, ''));
    expect((await prisma.repurposeItem.findUniqueOrThrow({where: {id: item.id}})).status).toBe('drafted');
    vi.unstubAllEnvs();
  });

  it('in publish mode nothing generated is ever scheduled: no provider call, the caption is the word-boundary cut', async () => {
    vi.stubEnv('WAVESPEED_API_KEY', 'test-key');
    vi.stubEnv('WAVESPEED_LLM_BASE_URL', 'https://llm.example.test/v1');
    const {item} = await setup();
    stubFetch(url => (url.hostname === 'llm.example.test' ? new Response(JSON.stringify({choices: [{message: {content: 'AI WROTE THIS'}}]}), {status: 200}) : bytesResponse(MP4)));
    await processItem(item.id, URL1, 'palavra '.repeat(600));
    expect(calls.filter(call => call.url.startsWith('https://llm.example.test'))).toHaveLength(0);
    const posts = await postsOf(item.id);
    expect(posts.every(post => post.status === 'scheduled')).toBe(true);
    for (const post of posts) {
      expect(post.content).toBe(('palavra '.repeat(600)).slice(0, 2200).replace(/\s\S*$/, ''));
    }
    vi.unstubAllEnvs();
  });

  it('a failing AI leaves the cut caption, never a failed item', async () => {
    vi.stubEnv('WAVESPEED_API_KEY', 'test-key');
    vi.stubEnv('WAVESPEED_LLM_BASE_URL', 'https://llm.example.test/v1');
    const {item} = await setup({publishMode: 'draft'});
    stubFetch(url => (url.hostname === 'llm.example.test' ? new Response('{}', {status: 500}) : bytesResponse(MP4)));
    await processItem(item.id, URL1, 'palavra '.repeat(600));
    for (const post of await postsOf(item.id)) expect([...post.content!].length).toBeLessThanOrEqual(2200);
    expect((await prisma.repurposeItem.findUniqueOrThrow({where: {id: item.id}})).status).toBe('drafted');
    vi.unstubAllEnvs();
  });

  it('a caption survives characters the sanitizer would treat as markup', async () => {
    const {item} = await setup();
    await processItem(item.id, URL1, 'Tom & Jerry <3 </p> "quotes"');
    const [post] = await postsOf(item.id);
    expect(post!.content).toBe('Tom &amp; Jerry &lt;3 &lt;/p&gt; "quotes"');
  });

  it('a failed download throws so the job retries, leaving no post behind; a retry that succeeds publishes normally', async () => {
    const {item} = await setup();
    stubFetch(() => bytesResponse(TEXT));
    await expect(processItem(item.id, URL1, 'c')).rejects.toThrow('Could not download');
    expect(await postsOf(item.id)).toHaveLength(0);
    expect((await prisma.repurposeItem.findUniqueOrThrow({where: {id: item.id}})).status).toBe('processing');
    stubFetch(() => bytesResponse(MP4));
    await processItem(item.id, URL1, 'c');
    expect(await postsOf(item.id)).toHaveLength(2);
  });

  it('a download that never recovers ends as failed with the reason, and the stored error never carries the signed source url', async () => {
    const {item} = await setup();
    stubFetch(() => bytesResponse(TEXT));
    const job = {data: {itemId: item.id, downloadUrl: URL1, caption: 'c'}, attemptsMade: 2, opts: {attempts: 3}};
    await expect(runProcess(job as never)).rejects.toThrow();
    const row = await prisma.repurposeItem.findUniqueOrThrow({where: {id: item.id}});
    expect(row).toMatchObject({status: 'failed', reason: 'download_failed'});
    expect(row.error).not.toContain('SECRET123');
    await failItem(item.id, new Error(`boom ${URL1} access_token=abc123`), URL1);
    const again = await prisma.repurposeItem.findUniqueOrThrow({where: {id: item.id}});
    expect(again.error).toContain('[source url]');
    expect(again.error).not.toContain('abc123');
  });

  it('running the job twice creates no extra posts; an item already finished or skipped is left alone', async () => {
    const {item} = await setup();
    await processItem(item.id, URL1, 'c');
    await processItem(item.id, URL1, 'c');
    expect(await postsOf(item.id)).toHaveLength(2);
    const skipped = await prisma.repurposeItem.create({data: {repurposeId: item.repurposeId, sourceMediaId: 'm2', status: 'skipped', reason: 'media_url_missing'}});
    await processItem(skipped.id, URL1, 'c');
    expect(await postsOf(skipped.id)).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  it('a retry never destroys posts that are already handed to the publisher, and rebuilds drafts of a run that died halfway', async () => {
    const {item, ig, workspace} = await setup();
    const sent = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: ig.id, status: 'publishing', repurposeItemId: item.id}});
    await processItem(item.id, URL1, 'c');
    expect(await prisma.post.findUnique({where: {id: sent.id}})).not.toBeNull();
    expect(await postsOf(item.id)).toHaveLength(1);
    expect(calls).toHaveLength(0);
    const {item: second} = await setup();
    const draft = await prisma.post.create({data: {workspaceId: item.repurposeId ? (await prisma.repurpose.findUniqueOrThrow({where: {id: second.repurposeId}})).workspaceId : '', socialAccountId: null, status: 'draft', repurposeItemId: second.id}});
    await processItem(second.id, URL1, 'c');
    expect(await prisma.post.findUnique({where: {id: draft.id}})).toBeNull();
    expect(await postsOf(second.id)).toHaveLength(2);
  });

  it('a destination outside the workspace or gone is skipped; with none usable the item records why', async () => {
    const {item, repurpose, workspace} = await setup();
    const outsider = await account((await approvalScene()).workspace.id, {platformUserId: 'out'});
    await prisma.repurpose.update({where: {id: repurpose.id}, data: {destinations: [{social_account_id: outsider.id, content_type: 'instagram_reel', meta: null}]}});
    await processItem(item.id, URL1, 'c');
    expect(await prisma.repurposeItem.findUniqueOrThrow({where: {id: item.id}})).toMatchObject({status: 'failed', reason: 'no_usable_destinations'});
    expect(await prisma.post.count({where: {workspaceId: workspace.id, repurposeItemId: item.id}})).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('draft mode creates the posts and stops there; it is not repeated when the job runs again', async () => {
    const {item} = await setup({publishMode: 'draft'});
    await processItem(item.id, URL1, 'c');
    const posts = await postsOf(item.id);
    expect(posts.map(p => p.status)).toEqual(['draft', 'draft']);
    expect(await prisma.repurposeItem.findUniqueOrThrow({where: {id: item.id}})).toMatchObject({status: 'drafted'});
    await processItem(item.id, URL1, 'c');
    expect(await postsOf(item.id)).toHaveLength(2);
    expect(calls).toHaveLength(1);
  });

  it('an exhausted publish-mode item leaves no orphan drafts; an exhausted draft-mode item keeps its drafts but is not a success', async () => {
    const {item, workspace, ig} = await setup();
    await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: ig.id, status: 'draft', repurposeItemId: item.id}});
    await failItem(item.id, new Error('x'), URL1);
    expect(await postsOf(item.id)).toHaveLength(0);
    const draftMode = await setup({publishMode: 'draft'});
    await prisma.post.create({data: {workspaceId: draftMode.workspace.id, socialAccountId: draftMode.ig.id, status: 'draft', repurposeItemId: draftMode.item.id}});
    await failItem(draftMode.item.id, new Error('x'), URL1);
    expect(await postsOf(draftMode.item.id)).toHaveLength(1);
    expect((await prisma.repurposeItem.findUniqueOrThrow({where: {id: draftMode.item.id}})).status).toBe('failed');
  });

  it('it still replicates when the repurpose creator is gone (the workspace owner takes over)', async () => {
    const {item, repurpose, owner} = await setup();
    await prisma.repurpose.update({where: {id: repurpose.id}, data: {userId: null}});
    await processItem(item.id, URL1, 'c');
    const posts = await postsOf(item.id);
    expect(posts).toHaveLength(2);
    expect(posts[0]!.userId).toBe(owner.id);
  });

  it('a requester repurpose waits for approval and emails each approver once per post, never the creator', async () => {
    const sent = mailbox();
    const {item, requester, owner} = await setup({}, null);
    await prisma.repurpose.update({where: {id: item.repurposeId}, data: {userId: requester.id}});
    await processItem(item.id, URL1, 'c');
    const posts = await postsOf(item.id);
    expect(posts.map(p => p.status)).toEqual(['pending_approval', 'pending_approval']);
    for (const post of posts) expect(post).toMatchObject({scheduledAt: null, approvalRequestedBy: requester.id});
    expect(await prisma.repurposeItem.findUniqueOrThrow({where: {id: item.id}})).toMatchObject({status: 'published'});
    const ownerEmail = (await prisma.user.findUniqueOrThrow({where: {id: owner.id}})).email;
    expect(sent.filter(mail => mail.to === ownerEmail)).toHaveLength(2);
    const creator = (await prisma.user.findUniqueOrThrow({where: {id: requester.id}})).email;
    expect(sent.some(mail => mail.to === creator)).toBe(false);
  });

  it('a requester repurpose in draft mode sends no approval email', async () => {
    const sent = mailbox();
    const {item, requester} = await setup({publishMode: 'draft'});
    await prisma.repurpose.update({where: {id: item.repurposeId}, data: {userId: requester.id}});
    await processItem(item.id, URL1, 'c');
    expect(sent).toHaveLength(0);
  });

  it('writes the video to the bucket as bytes, once, and never reads it as media', async () => {
    const {item} = await setup();
    await processItem(item.id, URL1, 'c');
    expect([...harnessStorage.puts.values()].filter(put => put.contentType === 'video/mp4')).toHaveLength(1);
  });
});
