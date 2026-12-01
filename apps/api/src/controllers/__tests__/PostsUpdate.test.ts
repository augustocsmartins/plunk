import request from 'supertest';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {jwt} from '../../middleware/auth.js';
import {account, buildApp, codesOf, fieldsOf, prisma, rawPost, resetStorage, setup, upload} from '../../services/posts/__tests__/support';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const {createPosts} = await import('../../services/posts/CreatePosts.js');
const {updatePost} = await import('../../services/posts/UpdatePost.js');
const {deletePost} = await import('../../services/posts/DeletePost.js');
const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const future = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const create = (workspaceId: string, userId: string, body: Record<string, unknown>) => request(app).post(`/workspaces/${workspaceId}/posts`).set('Cookie', cookie(userId)).send(body);
const update = (workspaceId: string, userId: string, postId: string, body: Record<string, unknown>) => request(app).put(`/workspaces/${workspaceId}/posts/${postId}`).set('Cookie', cookie(userId)).send(body);
const show = (workspaceId: string, userId: string, postId: string) => request(app).get(`/workspaces/${workspaceId}/posts/${postId}`).set('Cookie', cookie(userId));

beforeEach(resetStorage);

const reelSettings = {is_ai_generated: true, share_to_feed: false, collaborators: ['ana', 'bia'], trial_graduation: 'MANUAL'};

// Ported from TryPost: tests/Feature/Posts/ChannelMetaRoundTripTest.php, UpdatePostRequestTest.php, Actions/Post/UpdatePostTest.php.
describe('post update rules', () => {
  it('a post keeps every setting of its network through create, edit and reopen', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const {item} = await upload(workspace.id, {type: 'video'});
    const created = await create(workspace.id, user.id, {
      status: 'draft', content: 'reel', media: [item],
      destinations: [{social_account_id: ig.id, content_type: 'instagram_reel', meta: {...reelSettings, audio: {id: '12345', title: 'Song', artist: 'Band', secret: 'dropped'}}}],
    });
    expect(created.status).toBe(201);
    const id = created.body.data[0].id as string;
    const expected = {...reelSettings, audio: {id: '12345', title: 'Song', artist: 'Band'}};
    expect(created.body.data[0].meta).toEqual(expected);
    const edited = await update(workspace.id, user.id, id, {status: 'draft', content: 'reel 2', meta: {share_to_feed: true}});
    expect(edited.body.data.post.meta).toEqual({...expected, share_to_feed: true});
    expect((await show(workspace.id, user.id, id)).body.data).toMatchObject({content: 'reel 2', contentType: 'instagram_reel', meta: {...expected, share_to_feed: true}});
    expect((await update(workspace.id, user.id, id, {status: 'draft', meta: {share_to_feed: null}})).body.data.post.meta.share_to_feed).toBeUndefined();
  });

  it('invalid publication metadata rolls the edit back', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const {item} = await upload(workspace.id, {type: 'video'});
    const post = (await create(workspace.id, user.id, {status: 'draft', content: 'before', media: [item], destinations: [{social_account_id: ig.id, content_type: 'instagram_reel'}]})).body.data[0];
    const res = await update(workspace.id, user.id, post.id, {status: 'scheduled', scheduled_at: future(48), content: 'after', meta: {collaborators: ['a', 'b', 'c', 'd']}});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toContain('meta.collaborators');
    const stored = await prisma.post.findUniqueOrThrow({where: {id: post.id}});
    expect([stored.content, stored.status]).toEqual(['before', 'draft']);
  });

  it('scheduling without sending the content type checks the reel rules against the stored one', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const {item} = await upload(workspace.id, {type: 'video'});
    const post = (await create(workspace.id, user.id, {status: 'draft', content: 'x', media: [item], destinations: [{social_account_id: ig.id, content_type: 'instagram_reel', meta: reelSettings}]})).body.data[0];
    const res = await update(workspace.id, user.id, post.id, {status: 'scheduled', scheduled_at: future(48)});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toContain('meta.trial_graduation');
  });

  it('a content type that is not text, or does not match the channel, is refused', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = (await create(workspace.id, user.id, {status: 'draft', content: 'x', destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}]})).body.data[0];
    expect(fieldsOf((await update(workspace.id, user.id, post.id, {status: 'draft', content_type: 7})).body)).toContain('content_type');
    expect(fieldsOf((await update(workspace.id, user.id, post.id, {status: 'draft', content_type: 'tiktok_video'})).body)).toContain('content_type');
    expect((await update(workspace.id, user.id, post.id, {status: 'draft', content_type: 'instagram_story'})).body.data.post.contentType).toBe('instagram_story');
  });

  it('an unknown meta key is dropped instead of stored', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = (await create(workspace.id, user.id, {status: 'draft', content: 'x', destinations: [{social_account_id: ig.id, content_type: 'instagram_feed', meta: {is_ai_generated: true, evil: 'x'}}]})).body.data[0];
    expect(post.meta).toEqual({is_ai_generated: true});
  });

  it('a second publish now after the post settled is a no-op, and a post claimed after it was loaded is not deleted', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const claimed = await rawPost(workspace.id, ig.id, {status: 'publishing', content: 'going out'});
    expect((await updatePost(workspace.id, claimed.id, {status: 'publishing'}, user.id)).action).toBe('finalized');
    await expect(deletePost(workspace.id, claimed.id, {respectStatus: true})).rejects.toMatchObject({code: 422});
    expect(await prisma.post.count({where: {id: claimed.id}})).toBe(1);
  });

  it('a draft without a channel keeps its edits but cannot be scheduled', async () => {
    const {workspace, user} = await setup();
    const orphan = await prisma.post.create({data: {workspaceId: workspace.id, content: 'old'}});
    expect((await update(workspace.id, user.id, orphan.id, {status: 'draft', content: 'new'})).body.data.post.content).toBe('new');
    expect(codesOf((await update(workspace.id, user.id, orphan.id, {status: 'draft', meta: {is_ai_generated: true}})).body)).toContain('posts.errors.choose_channel');
  });

  it('a batch creates one independent post per account in input order, and an invalid destination leaves nothing', async () => {
    const {workspace, user} = await setup();
    const accounts = [await account(workspace.id), await account(workspace.id), await account(workspace.id)];
    const posts = await createPosts(workspace.id, user.id, {status: 'draft', content: 'x', created_via: 'api', destinations: accounts.map(a => ({social_account_id: a.id, content_type: 'instagram_feed'}))});
    expect(posts.map(post => post.socialAccountId)).toEqual(accounts.map(a => a.id));
    expect(new Set(posts.map(post => post.postGroupId)).size).toBe(1);
    expect(posts.every(post => post.createdVia === 'api')).toBe(true);
    const before = await prisma.post.count();
    const refused = await createPosts(workspace.id, user.id, {status: 'draft', content: 'x', destinations: [{social_account_id: accounts[0]!.id, content_type: 'instagram_feed'}, {social_account_id: accounts[1]!.id, content_type: 'tiktok_video'}]}).then(() => null, (error: {code: number}) => error);
    expect(refused).toMatchObject({code: 422});
    expect(await prisma.post.count()).toBe(before);
  });

  it('created_via stays null when the entry point does not say', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const [post] = await createPosts(workspace.id, user.id, {status: 'draft', content: 'x', destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}]});
    expect(post!.createdVia).toBeNull();
  });

  it('saving a scheduled post again reuses its existing future time, and a draft without a time stays unscheduled', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const {item} = await upload(workspace.id);
    const at = future(60);
    const post = (await create(workspace.id, user.id, {status: 'scheduled', scheduled_at: at, content: 'x', media: [item], destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}]})).body.data[0];
    const again = await update(workspace.id, user.id, post.id, {status: 'scheduled', content: 'edited'});
    expect(again.body.data.post).toMatchObject({status: 'scheduled', scheduledAt: new Date(at).toISOString(), scheduleMode: 'custom', content: 'edited'});
    const draft = (await create(workspace.id, user.id, {status: 'draft', content: 'x', destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}]})).body.data[0];
    expect((await update(workspace.id, user.id, draft.id, {status: 'draft', content: 'y'})).body.data.post.scheduledAt).toBeNull();
  });

  it('scheduling a reel without media is refused, while a draft does not enforce media compatibility', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const image = (await upload(workspace.id)).item;
    const reel = {social_account_id: ig.id, content_type: 'instagram_reel'};
    const draft = await create(workspace.id, user.id, {status: 'draft', content: 'x', media: [image], destinations: [reel]});
    expect(draft.status).toBe(201);
    const refused = await update(workspace.id, user.id, draft.body.data[0].id, {status: 'scheduled', scheduled_at: future(48)});
    expect(refused.status).toBe(422);
    expect(fieldsOf(refused.body)).toContain('content_type');
    const none = await create(workspace.id, user.id, {status: 'draft', content: 'x', destinations: [reel]});
    expect(fieldsOf((await update(workspace.id, user.id, none.body.data[0].id, {status: 'scheduled', scheduled_at: future(48)})).body)).toContain('content_type');
  });

  it('editing one Instagram post changes its type, media and caption without changing its sibling, and a failed edit leaves it unchanged', async () => {
    const {workspace, user} = await setup();
    const [a, b] = [await account(workspace.id), await account(workspace.id)];
    const image = await upload(workspace.id);
    const [first, second] = (await create(workspace.id, user.id, {status: 'draft', content: 'shared', media: [image.item], destinations: [a, b].map(x => ({social_account_id: x.id, content_type: 'instagram_feed'}))})).body.data;
    const video = await upload(workspace.id, {type: 'video'});
    const edited = await update(workspace.id, user.id, first.id, {status: 'draft', content: 'only first', content_type: 'instagram_reel', media: [video.item]});
    expect(edited.body.data.post).toMatchObject({content: 'only first', contentType: 'instagram_reel'});
    expect(edited.body.data.post.media.map((item: {id: string}) => item.id)).toEqual([video.row.id]);
    const sibling = await prisma.post.findUniqueOrThrow({where: {id: second.id}});
    expect([sibling.content, sibling.contentType]).toEqual(['shared', 'instagram_feed']);
    const refused = await update(workspace.id, user.id, first.id, {status: 'scheduled', scheduled_at: future(30), content: 'never saved', content_type: 'instagram_story', media: [video.item, video.item, ...Array(12).fill(video.item)]});
    expect(refused.status).toBe(422);
    expect((await prisma.post.findUniqueOrThrow({where: {id: first.id}})).content).toBe('only first');
  });

  it('a draft keeps the media source metadata, and instagram_carousel is not a content type', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const {item} = await upload(workspace.id);
    const res = await create(workspace.id, user.id, {status: 'draft', content: 'x', media: [{...item, source: 'ai', source_meta: {prompt: 'a cat'}}], destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}]});
    expect(res.body.data[0].media[0]).toMatchObject({source: 'ai', source_meta: {prompt: 'a cat'}});
    const carousel = await create(workspace.id, user.id, {status: 'draft', content: 'x', destinations: [{social_account_id: ig.id, content_type: 'instagram_carousel'}]});
    expect(fieldsOf(carousel.body)).toContain('destinations.0.content_type');
  });

  it('a label of another workspace or a deleted label is refused on update, and the labels stay', async () => {
    const {workspace, user} = await setup();
    const other = await setup();
    const ig = await account(workspace.id);
    const post = (await create(workspace.id, user.id, {status: 'draft', content: 'x', destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}]})).body.data[0];
    const foreign = await prisma.workspaceLabel.create({data: {workspaceId: other.workspace.id, name: 'f', color: '#000000'}});
    const gone = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'g', color: '#000000', deletedAt: new Date()}});
    for (const id of [foreign.id, gone.id]) expect(fieldsOf((await update(workspace.id, user.id, post.id, {status: 'draft', label_ids: [id]})).body)).toContain('label_ids.0');
  });

  it('scheduling rechecks the permission needed by a first comment added after the channel was connected', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const {item} = await upload(workspace.id);
    const post = (await create(workspace.id, user.id, {status: 'draft', content: 'x', media: [item], destinations: [{social_account_id: ig.id, content_type: 'instagram_feed'}]})).body.data[0];
    await prisma.socialAccount.update({where: {id: ig.id}, data: {scopes: ['instagram_business_basic', 'instagram_business_content_publish']}});
    const res = await update(workspace.id, user.id, post.id, {status: 'scheduled', scheduled_at: future(48), meta: {thread_replies: [{content: 'first comment', media: []}]}});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toContain('meta.thread_replies');
    expect(codesOf(res.body)).toContain('reconnect.thread_replies');
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).status).toBe('draft');
  });

  it('every write route requires authentication', async () => {
    const {workspace} = await setup();
    const id = '00000000-0000-4000-8000-000000000000';
    for (const [method, path] of [['put', `posts/${id}`], ['delete', `posts/${id}`], ['post', `posts/${id}/duplicate`], ['put', `posts/${id}/schedule`], ['put', `posts/${id}/labels`]] as const) {
      expect((await request(app)[method](`/workspaces/${workspace.id}/${path}`).send({})).status).toBe(401);
    }
  });
});
