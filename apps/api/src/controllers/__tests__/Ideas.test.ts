import {randomUUID} from 'node:crypto';

import {IDEA_BOARD_PAGE_SIZE, IDEA_BODY_MAX, IDEA_EXCERPT_LENGTH, IDEA_MAX_MEDIA} from '@plunk/shared';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {account, buildApp, codesOf, fieldsOf, label, prisma, rawPost, resetStorage, setup, storage, upload} from '../../services/posts/__tests__/support';
import {column, idea, ideasApi, postOwnedMedia, stage} from './ideasSupport';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const app = await buildApp();
const {call} = ideasApi(app);
const {applyIdeaUpdate} = await import('../../services/ideas/Ideas.js');
const {createPosts} = await import('../../services/posts/CreatePosts.js');

beforeEach(resetStorage);

const mediaIdsOf = async (ideaId: string): Promise<string[]> => ((await prisma.idea.findUniqueOrThrow({where: {id: ideaId}})).media as Array<{id: string}>).map(item => item.id);
const ownedIds = async (ideaId: string): Promise<string[]> => (await prisma.media.findMany({where: {ideaId}, orderBy: {order: 'asc'}, select: {id: true}})).map(row => row.id);
/** A temporary upload the idea can adopt. */
const asset = async (workspaceId: string) => (await upload(workspaceId)).row;
/** An idea that already owns the given rows, the way a save leaves it. */
async function ideaWithMedia(workspaceId: string, rows: Array<{id: string}>, data: Record<string, unknown> = {}) {
  const created = await idea(workspaceId, {title: 'With media', ...data});
  const res = await call('put', workspaceId, (await prisma.membership.findFirstOrThrow({where: {workspaceId}})).userId, `ideas/${created.id}`, {media_ids: rows.map(row => row.id)});
  expect(res.status).toBe(200);
  return created;
}
const first = async (workspaceId: string) => (await prisma.membership.findFirstOrThrow({where: {workspaceId}})).userId;

// Ported from TryPost: tests/Feature/Create/IdeaCrudTest.php. The Inertia redirects become JSON; "forbidden" for an outsider is the 404 of the other controllers.
describe('idea create, update and delete', () => {
  it('store creates an idea at the end of the stage with labels and media in order', async () => {
    const {workspace, user} = await setup();
    const group = await stage(workspace.id);
    await idea(workspace.id, {ideaStageId: group.id, userId: user.id, position: 0});
    const one = await label(workspace.id, 'One');
    const two = await label(workspace.id, 'Two');
    const a1 = await asset(workspace.id);
    const a2 = await asset(workspace.id);
    const res = await call('post', workspace.id, user.id, 'ideas', {title: 'Launch post', body: 'Some body', idea_stage_id: group.id, label_ids: [one.id, two.id], media_ids: [a2.id, a1.id]});
    expect(res.status).toBe(201);
    const stored = await prisma.idea.findUniqueOrThrow({where: {id: res.body.data.id}, include: {labels: true}});
    expect(stored).toMatchObject({position: 1, ideaStageId: group.id, userId: user.id});
    expect(stored.labels).toHaveLength(2);
    expect(await mediaIdsOf(stored.id)).toEqual([a2.id, a1.id]);
    expect(await ownedIds(stored.id)).toEqual([a2.id, a1.id]);
    expect(await prisma.media.findUniqueOrThrow({where: {id: a1.id}})).toMatchObject({uploadToken: null, collection: 'default'});
    expect(await prisma.media.count({where: {workspaceId: workspace.id}})).toBe(2);
  });

  it('store works with only a title and rejects an empty idea', async () => {
    const {workspace, user} = await setup();
    expect((await call('post', workspace.id, user.id, 'ideas', {title: 'Just a title'})).status).toBe(201);
    expect((await prisma.idea.findFirstOrThrow({where: {title: 'Just a title'}})).position).toBe(0);
    for (const body of [{}, {title: ''}, {title: '  ', body: '', media_ids: []}]) {
      const res = await call('post', workspace.id, user.id, 'ideas', body);
      expect(res.status).toBe(422);
      expect(fieldsOf(res.body)).toEqual(['title']);
      expect(res.body.errors[0].message).toBe('Add a title, some text or media to save this idea.');
    }
  });

  it('store rejects a media id from another workspace', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const res = await call('post', workspace.id, user.id, 'ideas', {title: 'x', media_ids: [(await asset(other.id)).id]});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['media_ids.0']);
    expect(await prisma.idea.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('store copies a media row owned by a post and the post keeps its own', async () => {
    const {workspace, user} = await setup();
    const post = await rawPost(workspace.id, (await account(workspace.id)).id);
    const owned = await postOwnedMedia(workspace.id, post.id);
    const res = await call('post', workspace.id, user.id, 'ideas', {title: 'x', media_ids: [owned.id]});
    expect(res.status).toBe(201);
    const copy = await prisma.media.findFirstOrThrow({where: {ideaId: res.body.data.id}});
    expect(copy.id).not.toBe(owned.id);
    expect(copy.path).not.toBe(owned.path);
    expect((copy.meta as {copied_from: string}).copied_from).toBe(owned.id);
    expect(storage.copies).toContainEqual([owned.path, copy.path]);
    expect((await prisma.media.findUniqueOrThrow({where: {id: owned.id}})).postId).toBe(post.id);
  });

  it('store rejects a logo or avatar row of the workspace', async () => {
    const {workspace, user} = await setup();
    const loose = await prisma.media.create({data: {workspaceId: workspace.id, type: 'image', path: `plunk/${workspace.id}/logo.png`, originalFilename: 'logo.png', mimeType: 'image/png', size: BigInt(1)}});
    const res = await call('post', workspace.id, user.id, 'ideas', {title: 'x', media_ids: [loose.id]});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['media_ids.0']);
  });

  it('store rejects foreign and soft deleted labels', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const foreign = await label(other.id);
    const deleted = await label(workspace.id);
    await prisma.workspaceLabel.update({where: {id: deleted.id}, data: {deletedAt: new Date()}});
    for (const id of [foreign.id, deleted.id]) {
      const res = await call('post', workspace.id, user.id, 'ideas', {title: 'x', label_ids: [id]});
      expect(res.status).toBe(422);
      expect(fieldsOf(res.body)).toEqual(['label_ids.0']);
    }
  });

  it('store rejects a stage from another workspace', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const res = await call('post', workspace.id, user.id, 'ideas', {title: 'x', idea_stage_id: (await stage(other.id)).id});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['idea_stage_id']);
  });

  it('store rejects more media than the maximum', async () => {
    const {workspace, user} = await setup();
    const ids = await Promise.all(Array.from({length: IDEA_MAX_MEDIA + 1}, async () => (await asset(workspace.id)).id));
    const res = await call('post', workspace.id, user.id, 'ideas', {title: 'x', media_ids: ids});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['media_ids']);
  });

  it('update moves the idea to the end of the new stage and keeps media when absent', async () => {
    const {workspace, user} = await setup();
    const target = await stage(workspace.id);
    await idea(workspace.id, {ideaStageId: target.id, position: 0});
    await idea(workspace.id, {ideaStageId: target.id, position: 1});
    const kept = await asset(workspace.id);
    const subject = await ideaWithMedia(workspace.id, [kept]);
    const before = (await prisma.idea.findUniqueOrThrow({where: {id: subject.id}})).media;
    const res = await call('put', workspace.id, user.id, `ideas/${subject.id}`, {title: 'Renamed', idea_stage_id: target.id});
    expect(res.status).toBe(200);
    const after = await prisma.idea.findUniqueOrThrow({where: {id: subject.id}});
    expect(after).toMatchObject({title: 'Renamed', ideaStageId: target.id, position: 2});
    expect(after.media).toEqual(before);
  });

  it('update can replace labels and media', async () => {
    const {workspace, user} = await setup();
    const subject = await idea(workspace.id);
    const old = await label(workspace.id, 'Old');
    await prisma.ideaLabel.create({data: {ideaId: subject.id, labelId: old.id}});
    const next = await label(workspace.id, 'Next');
    const a = await asset(workspace.id);
    const res = await call('put', workspace.id, user.id, `ideas/${subject.id}`, {label_ids: [next.id], media_ids: [a.id]});
    expect(res.status).toBe(200);
    expect((await prisma.ideaLabel.findMany({where: {ideaId: subject.id}})).map(row => row.labelId)).toEqual([next.id]);
    expect(await mediaIdsOf(subject.id)).toEqual([a.id]);
    expect((await prisma.media.findUniqueOrThrow({where: {id: a.id}})).ideaId).toBe(subject.id);
  });

  it('update releasing an item deletes its row and, after commit, its file', async () => {
    const {workspace, user} = await setup();
    const kept = await asset(workspace.id);
    const released = await asset(workspace.id);
    const subject = await ideaWithMedia(workspace.id, [kept, released]);
    const releasedPath = (await prisma.media.findUniqueOrThrow({where: {id: released.id}})).path;
    expect((await call('put', workspace.id, user.id, `ideas/${subject.id}`, {media_ids: [kept.id]})).status).toBe(200);
    expect(await mediaIdsOf(subject.id)).toEqual([kept.id]);
    expect(await prisma.media.findUnique({where: {id: released.id}})).toBeNull();
    expect(storage.queued.flat()).toContain(releasedPath);
    expect(storage.queued.flat()).not.toContain(kept.path);
  });

  it('a failed update keeps the released item and its file', async () => {
    const {workspace} = await setup();
    const kept = await asset(workspace.id);
    const released = await asset(workspace.id);
    const subject = await ideaWithMedia(workspace.id, [kept, released]);
    storage.queued.length = 0;
    await expect(applyIdeaUpdate(subject.id, workspace.id, {media_ids: [kept.id], label_ids: [randomUUID()]})).rejects.toThrow();
    expect((await prisma.media.findUniqueOrThrow({where: {id: released.id}})).ideaId).toBe(subject.id);
    expect(storage.queued).toEqual([]);
  });

  it('update cannot leave the idea empty', async () => {
    const {workspace, user} = await setup();
    const subject = await idea(workspace.id, {title: 'Only', body: null});
    const res = await call('put', workspace.id, user.id, `ideas/${subject.id}`, {title: null});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['title']);
    expect((await prisma.idea.findUniqueOrThrow({where: {id: subject.id}})).title).toBe('Only');
  });

  it('duplicate inserts a copy right after the original with labels and media', async () => {
    const {workspace, user} = await setup();
    const group = await stage(workspace.id);
    const a = await idea(workspace.id, {ideaStageId: group.id, position: 0, title: 'a'});
    const original = await idea(workspace.id, {ideaStageId: group.id, position: 1, title: 'b'});
    const c = await idea(workspace.id, {ideaStageId: group.id, position: 2, title: 'c'});
    const tag = await label(workspace.id, 'Tag');
    await prisma.ideaLabel.create({data: {ideaId: original.id, labelId: tag.id}});
    const file = await asset(workspace.id);
    expect((await call('put', workspace.id, user.id, `ideas/${original.id}`, {media_ids: [file.id]})).status).toBe(200);
    const stored = (await prisma.idea.findUniqueOrThrow({where: {id: original.id}})).media as Array<Record<string, unknown>>;
    await prisma.idea.update({where: {id: original.id}, data: {media: [{...stored[0]!, meta: {...(stored[0]!.meta as object), alt_text: 'Alt'}}] as never}});
    const res = await call('post', workspace.id, user.id, `ideas/${original.id}/duplicate`);
    expect(res.status).toBe(201);
    const ordered = await prisma.idea.findMany({where: {ideaStageId: group.id}, orderBy: {position: 'asc'}, include: {labels: true}});
    expect(ordered.map(row => row.position)).toEqual([0, 1, 2, 3]);
    expect(ordered.map(row => row.id)).toEqual([a.id, original.id, res.body.data.id, c.id]);
    const copy = ordered[2]!;
    expect(copy).toMatchObject({title: 'b', userId: user.id});
    const copied = copy.media as Array<{id: string; path: string; meta: {alt_text: string}}>;
    expect(copied).toHaveLength(1);
    expect(copied[0]!.id).not.toBe(file.id);
    expect(copied[0]!.path).not.toBe(file.path);
    expect(copied[0]!.meta.alt_text).toBe('Alt');
    expect(await ownedIds(copy.id)).toEqual([copied[0]!.id]);
    expect(storage.copies.map(pair => pair[1])).toContain(copied[0]!.path);
    expect(await mediaIdsOf(original.id)).toEqual([file.id]);
    expect((await prisma.media.findUniqueOrThrow({where: {id: file.id}})).ideaId).toBe(original.id);
    expect(copy.labels.map(row => row.labelId)).toEqual([tag.id]);
  });

  it('bulk destroy deletes own ideas and ignores foreign ones', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const own = [await idea(workspace.id), await idea(workspace.id)];
    const foreign = await idea(other.id);
    const res = await call('delete', workspace.id, user.id, 'ideas', {idea_ids: [...own.map(row => row.id), foreign.id]});
    expect(res.status).toBe(200);
    expect(res.body.data.deleted).toBe(2);
    expect(await prisma.idea.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect(await prisma.idea.findUnique({where: {id: foreign.id}})).not.toBeNull();
  });

  it('bulk destroy takes at most 500 ids, each a distinct uuid', async () => {
    const {workspace, user} = await setup();
    const ids = Array.from({length: 501}, () => randomUUID());
    expect(fieldsOf((await call('delete', workspace.id, user.id, 'ideas', {idea_ids: ids})).body)).toEqual(['idea_ids']);
    const repeated = randomUUID();
    expect(fieldsOf((await call('delete', workspace.id, user.id, 'ideas', {idea_ids: [repeated, repeated]})).body)).toEqual(['idea_ids.1']);
    expect((await call('delete', workspace.id, user.id, 'ideas', {})).status).toBe(422);
    const many = await Promise.all(Array.from({length: 500}, () => idea(workspace.id)));
    const res = await call('delete', workspace.id, user.id, 'ideas', {idea_ids: many.map(row => row.id)});
    expect(res.body.data.deleted).toBe(500);
  });

  it('DeleteIdeas removes the ideas rows and files, scoped to the workspace', async () => {
    const {workspace, user} = await setup();
    const {workspace: other, user: stranger} = await setup();
    const file = await asset(workspace.id);
    const mine = await ideaWithMedia(workspace.id, [file]);
    const filePath = (await prisma.media.findUniqueOrThrow({where: {id: file.id}})).path;
    const theirs = await ideaWithMedia(other.id, [await asset(other.id)]);
    storage.queued.length = 0;
    expect((await call('delete', workspace.id, user.id, 'ideas', {idea_ids: [mine.id, theirs.id]})).body.data.deleted).toBe(1);
    expect(await prisma.media.findUnique({where: {id: file.id}})).toBeNull();
    expect(storage.queued.flat()).toEqual([filePath]);
    expect(await prisma.media.count({where: {ideaId: theirs.id}})).toBe(1);
    expect(stranger.id).toBeTruthy();
  });

  it('destroy deletes the idea', async () => {
    const {workspace, user} = await setup();
    const subject = await idea(workspace.id);
    expect((await call('delete', workspace.id, user.id, `ideas/${subject.id}`)).status).toBe(204);
    expect(await prisma.idea.findUnique({where: {id: subject.id}})).toBeNull();
  });

  it('a user outside the workspace is forbidden on every endpoint', async () => {
    const {workspace} = await setup();
    const {user: outsider} = await setup();
    const subject = await idea(workspace.id);
    const calls = [
      call('post', workspace.id, outsider.id, 'ideas', {title: 'x'}),
      call('put', workspace.id, outsider.id, `ideas/${subject.id}`, {title: 'x'}),
      call('delete', workspace.id, outsider.id, `ideas/${subject.id}`),
      call('delete', workspace.id, outsider.id, 'ideas', {idea_ids: [subject.id]}),
      call('post', workspace.id, outsider.id, `ideas/${subject.id}/duplicate`),
    ];
    for (const res of await Promise.all(calls)) expect(res.status).toBe(404);
    expect(await prisma.idea.findUnique({where: {id: subject.id}})).not.toBeNull();
  });

  it('another workspaces idea is not found', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const foreign = await idea(other.id, {title: 'Theirs'});
    expect((await call('put', workspace.id, user.id, `ideas/${foreign.id}`, {title: 'x'})).status).toBe(404);
    expect((await call('delete', workspace.id, user.id, `ideas/${foreign.id}`)).status).toBe(404);
    expect((await call('post', workspace.id, user.id, `ideas/${foreign.id}/duplicate`)).status).toBe(404);
    expect((await prisma.idea.findUniqueOrThrow({where: {id: foreign.id}})).title).toBe('Theirs');
  });

  it('update rejects a foreign label and a foreign media id', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const subject = await idea(workspace.id);
    const labelRes = await call('put', workspace.id, user.id, `ideas/${subject.id}`, {label_ids: [(await label(other.id)).id]});
    expect(fieldsOf(labelRes.body)).toEqual(['label_ids.0']);
    const mediaRes = await call('put', workspace.id, user.id, `ideas/${subject.id}`, {media_ids: [(await asset(other.id)).id]});
    expect(fieldsOf(mediaRes.body)).toEqual(['media_ids.0']);
  });

  it('a duplicated media id is rejected', async () => {
    const {workspace, user} = await setup();
    const a = await asset(workspace.id);
    const res = await call('post', workspace.id, user.id, 'ideas', {title: 'x', media_ids: [a.id, a.id]});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['media_ids.1']);
    expect(codesOf(res.body)).toEqual(['validation.distinct']);
  });

  it('update keeps accepting a stored media id whose row is gone and keeps it as stored', async () => {
    const {workspace, user} = await setup();
    const gone = await asset(workspace.id);
    const kept = await asset(workspace.id);
    const subject = await ideaWithMedia(workspace.id, [gone, kept]);
    const stored = (await prisma.idea.findUniqueOrThrow({where: {id: subject.id}})).media as Array<Record<string, unknown>>;
    await prisma.media.delete({where: {id: gone.id}});
    const res = await call('put', workspace.id, user.id, `ideas/${subject.id}`, {title: 'Renamed', media_ids: [gone.id, kept.id]});
    expect(res.status).toBe(200);
    const after = await prisma.idea.findUniqueOrThrow({where: {id: subject.id}});
    expect(after.title).toBe('Renamed');
    expect((after.media as Array<{id: string}>).map(item => item.id)).toEqual([gone.id, kept.id]);
    expect((after.media as Array<Record<string, unknown>>)[0]).toEqual(stored[0]);
    expect(await ownedIds(subject.id)).toEqual([kept.id]);
  });

  it('update still rejects a vanished media id that was not on the idea', async () => {
    const {workspace, user} = await setup();
    const gone = await asset(workspace.id);
    const subject = await idea(workspace.id, {title: 'x'});
    await prisma.media.delete({where: {id: gone.id}});
    const res = await call('put', workspace.id, user.id, `ideas/${subject.id}`, {media_ids: [gone.id]});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['media_ids.0']);
  });

  it('a media copy that fails while saving an idea reports the error on media_ids', async () => {
    const {workspace, user} = await setup();
    const post = await rawPost(workspace.id, (await account(workspace.id)).id);
    const owned = await postOwnedMedia(workspace.id, post.id);
    storage.failCopy = true;
    const created = await call('post', workspace.id, user.id, 'ideas', {title: 'x', media_ids: [owned.id]});
    expect(created.status).toBe(422);
    expect(fieldsOf(created.body)).toEqual(['media_ids.0']);
    expect(created.body.errors[0].message).toBe('This upload expired. Add the file again.');
    expect(await prisma.idea.count({where: {workspaceId: workspace.id}})).toBe(0);
    const subject = await idea(workspace.id, {title: 'x'});
    expect(fieldsOf((await call('put', workspace.id, user.id, `ideas/${subject.id}`, {media_ids: [owned.id]})).body)).toEqual(['media_ids.0']);
    storage.failCopy = false;
    const withMissing = await ideaWithMedia(workspace.id, [await asset(workspace.id)]);
    storage.failCopy = true;
    expect(fieldsOf((await call('post', workspace.id, user.id, `ideas/${withMissing.id}/duplicate`)).body)).toEqual(['media_ids.0']);
  });

  it('the body is capped at the assistant prompt limit', async () => {
    const {workspace, user} = await setup();
    const tooLong = await call('post', workspace.id, user.id, 'ideas', {body: 'a'.repeat(IDEA_BODY_MAX + 1)});
    expect(tooLong.status).toBe(422);
    expect(fieldsOf(tooLong.body)).toEqual(['body']);
    expect((await call('post', workspace.id, user.id, 'ideas', {body: 'a'.repeat(IDEA_BODY_MAX)})).status).toBe(201);
  });

  it('creating a post from an idea copies its media and the idea keeps its own', async () => {
    const {workspace, user} = await setup();
    const channel = await account(workspace.id);
    const one = await asset(workspace.id);
    const two = await asset(workspace.id);
    const created = await call('post', workspace.id, user.id, 'ideas', {title: 'Idea', media_ids: [one.id, two.id]});
    const stored = (await prisma.idea.findUniqueOrThrow({where: {id: created.body.data.id}})).media as never[];
    const [post] = await createPosts(workspace.id, user.id, {status: 'draft', content: 'From the idea', media: stored, destinations: [{social_account_id: channel.id, content_type: 'instagram_feed'}]});
    const copies = await prisma.media.findMany({where: {postId: post!.id}, orderBy: {order: 'asc'}});
    expect(copies.map(row => (row.meta as {copied_from: string}).copied_from)).toEqual([one.id, two.id]);
    expect(copies.map(row => row.path)).not.toContain(one.path);
    expect(await mediaIdsOf(created.body.data.id)).toEqual([one.id, two.id]);
    expect(await ownedIds(created.body.data.id)).toEqual([one.id, two.id]);
  });
});

// Decision D10: the idea points to the post or the e-mail campaign made from it.
describe('idea origin links', () => {
  it('links an idea to a post and to a campaign of the workspace and clears them', async () => {
    const {workspace, user} = await setup();
    const post = await rawPost(workspace.id, (await account(workspace.id)).id);
    const campaign = await prisma.campaign.create({data: {workspaceId: workspace.id, name: 'C', subject: 'S', body: 'B', from: 'a@b.co'}});
    const subject = await idea(workspace.id);
    const linked = await call('put', workspace.id, user.id, `ideas/${subject.id}/link`, {post_id: post.id, email_campaign_id: campaign.id});
    expect(linked.body.data).toMatchObject({postId: post.id, emailCampaignId: campaign.id});
    const kept = await call('put', workspace.id, user.id, `ideas/${subject.id}/link`, {post_id: null});
    expect(kept.body.data).toMatchObject({postId: null, emailCampaignId: campaign.id});
    await prisma.campaign.delete({where: {id: campaign.id}});
    expect((await prisma.idea.findUniqueOrThrow({where: {id: subject.id}})).emailCampaignId).toBeNull();
  });

  it('refuses a post or campaign of another workspace', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const foreignPost = await rawPost(other.id, (await account(other.id)).id);
    const foreignCampaign = await prisma.campaign.create({data: {workspaceId: other.id, name: 'C', subject: 'S', body: 'B', from: 'a@b.co'}});
    const subject = await idea(workspace.id);
    expect(fieldsOf((await call('put', workspace.id, user.id, `ideas/${subject.id}/link`, {post_id: foreignPost.id})).body)).toEqual(['post_id']);
    expect(fieldsOf((await call('put', workspace.id, user.id, `ideas/${subject.id}/link`, {email_campaign_id: foreignCampaign.id})).body)).toEqual(['email_campaign_id']);
  });
});

// Ported from TryPost: tests/Feature/Create/MoveIdeaTest.php.
describe('move an idea', () => {
  async function board() {
    const {workspace, user} = await setup();
    const [a, b, c] = [await stage(workspace.id, 0), await stage(workspace.id, 1), await stage(workspace.id, 2)];
    const [a1, a2, a3] = await Promise.all([0, 1, 2].map(position => idea(workspace.id, {ideaStageId: a.id, position})));
    const b1 = await idea(workspace.id, {ideaStageId: b.id, position: 0});
    const u1 = await idea(workspace.id, {position: 0});
    const snapshot = async () => Object.fromEntries((await prisma.idea.findMany({where: {workspaceId: workspace.id}})).map(row => [row.id, [row.ideaStageId, row.position]]));
    return {workspace, user, a, b, c, a1: a1!, a2: a2!, a3: a3!, b1, u1, snapshot};
  }
  const move = (ctx: {workspace: {id: string}; user: {id: string}}, id: string, body: unknown) => call('put', ctx.workspace.id, ctx.user.id, `ideas/${id}/move`, body);

  it('reorders within a column', async () => {
    const x = await board();
    expect((await move(x, x.a3.id, {idea_stage_id: x.a.id, idea_ids: [x.a3.id, x.a1.id, x.a2.id]})).status).toBe(204);
    expect(await column(x.workspace.id, x.a.id)).toEqual([x.a3.id, x.a1.id, x.a2.id]);
  });

  it('moves across columns and leaves the source in order', async () => {
    const x = await board();
    expect((await move(x, x.a2.id, {idea_stage_id: x.b.id, idea_ids: [x.b1.id, x.a2.id]})).status).toBe(204);
    expect(await prisma.idea.findUniqueOrThrow({where: {id: x.a2.id}})).toMatchObject({ideaStageId: x.b.id, position: 1});
    expect(await column(x.workspace.id, x.a.id)).toEqual([x.a1.id, x.a3.id]);
  });

  it('moves into an empty stage', async () => {
    const x = await board();
    await move(x, x.a1.id, {idea_stage_id: x.c.id, idea_ids: [x.a1.id]});
    expect(await prisma.idea.findUniqueOrThrow({where: {id: x.a1.id}})).toMatchObject({ideaStageId: x.c.id, position: 0});
  });

  it('moves into unassigned', async () => {
    const x = await board();
    await move(x, x.a1.id, {idea_stage_id: null, idea_ids: [x.a1.id, x.u1.id]});
    expect(await prisma.idea.findUniqueOrThrow({where: {id: x.a1.id}})).toMatchObject({ideaStageId: null, position: 0});
    expect((await prisma.idea.findUniqueOrThrow({where: {id: x.u1.id}})).position).toBe(1);
  });

  it('a stale column is rejected and changes nothing', async () => {
    const x = await board();
    const before = await x.snapshot();
    const missing = await move(x, x.a1.id, {idea_stage_id: x.b.id, idea_ids: [x.a1.id]});
    expect(missing.status).toBe(422);
    expect(fieldsOf(missing.body)).toEqual(['idea_ids']);
    const {workspace: other} = await setup();
    const foreign = await idea(other.id);
    expect(fieldsOf((await move(x, x.a1.id, {idea_stage_id: x.b.id, idea_ids: [x.b1.id, x.a1.id, foreign.id]})).body)).toEqual(['idea_ids']);
    expect(await x.snapshot()).toEqual(before);
  });

  it('a foreign stage is rejected and a foreign idea is forbidden', async () => {
    const x = await board();
    const {workspace: other} = await setup();
    const foreignStage = await stage(other.id);
    const res = await move(x, x.a1.id, {idea_stage_id: foreignStage.id, idea_ids: [x.a1.id]});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['idea_stage_id']);
    const foreignIdea = await idea(other.id);
    expect((await move(x, foreignIdea.id, {idea_stage_id: null, idea_ids: [foreignIdea.id]})).status).toBe(404);
  });

  it('a user outside the workspace cannot move an idea', async () => {
    const x = await board();
    const {user: outsider} = await setup();
    const res = await call('put', x.workspace.id, outsider.id, `ideas/${x.a1.id}/move`, {idea_stage_id: x.a.id, idea_ids: [x.a3.id, x.a1.id, x.a2.id]});
    expect(res.status).toBe(404);
    expect((await prisma.idea.findUniqueOrThrow({where: {id: x.a1.id}})).position).toBe(0);
  });

  it('placing after an idea keeps the unloaded rest of the column in order', async () => {
    const x = await board();
    const more = [];
    for (let n = 1; n <= 12; n += 1) more.push(await idea(x.workspace.id, {ideaStageId: x.b.id, position: n}));
    const columnBefore = [x.b1.id, ...more.map(row => row.id)];
    expect((await move(x, x.a2.id, {idea_stage_id: x.b.id, after_idea_id: more[1]!.id})).status).toBe(204);
    expect(await column(x.workspace.id, x.b.id)).toEqual([...columnBefore.slice(0, 3), x.a2.id, ...columnBefore.slice(3)]);
    expect((await prisma.idea.findMany({where: {ideaStageId: x.b.id}, orderBy: {position: 'asc'}})).map(row => row.position)).toEqual(Array.from({length: 14}, (_, i) => i));
    expect(await column(x.workspace.id, x.a.id)).toEqual([x.a1.id, x.a3.id]);
  });

  it('placing with no anchor puts the idea first, also within its own column', async () => {
    const x = await board();
    await move(x, x.a3.id, {idea_stage_id: x.a.id, after_idea_id: null});
    expect(await column(x.workspace.id, x.a.id)).toEqual([x.a3.id, x.a1.id, x.a2.id]);
    await move(x, x.a3.id, {idea_stage_id: x.a.id, after_idea_id: x.a2.id});
    expect(await column(x.workspace.id, x.a.id)).toEqual([x.a1.id, x.a2.id, x.a3.id]);
    await move(x, x.a1.id, {idea_stage_id: null, after_idea_id: null});
    expect(await column(x.workspace.id, null)).toEqual([x.a1.id, x.u1.id]);
  });

  it('an anchor outside the target column, another workspace or the idea itself is stale and changes nothing', async () => {
    const x = await board();
    const before = await x.snapshot();
    const {workspace: other} = await setup();
    const foreign = await idea(other.id);
    for (const anchor of [x.a3.id, foreign.id, x.a1.id, 'nope']) {
      const res = await move(x, x.a1.id, {idea_stage_id: x.b.id, after_idea_id: anchor});
      expect(res.status).toBe(422);
      expect(fieldsOf(res.body)).toEqual(['after_idea_id']);
    }
    expect(await x.snapshot()).toEqual(before);
  });

  it('placing after an idea refuses a foreign stage, a foreign idea and an outsider', async () => {
    const x = await board();
    const {workspace: other, user: outsider} = await setup();
    expect(fieldsOf((await move(x, x.a1.id, {idea_stage_id: (await stage(other.id)).id, after_idea_id: null})).body)).toEqual(['idea_stage_id']);
    expect((await move(x, (await idea(other.id)).id, {idea_stage_id: null, after_idea_id: null})).status).toBe(404);
    expect((await call('put', x.workspace.id, outsider.id, `ideas/${x.a1.id}/move`, {idea_stage_id: x.b.id, after_idea_id: null})).status).toBe(404);
    expect((await prisma.idea.findUniqueOrThrow({where: {id: x.a1.id}})).ideaStageId).toBe(x.a.id);
  });
});

// Ported from TryPost: tests/Feature/Create/IdeasPageTest.php. The Inertia props are the JSON of `GET create/ideas`; the infinite scroll is a keyset cursor.
describe('the ideas page', () => {
  const page = (workspaceId: string, userId: string, query: Record<string, unknown> = {}) => call('get', workspaceId, userId, 'ideas', undefined, query);
  const ids = (cards: Array<{id: string}>) => cards.map(card => card.id);

  it('a new workspace renders the board with its three default stages', async () => {
    const {workspace, user} = await setup();
    const {createDefaultIdeaStages} = await import('../../services/posts/IdeaStages.js');
    await createDefaultIdeaStages(workspace.id);
    const res = await page(workspace.id, user.id);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({view: 'board', unassignedCount: 0, hasData: false});
    expect(res.body.data.stages).toHaveLength(3);
  });

  it('visiting the page does not bring back deleted stages', async () => {
    const {workspace, user} = await setup();
    await prisma.ideaStage.deleteMany({where: {workspaceId: workspace.id}});
    expect((await page(workspace.id, user.id)).body.data.stages).toEqual([]);
    expect(await prisma.ideaStage.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('board lists every idea ordered by position within its stage with light cards', async () => {
    const {workspace, user} = await setup();
    const g1 = await stage(workspace.id, 0);
    const g2 = await stage(workspace.id, 1);
    const files = [await asset(workspace.id), await asset(workspace.id)];
    const u = await idea(workspace.id, {position: 0});
    const b = await idea(workspace.id, {ideaStageId: g2.id, position: 0});
    const a2 = await idea(workspace.id, {ideaStageId: g1.id, position: 1, body: 'x'.repeat(500)});
    const a1 = await idea(workspace.id, {ideaStageId: g1.id, position: 0});
    expect((await call('put', workspace.id, user.id, `ideas/${a2.id}`, {media_ids: files.map(file => file.id)})).status).toBe(200);
    const {data} = (await page(workspace.id, user.id)).body;
    expect(Object.keys(data.columns)).toEqual(['unassigned', g1.id, g2.id]);
    expect(ids(data.columns[g1.id].data)).toEqual([a1.id, a2.id]);
    expect(ids(data.columns[g2.id].data)).toEqual([b.id]);
    expect(ids(data.columns.unassigned.data)).toEqual([u.id]);
    const card = data.columns[g1.id].data[1];
    expect([...card.excerpt].length).toBeLessThanOrEqual(IDEA_EXCERPT_LENGTH);
    expect(card.cover.id).toBe(files[0]!.id);
    expect(card.mediaCount).toBe(2);
    expect(card).not.toHaveProperty('body');
    expect(card).not.toHaveProperty('position');
    expect(data.unassignedCount).toBe(1);
    expect(data.ideas).toBeUndefined();
  });

  it('gallery paginates newest first with the configured page size', async () => {
    const {workspace, user} = await setup();
    const rows = [];
    for (let n = 0; n < 26; n += 1) rows.push(await idea(workspace.id, {createdAt: new Date(Date.now() - (30 - n) * 60_000)}));
    const res = await page(workspace.id, user.id, {view: 'gallery'});
    expect(res.body.data.view).toBe('gallery');
    expect(res.body.data.columns).toBeUndefined();
    expect(res.body.data.ideas.data).toHaveLength(25);
    expect(res.body.data.ideas.data[0].id).toBe(rows[25]!.id);
    expect(res.body.data.ideas.nextCursor).toEqual(expect.any(String));
    const next = await call('get', workspace.id, user.id, 'idea-columns/unassigned', undefined, {cursor: 'garbage'});
    expect(next.status).toBe(400);
  });

  it('label, untagged and stage filters', async () => {
    const {workspace, user} = await setup();
    const tag = await label(workspace.id, 'Tag');
    const group = await stage(workspace.id);
    const tagged = await idea(workspace.id);
    await prisma.ideaLabel.create({data: {ideaId: tagged.id, labelId: tag.id}});
    const other = await idea(workspace.id);
    await prisma.ideaLabel.create({data: {ideaId: other.id, labelId: (await label(workspace.id, 'Other')).id}});
    const bare = await idea(workspace.id, {ideaStageId: group.id});
    const boardIds = async (query: Record<string, unknown>) => Object.values((await page(workspace.id, user.id, query)).body.data.columns as Record<string, {data: Array<{id: string}>}>).flatMap(col => ids(col.data)).sort();
    expect(await boardIds({labels: [tag.id]})).toEqual([tagged.id]);
    expect(await boardIds({untagged: 1})).toEqual([bare.id]);
    expect(await boardIds({labels: [tag.id], untagged: 1})).toEqual([tagged.id, bare.id].sort());
    expect(await boardIds({labels: ['not-a-uuid']})).toHaveLength(3);
    const gallery = await page(workspace.id, user.id, {view: 'gallery', stages: [group.id]});
    expect(ids(gallery.body.data.ideas.data)).toEqual([bare.id]);
  });

  it('column counts follow the label filter', async () => {
    const {workspace, user} = await setup();
    const tag = await label(workspace.id, 'Tag');
    const group = await stage(workspace.id);
    await idea(workspace.id);
    const tagged = await idea(workspace.id, {ideaStageId: group.id});
    await prisma.ideaLabel.create({data: {ideaId: tagged.id, labelId: tag.id}});
    await idea(workspace.id, {ideaStageId: group.id});
    const filtered = (await page(workspace.id, user.id, {labels: [tag.id]})).body.data;
    expect(filtered.unassignedCount).toBe(0);
    expect(filtered.stages[0].ideasCount).toBe(1);
    const all = (await page(workspace.id, user.id)).body.data;
    expect(all.unassignedCount).toBe(1);
    expect(all.stages[0].ideasCount).toBe(2);
  });

  it('show carries the full idea', async () => {
    const {workspace, user} = await setup();
    const file = await asset(workspace.id);
    const tag = await label(workspace.id, 'Tag');
    const subject = await idea(workspace.id, {body: 'y'.repeat(500)});
    await call('put', workspace.id, user.id, `ideas/${subject.id}`, {media_ids: [file.id], label_ids: [tag.id]});
    const res = await call('get', workspace.id, user.id, `ideas/${subject.id}`);
    expect(res.body.data).toMatchObject({id: subject.id, body: 'y'.repeat(500), labelIds: [tag.id], labels: [{id: tag.id, name: 'Tag'}]});
    expect(res.body.data.media).toHaveLength(1);
    expect(res.body.data.media[0].id).toBe(file.id);
  });

  it('a foreign idea is not found and a user outside the workspace is forbidden', async () => {
    const {workspace, user} = await setup();
    const {workspace: other, user: outsider} = await setup();
    expect((await call('get', workspace.id, user.id, `ideas/${(await idea(other.id)).id}`)).status).toBe(404);
    expect((await call('get', workspace.id, user.id, 'ideas/not-an-id')).status).toBe(404);
    expect((await page(workspace.id, outsider.id)).status).toBe(404);
  });

  it('the gallery stage filter can include ideas without a stage', async () => {
    const {workspace, user} = await setup();
    const one = await stage(workspace.id);
    const two = await stage(workspace.id);
    const loose = await idea(workspace.id);
    const staged = await idea(workspace.id, {ideaStageId: one.id});
    await idea(workspace.id, {ideaStageId: two.id});
    const gallery = async (query: Record<string, unknown>) => ids((await page(workspace.id, user.id, {view: 'gallery', ...query})).body.data.ideas.data).sort();
    expect(await gallery({unassigned: 1})).toEqual([loose.id]);
    expect(await gallery({unassigned: 1, stages: [one.id]})).toEqual([loose.id, staged.id].sort());
    expect(await gallery({})).toHaveLength(3);
    expect((await page(workspace.id, user.id, {view: 'gallery', unassigned: 1})).body.data.filters.unassigned).toBe(true);
    expect(Object.values((await page(workspace.id, user.id, {unassigned: 1})).body.data.columns as Record<string, {data: unknown[]}>).flatMap(col => col.data)).toHaveLength(3);
  });

  it('board query selects card columns only and cuts the body to the excerpt length in SQL', async () => {
    const {workspace, user} = await setup();
    await idea(workspace.id, {body: 'é'.repeat(5000)});
    const card = (await page(workspace.id, user.id)).body.data.columns.unassigned.data[0];
    expect(card.excerpt).toBe('é'.repeat(IDEA_EXCERPT_LENGTH));
    const source = (await import('node:fs')).readFileSync(new URL('../../services/ideas/IdeaRecords.ts', import.meta.url), 'utf8');
    expect(source).toContain('LEFT("body"');
    expect(source).not.toMatch(/SELECT \*/);
  });

  it('hasData reflects the workspace, not the filters', async () => {
    const {workspace, user} = await setup();
    expect((await page(workspace.id, user.id, {view: 'gallery'})).body.data.hasData).toBe(false);
    await idea(workspace.id);
    const res = await page(workspace.id, user.id, {view: 'gallery', untagged: 0, labels: [randomUUID()]});
    expect(res.body.data.hasData).toBe(true);
    expect(res.body.data.ideas.data).toHaveLength(0);
  });

  it('every board column loads its first page of ten ideas with its own cursor', async () => {
    const {workspace, user} = await setup();
    const group = await stage(workspace.id);
    const staged = [];
    for (let n = 0; n < IDEA_BOARD_PAGE_SIZE + 2; n += 1) staged.push(await idea(workspace.id, {ideaStageId: group.id, position: n}));
    const loose = [await idea(workspace.id, {position: 0}), await idea(workspace.id, {position: 1}), await idea(workspace.id, {position: 2})];
    const {data} = (await page(workspace.id, user.id)).body;
    expect(Object.keys(data.columns)).toEqual(['unassigned', group.id]);
    expect(ids(data.columns[group.id].data)).toEqual(staged.slice(0, IDEA_BOARD_PAGE_SIZE).map(row => row.id));
    expect(ids(data.columns.unassigned.data)).toEqual(loose.map(row => row.id));
    expect(data.columns[group.id].nextCursor).toEqual(expect.any(String));
    expect(data.columns.unassigned.nextCursor).toBeNull();
    expect(data.stages[0].ideasCount).toBe(IDEA_BOARD_PAGE_SIZE + 2);
    expect(data.unassignedCount).toBe(3);
  });

  it('scrolling a column loads its next page without touching the other columns', async () => {
    const {workspace, user} = await setup();
    const group = await stage(workspace.id);
    const staged = [];
    for (let n = 0; n < IDEA_BOARD_PAGE_SIZE + 2; n += 1) staged.push(await idea(workspace.id, {ideaStageId: group.id, position: n}));
    await idea(workspace.id);
    const firstPage = (await page(workspace.id, user.id)).body.data.columns[group.id];
    const next = await call('get', workspace.id, user.id, `idea-columns/${group.id}`, undefined, {cursor: firstPage.nextCursor});
    expect(ids(next.body.data.data)).toEqual(staged.slice(IDEA_BOARD_PAGE_SIZE).map(row => row.id));
    expect(next.body.data.nextCursor).toBeNull();
  });

  it('a label filter reload resets every column to its first page', async () => {
    const {workspace, user} = await setup();
    const tag = await label(workspace.id, 'Tag');
    const group = await stage(workspace.id);
    const tagged = [];
    for (let n = 1; n <= IDEA_BOARD_PAGE_SIZE + 1; n += 1) {
      const row = await idea(workspace.id, {ideaStageId: group.id, position: n});
      await prisma.ideaLabel.create({data: {ideaId: row.id, labelId: tag.id}});
      tagged.push(row);
    }
    await idea(workspace.id, {ideaStageId: group.id, position: 0});
    const res = (await page(workspace.id, user.id, {labels: [tag.id]})).body.data;
    expect(ids(res.columns[group.id].data)).toEqual(tagged.slice(0, IDEA_BOARD_PAGE_SIZE).map(row => row.id));
    expect(res.columns[group.id].nextCursor).toEqual(expect.any(String));
    expect(res.stages[0].ideasCount).toBe(IDEA_BOARD_PAGE_SIZE + 1);
  });

  it("board columns never show another workspace's ideas", async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const group = await stage(workspace.id);
    await idea(other.id, {ideaStageId: group.id});
    await idea(other.id);
    const own = await idea(workspace.id, {ideaStageId: group.id});
    const {columns} = (await page(workspace.id, user.id)).body.data;
    expect(Object.values(columns as Record<string, {data: Array<{id: string}>}>).flatMap(col => ids(col.data))).toEqual([own.id]);
    expect((await call('get', workspace.id, user.id, `idea-columns/${(await stage(other.id)).id}`)).status).toBe(404);
  });
});

// Ported from TryPost: tests/Feature/Models/IdeaModelTest.php (the model behaviours that live in the database or the API here).
describe('the idea model', () => {
  it('soft-deleted labels drop out of an idea', async () => {
    const {workspace, user} = await setup();
    const keep = await label(workspace.id, 'Keep');
    const drop = await label(workspace.id, 'Drop');
    const subject = await idea(workspace.id);
    await prisma.ideaLabel.createMany({data: [{ideaId: subject.id, labelId: keep.id}, {ideaId: subject.id, labelId: drop.id}]});
    await prisma.workspaceLabel.update({where: {id: drop.id}, data: {deletedAt: new Date()}});
    expect((await call('get', workspace.id, user.id, `ideas/${subject.id}`)).body.data.labelIds).toEqual([keep.id]);
  });

  it('deleting a stage unassigns its ideas at the database level', async () => {
    const {workspace} = await setup();
    const group = await stage(workspace.id);
    const subject = await idea(workspace.id, {ideaStageId: group.id});
    await prisma.ideaStage.delete({where: {id: group.id}});
    expect((await prisma.idea.findUniqueOrThrow({where: {id: subject.id}})).ideaStageId).toBeNull();
  });

  it('deleting the workspace cascades ideas, stages and pivot rows', async () => {
    const {workspace} = await setup();
    const group = await stage(workspace.id);
    const subject = await idea(workspace.id, {ideaStageId: group.id});
    const tag = await label(workspace.id, 'Tag');
    await prisma.ideaLabel.create({data: {ideaId: subject.id, labelId: tag.id}});
    await prisma.workspace.delete({where: {id: workspace.id}});
    expect(await prisma.idea.count({where: {id: subject.id}})).toBe(0);
    expect(await prisma.ideaStage.count({where: {id: group.id}})).toBe(0);
    expect(await prisma.ideaLabel.count({where: {ideaId: subject.id}})).toBe(0);
  });

  it('media round-trips as the stored item arrays', async () => {
    const {workspace, user} = await setup();
    const file = await asset(workspace.id);
    const subject = await idea(workspace.id);
    await call('put', workspace.id, user.id, `ideas/${subject.id}`, {media_ids: [file.id]});
    const item = (await call('get', workspace.id, user.id, `ideas/${subject.id}`)).body.data.media[0];
    expect(item).toMatchObject({id: file.id, path: expect.any(String), url: expect.stringContaining(file.path), type: 'image', mime_type: 'image/jpeg', original_filename: 'file.jpg'});
    expect(first).toBeDefined();
  });
});

// Ported from TryPost: tests/Feature/Create/IdeasAiFlowTest.php (the board half; the generator is in IdeasAi.test.ts).
describe('the ideas board by role and workspace', () => {
  it.each(['OWNER', 'ADMIN', 'MEMBER'] as const)('every member flavour runs the whole ideas board: %s', async role => {
    const {workspace, user} = await setup(role);
    const created = await call('post', workspace.id, user.id, 'idea-stages', {name: 'Backlog'});
    expect(created.status).toBe(201);
    const made = await call('post', workspace.id, user.id, 'ideas', {title: 'Idea', idea_stage_id: created.body.data.id});
    expect(made.status).toBe(201);
    expect((await call('get', workspace.id, user.id, 'ideas')).status).toBe(200);
    expect((await call('put', workspace.id, user.id, `ideas/${made.body.data.id}/move`, {idea_stage_id: null, after_idea_id: null})).status).toBe(204);
    expect((await call('post', workspace.id, user.id, `ideas/${made.body.data.id}/duplicate`)).status).toBe(201);
    expect((await call('delete', workspace.id, user.id, `idea-stages/${created.body.data.id}`)).status).toBe(204);
    expect((await call('delete', workspace.id, user.id, 'ideas', {idea_ids: [made.body.data.id]})).body.data.deleted).toBe(1);
  });

  it('a user outside the workspace cannot open or change the board', async () => {
    const {workspace} = await setup();
    const {user: outsider} = await setup();
    const group = await stage(workspace.id);
    const subject = await idea(workspace.id);
    for (const res of await Promise.all([
      call('get', workspace.id, outsider.id, 'ideas'),
      call('get', workspace.id, outsider.id, `ideas/${subject.id}`),
      call('get', workspace.id, outsider.id, `idea-columns/${group.id}`),
      call('post', workspace.id, outsider.id, 'idea-stages', {name: 'X'}),
      call('put', workspace.id, outsider.id, `ideas/${subject.id}/move`, {idea_stage_id: null, after_idea_id: null}),
    ])) expect(res.status).toBe(404);
  });

  it('an idea of another workspace the user belongs to is not reachable from the current one', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    await prisma.membership.create({data: {userId: user.id, workspaceId: other.id, role: 'MEMBER'}});
    const theirs = await idea(other.id, {title: 'Theirs'});
    const theirStage = await stage(other.id);
    expect((await call('get', workspace.id, user.id, `ideas/${theirs.id}`)).status).toBe(404);
    expect((await call('put', workspace.id, user.id, `ideas/${theirs.id}`, {title: 'x'})).status).toBe(404);
    expect((await call('put', workspace.id, user.id, `idea-stages/${theirStage.id}`, {name: 'x'})).status).toBe(404);
    expect((await call('get', workspace.id, user.id, `idea-columns/${theirStage.id}`)).status).toBe(404);
    expect((await call('get', other.id, user.id, `ideas/${theirs.id}`)).body.data.title).toBe('Theirs');
  });
});
