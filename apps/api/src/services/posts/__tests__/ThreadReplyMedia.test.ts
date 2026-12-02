import {randomUUID} from 'node:crypto';

import request from 'supertest';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {jwt} from '../../../middleware/auth.js';
import {account, buildApp, codesOf, fieldsOf, prisma, resetStorage, setup, storage, upload} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {setPublishDispatcher} = await import('../PublishDispatch.js');
const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const send = (method: 'post' | 'put' | 'delete', path: string, userId: string, body?: Record<string, unknown>) => request(app)[method](path).set('Cookie', cookie(userId)).send(body);

const threads = (workspaceId: string) => account(workspaceId, {platform: 'THREADS', platformUserId: `th-${randomUUID()}`, username: 'threadsone', scopes: ['threads_basic', 'threads_content_publish', 'threads_manage_replies']});
const draft = (workspaceId: string, userId: string, accountId: string, meta: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  send('post', `/workspaces/${workspaceId}/posts`, userId, {status: 'draft', content: 'Root', destinations: [{social_account_id: accountId, content_type: 'threads_post', meta}], ...extra});
const future = () => new Date(Date.now() + 86_400_000).toISOString();
// Threads is not live until stage 5's last step, so a scheduled save also reports that; the reply rules are what these cases read.
const scheduled = (workspaceId: string, userId: string, accountId: string, meta: Record<string, unknown>) =>
  send('post', `/workspaces/${workspaceId}/posts`, userId, {status: 'scheduled', scheduled_at: future(), content: 'Root', destinations: [{social_account_id: accountId, content_type: 'threads_post', meta}]});
const replyRows = (postId: string) => prisma.media.findMany({where: {postId, collection: 'thread_reply'}, orderBy: {order: 'asc'}});

beforeEach(() => {
  resetStorage();
  setPublishDispatcher(() => undefined);
});

// Ported from TryPost: tests/Feature/ThreadReplyMediaTest.php (the Plunk media model: rows owned by the post, in their own collection).
describe('the media of a thread reply', () => {
  it('is owned by the post and apart from the root media', async () => {
    const {user, workspace} = await setup();
    const channel = await threads(workspace.id);
    const root = (await upload(workspace.id)).item;
    const reply = await upload(workspace.id);
    const response = await draft(workspace.id, user.id, channel.id, {thread_replies: [{text: 'Look', media: [reply.item]}]}, {media: [root]});
    expect(response.status).toBe(201);
    const postId = response.body.data[0].id;
    const rows = await replyRows(postId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(reply.row.id);
    expect(rows[0]!.uploadToken).toBeNull();
    const stored = await prisma.post.findUniqueOrThrow({where: {id: postId}});
    expect((stored.media as Array<{id: string}>).map(item => item.id)).not.toContain(reply.row.id);
    expect((stored.meta as {thread_replies: Array<{media: Array<{id: string; url: string}>}>}).thread_replies[0]!.media[0]).toMatchObject({id: reply.row.id, url: `${storage.base}/${reply.row.path}`});
  });

  it('accepts a reply that has only media and refuses an empty one', async () => {
    const {user, workspace} = await setup();
    const channel = await threads(workspace.id);
    const reply = await upload(workspace.id);
    expect((await draft(workspace.id, user.id, channel.id, {thread_replies: [{text: '', media: [reply.item]}]})).status).toBe(201);
    const empty = await scheduled(workspace.id, user.id, channel.id, {thread_replies: [{text: '', media: []}]});
    expect(fieldsOf(empty.body)).toContain('destinations.0.meta.thread_replies.0');
    const mediaOnly = await scheduled(workspace.id, user.id, channel.id, {thread_replies: [{text: '', media: [(await upload(workspace.id)).item]}]});
    expect(fieldsOf(mediaOnly.body)).not.toContain('destinations.0.meta.thread_replies.0');
  });

  it('takes the media rules of a post on its network: no more than ten items', async () => {
    const {user, workspace} = await setup();
    const channel = await threads(workspace.id);
    const items = await Promise.all(Array.from({length: 11}, () => upload(workspace.id)));
    const response = await scheduled(workspace.id, user.id, channel.id, {thread_replies: [{text: 'Too many', media: items.map(file => file.item)}]});
    expect(response.status).toBe(422);
    expect(fieldsOf(response.body)).toContain('destinations.0.meta.thread_replies.0.media');
  });

  it('fails on that reply item when an edit names a media that no longer exists', async () => {
    const {user, workspace} = await setup();
    const channel = await threads(workspace.id);
    const reply = await upload(workspace.id);
    const created = await draft(workspace.id, user.id, channel.id, {thread_replies: [{text: 'Look', media: [reply.item]}]});
    await prisma.media.delete({where: {id: reply.row.id}});
    const edited = await send('put', `/workspaces/${workspace.id}/posts/${created.body.data[0].id}`, user.id, {meta: {thread_replies: [{text: 'Look', media: [reply.item]}]}});
    expect(edited.status).toBe(422);
    // A single post reports it under its own meta (no `destinations.0.` in front).
    expect(fieldsOf(edited.body)).toContain('meta.thread_replies.0.media.0.id');
  });

  it('fails on that destination reply in a batch', async () => {
    const {user, workspace} = await setup();
    const channel = await threads(workspace.id);
    const other = await threads(workspace.id);
    const gone = await upload(workspace.id);
    await prisma.media.delete({where: {id: gone.row.id}});
    const response = await send('post', `/workspaces/${workspace.id}/posts`, user.id, {
      status: 'draft',
      content: 'Root',
      destinations: [
        {social_account_id: channel.id, content_type: 'threads_post', meta: {}},
        {social_account_id: other.id, content_type: 'threads_post', meta: {thread_replies: [{text: 'Look', media: [gone.item]}]}},
      ],
    });
    expect(response.status).toBe(422);
    expect(fieldsOf(response.body)).toContain('destinations.1.meta.thread_replies.0.media.0.id');
    expect(codesOf(response.body)).toContain('posts.errors.media_expired');
    expect(await prisma.post.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('deletes its row when it is removed from the reply, and survives a change to the root media', async () => {
    const {user, workspace} = await setup();
    const channel = await threads(workspace.id);
    const reply = await upload(workspace.id);
    const created = await draft(workspace.id, user.id, channel.id, {thread_replies: [{text: 'Look', media: [reply.item]}]});
    const postId = created.body.data[0].id as string;
    const root = (await upload(workspace.id)).item;
    const appended = await send('put', `/workspaces/${workspace.id}/posts/${postId}`, user.id, {media: [root]});
    expect(appended.status).toBe(200);
    expect(await replyRows(postId)).toHaveLength(1);

    const removed = await send('put', `/workspaces/${workspace.id}/posts/${postId}`, user.id, {meta: {thread_replies: [{text: 'Look', media: []}]}});
    expect(removed.status).toBe(200);
    expect(await replyRows(postId)).toHaveLength(0);
    expect(storage.queued.flat()).toContain(reply.row.path);
  });

  it('is copied by a duplicate and deleted with the post', async () => {
    const {user, workspace} = await setup();
    const channel = await threads(workspace.id);
    const reply = await upload(workspace.id);
    const created = await draft(workspace.id, user.id, channel.id, {thread_replies: [{text: 'Look', media: [reply.item]}]});
    const postId = created.body.data[0].id as string;
    const copied = await send('post', `/workspaces/${workspace.id}/posts/${postId}/duplicate`, user.id);
    expect(copied.status).toBe(201);
    const copyId = (copied.body.data.id ?? copied.body.data[0]?.id) as string;
    const copyRows = await replyRows(copyId);
    expect(copyRows).toHaveLength(1);
    expect(copyRows[0]!.id).not.toBe(reply.row.id);
    expect(storage.copies.some(([from]) => from === reply.row.path)).toBe(true);

    expect((await send('delete', `/workspaces/${workspace.id}/posts/${postId}`, user.id)).status).toBe(204);
    expect(await replyRows(postId)).toHaveLength(0);
    expect(await replyRows(copyId)).toHaveLength(1);
  });
});
