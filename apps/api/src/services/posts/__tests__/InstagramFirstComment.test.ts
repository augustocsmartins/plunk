import request from 'supertest';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {jwt} from '../../../middleware/auth.js';
import {account, buildApp, codesOf, fieldsOf, prisma, resetStorage, setup, upload} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {setPublishDispatcher} = await import('../PublishDispatch.js');
const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const future = () => new Date(Date.now() + 86_400_000).toISOString();

const LOGINS = {
  INSTAGRAM: {publish: ['instagram_business_basic', 'instagram_business_content_publish'], comment: 'instagram_business_manage_comments'},
  UNIFIED: {publish: ['instagram_basic', 'pages_read_engagement', 'instagram_content_publish'], comment: 'instagram_manage_comments'},
} as const;

const send = (method: 'post' | 'put', path: string, userId: string, body: Record<string, unknown>) => request(app)[method](path).set('Cookie', cookie(userId)).send(body);

async function schedule(workspaceId: string, userId: string, accountId: string, contentType: string, meta: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const options = contentType === 'instagram_reel' ? {type: 'video' as const, meta: {width: 1080, height: 1920, duration: 20}} : contentType === 'instagram_story' ? {meta: {width: 1080, height: 1920}} : {};
  const file = (await upload(workspaceId, options)).item;
  return send('post', `/workspaces/${workspaceId}/posts`, userId, {
    status: 'scheduled',
    scheduled_at: future(),
    content: 'Caption',
    media: [file],
    destinations: [{social_account_id: accountId, content_type: contentType, meta}],
    ...extra,
  });
}

beforeEach(() => {
  resetStorage();
  setPublishDispatcher(() => undefined);
});

// Ported from TryPost: tests/Feature/Parity/InstagramFirstCommentParityTest.php (the web surface; API/MCP are stage 6).
describe('first comment', () => {
  const comment = {text: 'More details in the bio', media: []};

  describe.each(Object.entries(LOGINS))('on an account connected with %s', (login, grants) => {
    it.each(['instagram_feed', 'instagram_reel'])('can be saved as a draft before a reconnect and then scheduled (%s)', async type => {
      const {user, workspace} = await setup();
      const ig = await account(workspace.id, {metaLogin: login, scopes: [...grants.publish]});
      const draft = await send('post', `/workspaces/${workspace.id}/posts`, user.id, {status: 'draft', content: 'Draft', destinations: [{social_account_id: ig.id, content_type: type, meta: {thread_replies: [comment]}}]});
      expect(draft.status).toBe(201);
      expect((await prisma.post.findUniqueOrThrow({where: {id: draft.body.data[0].id}})).meta).toMatchObject({thread_replies: [comment]});

      const refused = await schedule(workspace.id, user.id, ig.id, type, {thread_replies: [comment]});
      expect(refused.status).toBe(422);
      expect(fieldsOf(refused.body)).toContain('destinations.0.meta.thread_replies');
      expect(codesOf(refused.body)).toContain('reconnect.thread_replies');
      expect(await prisma.post.count({where: {workspaceId: workspace.id, status: 'scheduled'}})).toBe(0);

      await prisma.socialAccount.update({where: {id: ig.id}, data: {scopes: [...grants.publish, grants.comment]}});
      const scheduled = await schedule(workspace.id, user.id, ig.id, type, {thread_replies: [comment]});
      expect(scheduled.status).toBe(201);
      expect(scheduled.body.data[0]).toMatchObject({status: 'scheduled', contentType: type});
      expect(scheduled.body.data[0].meta).toMatchObject({thread_replies: [comment]});
    });

    it('reports the story format restriction before the missing comment grant', async () => {
      const {user, workspace} = await setup();
      const ig = await account(workspace.id, {metaLogin: login, scopes: [...grants.publish]});
      const res = await schedule(workspace.id, user.id, ig.id, 'instagram_story', {thread_replies: [{text: 'A first comment'}]});
      expect(res.status).toBe(422);
      expect(codesOf(res.body)).toContain('posts.form.thread.instagram_story');
      expect(codesOf(res.body)).not.toContain('reconnect.thread_replies');
      expect(fieldsOf(res.body)).toContain('destinations.0.meta.thread_replies');
    });
  });

  it.each([
    ['a second comment', [{text: 'First', media: []}, {text: 'Second', media: []}], 'destinations.0.meta.thread_replies', 'posts.form.thread.too_many'],
    ['a comment with media', [{text: 'With a photo', media: [{id: 'x', path: 'p', url: 'u'}]}], 'destinations.0.meta.thread_replies.0.media', 'posts.form.warnings.max_files_exceeded'],
    ['a comment over 2,200 characters', [{text: 'a'.repeat(2201), media: []}], 'destinations.0.meta.thread_replies.0', 'posts.form.thread.comment_too_long'],
    ['an empty comment', [{text: '<p> </p>', media: []}], 'destinations.0.meta.thread_replies.0', 'posts.form.thread.comment_empty'],
  ])('refuses %s', async (_name, replies, field, code) => {
    const {user, workspace} = await setup();
    const ig = await account(workspace.id, {scopes: [...LOGINS.INSTAGRAM.publish, LOGINS.INSTAGRAM.comment]});
    const res = await schedule(workspace.id, user.id, ig.id, 'instagram_feed', {thread_replies: replies});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toContain(field);
    expect(codesOf(res.body)).toContain(code);
    expect(await prisma.post.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('accepts exactly 2,200 characters', async () => {
    const {user, workspace} = await setup();
    const ig = await account(workspace.id, {scopes: [...LOGINS.INSTAGRAM.publish, LOGINS.INSTAGRAM.comment]});
    const res = await schedule(workspace.id, user.id, ig.id, 'instagram_feed', {thread_replies: [{text: 'a'.repeat(2200), media: []}]});
    expect(res.status).toBe(201);
  });

  it('stores no post as an instagram comment', async () => {
    const {user, workspace} = await setup();
    const ig = await account(workspace.id, {scopes: [...LOGINS.INSTAGRAM.publish, LOGINS.INSTAGRAM.comment]});
    for (const status of ['draft', 'scheduled']) {
      const res = await send('post', `/workspaces/${workspace.id}/posts`, user.id, {status, content: 'A comment', ...(status === 'scheduled' ? {scheduled_at: future()} : {}), destinations: [{social_account_id: ig.id, content_type: 'instagram_comment'}]});
      expect(res.status).toBe(422);
      expect(fieldsOf(res.body)).toContain('destinations.0.content_type');
    }
    expect(await prisma.post.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('the story restriction also holds when an existing post is changed into a story', async () => {
    const {user, workspace} = await setup();
    const ig = await account(workspace.id, {scopes: [...LOGINS.INSTAGRAM.publish, LOGINS.INSTAGRAM.comment]});
    const draft = await send('post', `/workspaces/${workspace.id}/posts`, user.id, {status: 'draft', content: 'x', destinations: [{social_account_id: ig.id, content_type: 'instagram_feed', meta: {thread_replies: [comment]}}]});
    const file = (await upload(workspace.id, {meta: {width: 1080, height: 1920}})).item;
    const res = await send('put', `/workspaces/${workspace.id}/posts/${draft.body.data[0].id}`, user.id, {status: 'scheduled', scheduled_at: future(), content_type: 'instagram_story', media: [file]});
    expect(res.status).toBe(422);
    expect(codesOf(res.body)).toContain('posts.form.thread.instagram_story');
    expect((await prisma.post.findUniqueOrThrow({where: {id: draft.body.data[0].id}})).status).toBe('draft');
  });
});
