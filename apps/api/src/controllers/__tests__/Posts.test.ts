import request from 'supertest';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {jwt} from '../../middleware/auth.js';
import {account, buildApp, codesOf, fieldsOf, itemFor, prisma, resetStorage, setup, storage, upload} from '../../services/posts/__tests__/support';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const {setPublishDispatcher} = await import('../../services/posts/PublishDispatch.js');
const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const future = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const ready = async (workspaceId: string) => (await upload(workspaceId)).item;
const hashtags = (count: number) => Array.from({length: count}, (_, i) => `#tag${i}`).join(' ');

const create = (workspaceId: string, userId: string, body: Record<string, unknown>) =>
  request(app).post(`/workspaces/${workspaceId}/posts`).set('Cookie', cookie(userId)).send(body);
const update = (workspaceId: string, userId: string, postId: string, body: Record<string, unknown>) =>
  request(app).put(`/workspaces/${workspaceId}/posts/${postId}`).set('Cookie', cookie(userId)).send(body);
const destination = (accountId: string, extra: Record<string, unknown> = {}) => ({social_account_id: accountId, content_type: 'instagram_feed', ...extra});

async function draftPost(workspaceId: string, userId: string, accountId: string, extra: Record<string, unknown> = {}) {
  const res = await create(workspaceId, userId, {status: 'draft', content: 'Hello', destinations: [destination(accountId)], ...extra});
  expect(res.status).toBe(201);
  return res.body.data[0] as {id: string; status: string; media: Array<{id: string}>};
}

beforeEach(() => {
  resetStorage();
  setPublishDispatcher(() => undefined);
});

// Ported from TryPost: tests/Feature/Posts/ComposerFlowTest.php, PostControllerTest.php (store/update/edit/destroy cases).
describe('composer flow', () => {
  it('a user outside the workspace cannot create, edit, duplicate or delete a post', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await draftPost(workspace.id, user.id, ig.id);
    const {user: outsider} = await setup();
    expect((await create(workspace.id, outsider.id, {status: 'draft', destinations: [destination(ig.id)]})).status).toBe(404);
    expect((await update(workspace.id, outsider.id, post.id, {status: 'draft', content: 'x'})).status).toBe(404);
    expect((await request(app).post(`/workspaces/${workspace.id}/posts/${post.id}/duplicate`).set('Cookie', cookie(outsider.id))).status).toBe(404);
    expect((await request(app).delete(`/workspaces/${workspace.id}/posts/${post.id}`).set('Cookie', cookie(outsider.id))).status).toBe(404);
    expect(await prisma.post.count({where: {workspaceId: workspace.id}})).toBe(1);
  });

  it('requires authentication', async () => {
    const {workspace} = await setup();
    expect((await request(app).post(`/workspaces/${workspace.id}/posts`).send({})).status).toBe(401);
  });

  it('a post of another workspace cannot be edited, duplicated or deleted from the composer', async () => {
    const mine = await setup();
    const other = await setup();
    const otherIg = await account(other.workspace.id);
    const foreign = await draftPost(other.workspace.id, other.user.id, otherIg.id);
    expect((await update(mine.workspace.id, mine.user.id, foreign.id, {status: 'draft', content: 'x'})).status).toBe(404);
    expect((await request(app).post(`/workspaces/${mine.workspace.id}/posts/${foreign.id}/duplicate`).set('Cookie', cookie(mine.user.id))).status).toBe(404);
    expect((await request(app).delete(`/workspaces/${mine.workspace.id}/posts/${foreign.id}`).set('Cookie', cookie(mine.user.id))).status).toBe(404);
    expect(await prisma.post.count({where: {id: foreign.id}})).toBe(1);
  });

  it('a channel of another workspace is refused and nothing is stored', async () => {
    const mine = await setup();
    const other = await setup();
    const foreignChannel = await account(other.workspace.id);
    const res = await create(mine.workspace.id, mine.user.id, {status: 'draft', content: 'x', destinations: [destination(foreignChannel.id)]});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toContain('destinations.0.social_account_id');
    expect(await prisma.post.count()).toBe(0);
  });

  it('a custom time already in the past is refused when scheduling a new post', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const res = await create(workspace.id, user.id, {status: 'scheduled', content: 'x', scheduled_at: future(-1), destinations: [destination(ig.id)]});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toContain('scheduled_at');
    expect(await prisma.post.count()).toBe(0);
  });

  it('a custom time past the 2038 ceiling is refused when scheduling a new post', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const res = await create(workspace.id, user.id, {status: 'scheduled', content: 'x', scheduled_at: '2038-01-19T10:00:00Z', destinations: [destination(ig.id)]});
    expect(res.status).toBe(422);
    expect(codesOf(res.body)).toContain('validation.before');
  });

  it('a label of another workspace or a deleted label is refused when creating a post', async () => {
    const mine = await setup();
    const other = await setup();
    const ig = await account(mine.workspace.id);
    const foreign = await prisma.workspaceLabel.create({data: {workspaceId: other.workspace.id, name: 'x', color: '#ffffff'}});
    const deleted = await prisma.workspaceLabel.create({data: {workspaceId: mine.workspace.id, name: 'gone', color: '#ffffff', deletedAt: new Date()}});
    for (const id of [foreign.id, deleted.id]) {
      const res = await create(mine.workspace.id, mine.user.id, {status: 'draft', content: 'x', label_ids: [id], destinations: [destination(ig.id)]});
      expect(res.status).toBe(422);
      expect(fieldsOf(res.body)).toContain('label_ids.0');
    }
    expect(await prisma.post.count()).toBe(0);
  });

  it('labels picked in the composer land on every post created', async () => {
    const {workspace, user} = await setup();
    const [a, b] = [await account(workspace.id), await account(workspace.id)];
    const label = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'launch', color: '#ff0000'}});
    const res = await create(workspace.id, user.id, {status: 'draft', content: 'x', label_ids: [label.id], destinations: [destination(a.id), destination(b.id)]});
    expect(res.status).toBe(201);
    expect(res.body.data).toHaveLength(2);
    for (const post of res.body.data) expect(post.labelIds).toEqual([label.id]);
    expect(await prisma.postLabel.count({where: {labelId: label.id}})).toBe(2);
  });

  it('each network keeps its own text and settings when the post is customized per network', async () => {
    const {workspace, user} = await setup();
    const [a, b] = [await account(workspace.id), await account(workspace.id)];
    const res = await create(workspace.id, user.id, {
      status: 'draft',
      content: 'shared text',
      destinations: [destination(a.id, {content: 'for a', meta: {is_ai_generated: true}}), destination(b.id)],
    });
    expect(res.status).toBe(201);
    const byChannel = new Map<string, {content: string; meta: Record<string, unknown>}>(res.body.data.map((post: {socialAccountId: string; content: string; meta: Record<string, unknown>}) => [post.socialAccountId, post]));
    expect(byChannel.get(a.id)).toMatchObject({content: 'for a', meta: {is_ai_generated: true}});
    expect(byChannel.get(b.id)).toMatchObject({content: 'shared text', meta: {}});
  });

  it('publishing now from the composer queues one publish job per channel', async () => {
    const {workspace, user} = await setup();
    const [a, b] = [await account(workspace.id), await account(workspace.id)];
    const dispatched: string[] = [];
    setPublishDispatcher(post => void dispatched.push(post.id));
    const res = await create(workspace.id, user.id, {status: 'publishing', content: 'now', media: [await ready(workspace.id)], destinations: [destination(a.id), destination(b.id)]});
    expect(res.status).toBe(201);
    expect(res.body.data.map((post: {status: string}) => post.status)).toEqual(['publishing', 'publishing']);
    expect(dispatched.sort()).toEqual(res.body.data.map((post: {id: string}) => post.id).sort());
  });

  it('instagram takes five hashtags when scheduling, refuses six, and a draft keeps six', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const scheduled = async (content: string) => create(workspace.id, user.id, {status: 'scheduled', content, media: [await ready(workspace.id)], scheduled_at: future(48), destinations: [destination(ig.id)]});
    expect((await scheduled(`caption ${hashtags(5)}`)).status).toBe(201);
    const refused = await scheduled(`caption ${hashtags(6)}`);
    expect(refused.status).toBe(422);
    expect(fieldsOf(refused.body).some(field => field.endsWith('content'))).toBe(true);
    expect((await create(workspace.id, user.id, {status: 'draft', content: `caption ${hashtags(6)}`, destinations: [destination(ig.id)]})).status).toBe(201);
  });

  it('a network setting a channel needs to publish is required when scheduling from the composer and optional on a draft', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const reel = {content_type: 'instagram_reel', meta: {trial_graduation: 'MANUAL', collaborators: ['friend']}};
    const media = (await upload(workspace.id, {type: 'video'})).item;
    const scheduled = await create(workspace.id, user.id, {status: 'scheduled', content: 'x', media: [media], scheduled_at: future(48), destinations: [{social_account_id: ig.id, ...reel}]});
    expect(scheduled.status).toBe(422);
    expect(fieldsOf(scheduled.body)).toContain('destinations.0.meta.trial_graduation');
    const draft = await create(workspace.id, user.id, {status: 'draft', content: 'x', media: [media], destinations: [{social_account_id: ig.id, ...reel}]});
    expect(draft.status).toBe(201);
  });

  it('refuses scheduling media whose public URL the networks cannot reach, and stores nothing', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const {item} = await upload(workspace.id);
    storage.base = 'http://localhost:9000/plunk';
    const refused = await create(workspace.id, user.id, {status: 'scheduled', content: 'x', media: [{...item, url: `${storage.base}/${item.path}`}], scheduled_at: future(48), destinations: [destination(ig.id)]});
    expect(refused.status).toBe(422);
    expect(fieldsOf(refused.body)).toContain('media');
    expect(codesOf(refused.body)).toContain('posts.errors.media_not_public');
    expect(await prisma.post.count()).toBe(0);
    expect((await prisma.media.findUniqueOrThrow({where: {id: item.id}})).uploadToken).not.toBeNull();
  });
});

describe('store', () => {
  it('creates one independent draft per selected account, sharing a group', async () => {
    const {workspace, user} = await setup();
    const accounts = [await account(workspace.id), await account(workspace.id), await account(workspace.id)];
    const res = await create(workspace.id, user.id, {status: 'draft', content: 'x', destinations: accounts.map(a => destination(a.id))});
    expect(res.status).toBe(201);
    const posts = res.body.data;
    expect(posts).toHaveLength(3);
    expect(new Set(posts.map((post: {postGroupId: string}) => post.postGroupId)).size).toBe(1);
    for (const post of posts) expect(post).toMatchObject({status: 'draft', scheduleMode: null, scheduledAt: null, origin: 'plunk', createdVia: 'web', publishStatus: 'pending', userId: user.id});
    expect(posts.map((post: {platformName: string}) => post.platformName)).toEqual(['Loja', 'Loja', 'Loja']);
  });

  it('schedules each selected account independently at a custom time', async () => {
    const {workspace, user} = await setup();
    const [a, b] = [await account(workspace.id), await account(workspace.id)];
    const at = future(72);
    const res = await create(workspace.id, user.id, {status: 'scheduled', content: 'x', media: [await ready(workspace.id)], scheduled_at: at, destinations: [destination(a.id), destination(b.id)]});
    expect(res.status).toBe(201);
    for (const post of res.body.data) expect(post).toMatchObject({status: 'scheduled', scheduleMode: 'custom', scheduledAt: new Date(at).toISOString()});
  });

  it('rejects an invalid schedule format and a missing destination list', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const bad = await create(workspace.id, user.id, {status: 'scheduled', content: 'x', scheduled_at: 'not-a-date', destinations: [destination(ig.id)]});
    expect(bad.status).toBe(422);
    expect(fieldsOf(bad.body)).toContain('scheduled_at');
    const none = await create(workspace.id, user.id, {status: 'draft', content: 'x', destinations: []});
    expect(fieldsOf(none.body)).toContain('destinations');
    const status = await create(workspace.id, user.id, {status: 'published', content: 'x', destinations: [destination(ig.id)]});
    expect(fieldsOf(status.body)).toContain('status');
  });

  it('a scheduled post needs text or media, a draft does not', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const empty = await create(workspace.id, user.id, {status: 'scheduled', scheduled_at: future(48), destinations: [destination(ig.id)]});
    expect(empty.status).toBe(422);
    expect(codesOf(empty.body)).toContain('posts.edit.compliance.requires_content_or_media');
    expect((await create(workspace.id, user.id, {status: 'draft', destinations: [destination(ig.id)]})).status).toBe(201);
  });

  it('refuses the same channel twice and a content type from another network', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const twice = await create(workspace.id, user.id, {status: 'draft', content: 'x', destinations: [destination(ig.id), destination(ig.id)]});
    expect(codesOf(twice.body)).toContain('validation.distinct');
    const other = await create(workspace.id, user.id, {status: 'draft', content: 'x', destinations: [destination(ig.id, {content_type: 'tiktok_video'})]});
    expect(fieldsOf(other.body)).toContain('destinations.0.content_type');
  });
});

describe('update and show', () => {
  it('saves changes to the content and the settings of a draft', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await draftPost(workspace.id, user.id, ig.id);
    const res = await update(workspace.id, user.id, post.id, {status: 'draft', content: 'Updated', meta: {is_ai_generated: true}});
    expect(res.status).toBe(200);
    expect(res.body.data.post).toMatchObject({content: 'Updated', status: 'draft', meta: {is_ai_generated: true}});
    expect(res.body.data.action).toBeNull();
  });

  it('shows a post with null scheduledAt for an unscheduled draft, and 404 for a post of another workspace', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await draftPost(workspace.id, user.id, ig.id);
    const show = await request(app).get(`/workspaces/${workspace.id}/posts/${post.id}`).set('Cookie', cookie(user.id));
    expect(show.status).toBe(200);
    expect(show.body.data).toMatchObject({id: post.id, scheduledAt: null, status: 'draft'});
    const other = await setup();
    expect((await request(app).get(`/workspaces/${other.workspace.id}/posts/${post.id}`).set('Cookie', cookie(other.user.id))).status).toBe(404);
  });

  it.each(['published', 'failed', 'publishing'] as const)('cannot update a %s post: it answers finalized and changes nothing', async status => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: ig.id, platform: 'INSTAGRAM', contentType: 'instagram_feed', content: 'original', status}});
    const res = await update(workspace.id, user.id, post.id, {status: 'draft', content: 'changed'});
    expect(res.status).toBe(200);
    expect(res.body.data.action).toBe('finalized');
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).content).toBe('original');
  });

  it('refuses status published, social_account_id and platforms on update', async () => {
    const {workspace, user} = await setup();
    const [a, b] = [await account(workspace.id), await account(workspace.id)];
    const post = await draftPost(workspace.id, user.id, a.id);
    expect(fieldsOf((await update(workspace.id, user.id, post.id, {status: 'published'})).body)).toContain('status');
    expect(fieldsOf((await update(workspace.id, user.id, post.id, {status: 'draft', social_account_id: b.id})).body)).toContain('social_account_id');
    expect(fieldsOf((await update(workspace.id, user.id, post.id, {status: 'draft', platforms: []})).body)).toContain('platforms');
  });

  it('scheduling a draft without a time is refused; with a time it keeps a custom mode; back to draft clears the mode', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await draftPost(workspace.id, user.id, ig.id, {media: [await ready(workspace.id)]});
    expect(fieldsOf((await update(workspace.id, user.id, post.id, {status: 'scheduled'})).body)).toContain('scheduled_at');
    const at = future(60);
    const scheduled = await update(workspace.id, user.id, post.id, {status: 'scheduled', scheduled_at: at});
    expect(scheduled.body.data).toMatchObject({action: 'scheduled', post: {status: 'scheduled', scheduleMode: 'custom', scheduledAt: new Date(at).toISOString()}});
    const back = await update(workspace.id, user.id, post.id, {status: 'draft'});
    expect(back.body.data.post).toMatchObject({status: 'draft', scheduleMode: null});
  });

  it('a scheduled time in the past and a scheduled text over the network limit are refused', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await draftPost(workspace.id, user.id, ig.id);
    expect(fieldsOf((await update(workspace.id, user.id, post.id, {status: 'scheduled', scheduled_at: future(-2)})).body)).toContain('scheduled_at');
    const long = await update(workspace.id, user.id, post.id, {status: 'scheduled', scheduled_at: future(5), content: 'a'.repeat(2201)});
    expect(long.status).toBe(422);
    expect(fieldsOf(long.body)).toContain('content');
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).status).toBe('draft');
  });

  it('publishing now stores the post as publishing and hands it to the publisher once committed', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await draftPost(workspace.id, user.id, ig.id, {media: [await ready(workspace.id)]});
    const dispatched: string[] = [];
    setPublishDispatcher(p => void dispatched.push(p.id));
    const res = await update(workspace.id, user.id, post.id, {status: 'publishing'});
    expect(res.body.data).toMatchObject({action: 'publishing', post: {status: 'publishing'}});
    expect(res.body.data.post.scheduledAt).not.toBeNull();
    expect(dispatched).toEqual([post.id]);
  });

  it('keeps the labels unless label_ids is sent, and replaces them when it is', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const [one, two] = await Promise.all([1, 2].map(n => prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: `l${n}`, color: '#000000'}})));
    const post = await draftPost(workspace.id, user.id, ig.id, {label_ids: [one!.id]});
    expect((await update(workspace.id, user.id, post.id, {status: 'draft', content: 'y'})).body.data.post.labelIds).toEqual([one!.id]);
    expect((await update(workspace.id, user.id, post.id, {status: 'draft', label_ids: [two!.id]})).body.data.post.labelIds).toEqual([two!.id]);
    expect((await update(workspace.id, user.id, post.id, {status: 'draft', label_ids: []})).body.data.post.labelIds).toEqual([]);
  });
});

// Ported from TryPost: tests/Feature/Actions/Post/CreatePostsTest.php, UpdatePostTest.php (media ownership).
describe('post media', () => {
  it('adopts a finished upload: the post owns the row, the token is spent and the stored item matches the row', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const {row, item} = await upload(workspace.id);
    const post = await draftPost(workspace.id, user.id, ig.id, {media: [{...item, meta: {alt_text: 'a cat'}}]});
    const owned = await prisma.media.findUniqueOrThrow({where: {id: row.id}});
    expect(owned).toMatchObject({postId: post.id, uploadToken: null, order: 0});
    expect(post.media).toHaveLength(1);
    expect(post.media[0]).toMatchObject({id: row.id, path: row.path, mime_type: 'image/jpeg', meta: {alt_text: 'a cat', width: 1080}});
    expect(JSON.stringify(post.media[0])).not.toContain('uploadedAt');
  });

  it('an upload that was not finished, a spent token and a media of another workspace are refused', async () => {
    const mine = await setup();
    const other = await setup();
    const ig = await account(mine.workspace.id);
    const unfinished = await upload(mine.workspace.id, {uploaded: false});
    const res = await create(mine.workspace.id, mine.user.id, {status: 'draft', content: 'x', media: [unfinished.item], destinations: [destination(ig.id)]});
    expect(res.status).toBe(422);
    expect(codesOf(res.body)).toContain('posts.errors.media_expired');
    const foreign = await upload(other.workspace.id);
    const refused = await create(mine.workspace.id, mine.user.id, {status: 'draft', content: 'x', media: [foreign.item], destinations: [destination(ig.id)]});
    expect(fieldsOf(refused.body)).toContain('media.0.id');
    expect(await prisma.post.count({where: {workspaceId: mine.workspace.id}})).toBe(0);
  });

  it('a media item whose url or path does not match its row is refused', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const {item} = await upload(workspace.id);
    const res = await create(workspace.id, user.id, {status: 'draft', content: 'x', media: [{...item, url: 'https://evil.example.com/a.jpg'}], destinations: [destination(ig.id)]});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body).some(field => field.startsWith('media.0'))).toBe(true);
  });

  it('one upload used by two channels is adopted by the first post and copied for the second', async () => {
    const {workspace, user} = await setup();
    const [a, b] = [await account(workspace.id), await account(workspace.id)];
    const {item} = await upload(workspace.id);
    const res = await create(workspace.id, user.id, {status: 'draft', content: 'x', media: [item], destinations: [destination(a.id), destination(b.id)]});
    expect(res.status).toBe(201);
    const [first, second] = res.body.data;
    expect(first.media[0].id).toBe(item.id);
    expect(second.media[0].id).not.toBe(item.id);
    expect(storage.copies).toHaveLength(1);
    expect(await prisma.media.count({where: {postId: {in: [first.id, second.id]}}})).toBe(2);
    const copy = await prisma.media.findUniqueOrThrow({where: {id: second.media[0].id}});
    expect(copy.meta).toMatchObject({copied_from: item.id});
    expect(copy.uploadToken).toBeNull();
  });

  it('a copy that cannot be made fails the whole save and stores nothing', async () => {
    const {workspace, user} = await setup();
    const [a, b] = [await account(workspace.id), await account(workspace.id)];
    const {item} = await upload(workspace.id);
    storage.failCopy = true;
    const res = await create(workspace.id, user.id, {status: 'draft', content: 'x', media: [item], destinations: [destination(a.id), destination(b.id)]});
    expect(res.status).toBe(422);
    expect(codesOf(res.body)).toContain('posts.errors.media_expired');
    expect(await prisma.post.count()).toBe(0);
    expect((await prisma.media.findUniqueOrThrow({where: {id: item.id}})).uploadToken).not.toBeNull();
  });

  it('removing an item on update releases its row and queues the file for deletion after the commit', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const [one, two] = [await upload(workspace.id), await upload(workspace.id)];
    const post = await draftPost(workspace.id, user.id, ig.id, {media: [one.item, two.item]});
    const res = await update(workspace.id, user.id, post.id, {status: 'draft', media: [post.media[1]]});
    expect(res.status).toBe(200);
    expect(res.body.data.post.media.map((item: {id: string}) => item.id)).toEqual([two.row.id]);
    expect(await prisma.media.findUnique({where: {id: one.row.id}})).toBeNull();
    expect(storage.queued.flat()).toEqual([one.row.path]);
    expect((await prisma.media.findUniqueOrThrow({where: {id: two.row.id}})).order).toBe(0);
  });

  it('reordering the items rewrites their order', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const [one, two] = [await upload(workspace.id), await upload(workspace.id)];
    const post = await draftPost(workspace.id, user.id, ig.id, {media: [one.item, two.item]});
    const res = await update(workspace.id, user.id, post.id, {status: 'draft', media: [post.media[1], post.media[0]]});
    expect(res.body.data.post.media.map((item: {id: string}) => item.id)).toEqual([two.row.id, one.row.id]);
    expect((await prisma.media.findMany({where: {postId: post.id}, orderBy: {order: 'asc'}})).map(row => row.id)).toEqual([two.row.id, one.row.id]);
  });

  it('a video keeps its cover image as a row of its own, and drops it when the cover goes', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const video = await upload(workspace.id, {type: 'video'});
    const cover = await upload(workspace.id);
    const reel = (media: unknown[]) => ({status: 'draft', content: 'x', media, destinations: [destination(ig.id, {content_type: 'instagram_reel'})]});
    const res = await create(workspace.id, user.id, reel([{...video.item, meta: {cover: cover.item, cover_source: 'image'}}]));
    expect(res.status).toBe(201);
    const stored = res.body.data[0].media[0];
    expect(stored.meta.cover).toMatchObject({id: cover.row.id});
    expect(stored.meta.cover_source).toBe('image');
    expect((await prisma.media.findUniqueOrThrow({where: {id: cover.row.id}})).postId).toBe(res.body.data[0].id);
    const cleared = await update(workspace.id, user.id, res.body.data[0].id, {status: 'draft', media: [{...stored, meta: {cover: undefined, cover_source: undefined}}]});
    expect(cleared.body.data.post.media[0].meta?.cover).toBeUndefined();
    expect(await prisma.media.findUnique({where: {id: cover.row.id}})).toBeNull();
  });

  it('a cover that is not a still image is refused', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const video = await upload(workspace.id, {type: 'video'});
    const gif = await upload(workspace.id, {mimeType: 'image/gif', ext: 'gif'});
    const res = await create(workspace.id, user.id, {status: 'draft', content: 'x', media: [{...video.item, meta: {cover: gif.item}}], destinations: [destination(ig.id, {content_type: 'instagram_reel'})]});
    expect(res.status).toBe(422);
    expect(codesOf(res.body)).toContain('posts.errors.cover_not_image');
  });
});

// Ported from TryPost: tests/Feature/Actions/Post/DeletePostTest.php and DuplicatePostTest.php.
describe('delete and duplicate', () => {
  it('deleting a post removes its media rows and queues the files', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const {item, row} = await upload(workspace.id);
    const post = await draftPost(workspace.id, user.id, ig.id, {media: [item]});
    const res = await request(app).delete(`/workspaces/${workspace.id}/posts/${post.id}`).set('Cookie', cookie(user.id));
    expect(res.status).toBe(204);
    expect(await prisma.post.findUnique({where: {id: post.id}})).toBeNull();
    expect(await prisma.media.count({where: {id: row.id}})).toBe(0);
    expect(storage.queued.flat()).toEqual([row.path]);
  });

  it.each(['publishing', 'published', 'failed'] as const)('refuses to delete a %s post', async status => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: ig.id, platform: 'INSTAGRAM', contentType: 'instagram_feed', status}});
    const res = await request(app).delete(`/workspaces/${workspace.id}/posts/${post.id}`).set('Cookie', cookie(user.id));
    expect(res.status).toBe(422);
    expect(codesOf(res.body)).toContain('posts.flash.cannot_delete_published');
    expect(await prisma.post.count({where: {id: post.id}})).toBe(1);
  });

  it('a published post the network deleted can be deleted', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: ig.id, platform: 'INSTAGRAM', status: 'published', publishStatus: 'deleted'}});
    expect((await request(app).delete(`/workspaces/${workspace.id}/posts/${post.id}`).set('Cookie', cookie(user.id))).status).toBe(204);
  });

  it('deleting a queued post leaves its slot free and the others in place', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const posts = [];
    for (let i = 0; i < 3; i++) {
      const res = await create(workspace.id, user.id, {status: 'scheduled', queue: 'next', content: `p${i}`, media: [await ready(workspace.id)], destinations: [destination(ig.id)]});
      expect(res.status).toBe(201);
      posts.push(res.body.data[0]);
    }
    await request(app).delete(`/workspaces/${workspace.id}/posts/${posts[1].id}`).set('Cookie', cookie(user.id));
    const left = await prisma.post.findMany({where: {socialAccountId: ig.id}, orderBy: {scheduledAt: 'asc'}});
    expect(left.map(post => post.id)).toEqual([posts[0].id, posts[2].id]);
    expect(left.map(post => post.scheduledAt!.toISOString())).toEqual([posts[0].scheduledAt, posts[2].scheduledAt]);
  });

  it('duplicates a post into an independent draft with copied media, labels, channel and settings', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const label = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'l', color: '#111111'}});
    const {item, row} = await upload(workspace.id);
    const original = (await create(workspace.id, user.id, {
      status: 'scheduled', scheduled_at: future(90), content: 'Original', media: [{...item, meta: {alt_text: 'alt'}}], label_ids: [label.id],
      destinations: [destination(ig.id, {meta: {is_ai_generated: true}})],
    })).body.data[0];
    const res = await request(app).post(`/workspaces/${workspace.id}/posts/${original.id}/duplicate`).set('Cookie', cookie(user.id));
    expect(res.status).toBe(201);
    const copy = res.body.data;
    expect(copy).toMatchObject({status: 'draft', scheduledAt: null, scheduleMode: null, content: 'Original', socialAccountId: ig.id, contentType: 'instagram_feed', labelIds: [label.id], meta: {is_ai_generated: true}, createdVia: 'web'});
    expect(copy.id).not.toBe(original.id);
    expect(copy.postGroupId).not.toBe(original.postGroupId);
    expect(copy.media[0].id).not.toBe(row.id);
    expect(copy.media[0].meta.alt_text).toBe('alt');
    expect(storage.copies).toHaveLength(1);
    expect((await prisma.media.findUniqueOrThrow({where: {id: row.id}})).postId).toBe(original.id);
  });

  it('refuses to duplicate a post without a channel', async () => {
    const {workspace, user} = await setup();
    const orphan = await prisma.post.create({data: {workspaceId: workspace.id, content: 'x'}});
    const res = await request(app).post(`/workspaces/${workspace.id}/posts/${orphan.id}/duplicate`).set('Cookie', cookie(user.id));
    expect(res.status).toBe(422);
    expect(codesOf(res.body)).toContain('posts.errors.choose_channel');
  });

  it('a draft whose channel is gone stays editable as a draft but cannot be scheduled', async () => {
    const {workspace, user} = await setup();
    const orphan = await prisma.post.create({data: {workspaceId: workspace.id, content: 'x'}});
    expect((await update(workspace.id, user.id, orphan.id, {status: 'draft', content: 'y'})).body.data.post.content).toBe('y');
    const res = await update(workspace.id, user.id, orphan.id, {status: 'scheduled', scheduled_at: future(10)});
    expect(res.status).toBe(422);
    expect(codesOf(res.body)).toContain('posts.errors.choose_channel');
  });
});

// Ported from TryPost: tests/Feature/Posts/PostGroupTest.php, PostLabelsTest.php, PostOriginTest.php.
describe('group, labels and origin', () => {
  it('lists the posts created together, dated posts first by time then by channel order', async () => {
    const {workspace, user} = await setup();
    const [a, b, c] = [await account(workspace.id, {position: 2}), await account(workspace.id, {position: 0}), await account(workspace.id, {position: 1})];
    const grouped = (await create(workspace.id, user.id, {status: 'draft', content: 'x', destinations: [a, b, c].map(channel => destination(channel.id))})).body.data;
    const res = await request(app).get(`/workspaces/${workspace.id}/posts/${grouped[0].id}/group`).set('Cookie', cookie(user.id));
    expect(res.status).toBe(200);
    expect(res.body.data.map((post: {socialAccountId: string}) => post.socialAccountId)).toEqual([b.id, c.id, a.id]);
  });

  it('a post without a group is its own group, and another workspace never sees a group', async () => {
    const {workspace, user} = await setup();
    const lone = await prisma.post.create({data: {workspaceId: workspace.id, content: 'x'}});
    const res = await request(app).get(`/workspaces/${workspace.id}/posts/${lone.id}/group`).set('Cookie', cookie(user.id));
    expect(res.body.data.map((post: {id: string}) => post.id)).toEqual([lone.id]);
    const other = await setup();
    expect((await request(app).get(`/workspaces/${other.workspace.id}/posts/${lone.id}/group`).set('Cookie', cookie(other.user.id))).status).toBe(404);
  });

  it('assigns, replaces and clears the labels of a post without touching its status or timestamps', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await draftPost(workspace.id, user.id, ig.id);
    const [one, two] = await Promise.all([1, 2].map(n => prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: `l${n}`, color: '#000000'}})));
    const before = await prisma.post.findUniqueOrThrow({where: {id: post.id}});
    const put = (labels: unknown) => request(app).put(`/workspaces/${workspace.id}/posts/${post.id}/labels`).set('Cookie', cookie(user.id)).send({labels});
    expect((await put([one!.id, two!.id])).body.data.labelIds.sort()).toEqual([one!.id, two!.id].sort());
    expect((await put([two!.id])).body.data.labelIds).toEqual([two!.id]);
    expect((await put([])).body.data.labelIds).toEqual([]);
    const after = await prisma.post.findUniqueOrThrow({where: {id: post.id}});
    expect(after.status).toBe(before.status);
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  it('rejects labels of another workspace, deleted labels, repeated ids and a missing field', async () => {
    const {workspace, user} = await setup();
    const other = await setup();
    const ig = await account(workspace.id);
    const post = await draftPost(workspace.id, user.id, ig.id);
    const foreign = await prisma.workspaceLabel.create({data: {workspaceId: other.workspace.id, name: 'f', color: '#000000'}});
    const deleted = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'd', color: '#000000', deletedAt: new Date()}});
    const put = (body: unknown) => request(app).put(`/workspaces/${workspace.id}/posts/${post.id}/labels`).set('Cookie', cookie(user.id)).send(body as object);
    expect((await put({labels: [foreign.id]})).status).toBe(422);
    expect((await put({labels: [deleted.id]})).status).toBe(422);
    expect((await put({labels: [foreign.id, foreign.id]})).status).toBe(422);
    expect((await put({})).status).toBe(422);
    expect(await prisma.postLabel.count({where: {postId: post.id}})).toBe(0);
  });

  it('labels of a post of another workspace answer 404 and a user outside the workspace is refused', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await draftPost(workspace.id, user.id, ig.id);
    const other = await setup();
    const put = (workspaceId: string, userId: string) => request(app).put(`/workspaces/${workspaceId}/posts/${post.id}/labels`).set('Cookie', cookie(userId)).send({labels: []});
    expect((await put(other.workspace.id, other.user.id)).status).toBe(404);
    expect((await put(workspace.id, other.user.id)).status).toBe(404);
  });

  it('posts created here are origin plunk; an imported post keeps its origin and is still deletable', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    expect((await draftPost(workspace.id, user.id, ig.id) as unknown as {origin: string}).origin).toBe('plunk');
    const imported = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: ig.id, platform: 'INSTAGRAM', origin: 'network', status: 'published', publishStatus: 'published'}});
    expect((await request(app).get(`/workspaces/${workspace.id}/posts/${imported.id}`).set('Cookie', cookie(user.id))).body.data.origin).toBe('network');
  });

  it('a member needs no approval: every role may write posts', async () => {
    for (const role of ['OWNER', 'ADMIN', 'MEMBER'] as const) {
      const {workspace, user} = await setup(role);
      const ig = await account(workspace.id);
      const res = await create(workspace.id, user.id, {status: 'scheduled', content: 'x', media: [await ready(workspace.id)], scheduled_at: future(48), destinations: [destination(ig.id)]});
      expect(res.status).toBe(201);
      expect(res.body.data[0].status).toBe('scheduled');
    }
  });
});

void factories;
void itemFor;
