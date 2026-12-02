import request from 'supertest';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {jwt} from '../../../middleware/auth.js';
import {account, buildApp, codesOf, fieldsOf, prisma, resetStorage, setup} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {setPublishDispatcher} = await import('../PublishDispatch.js');
const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const send = (method: 'post' | 'put' | 'get', path: string, userId: string, body?: Record<string, unknown>) => {
  const call = request(app)[method](path).set('Cookie', cookie(userId));
  return body === undefined ? call : call.send(body);
};

/** Every setting each network keeps, in the shape the composer sends it. */
const SETTINGS: Array<{platform: string; contentType: string; meta: Record<string, unknown>}> = [
  {platform: 'INSTAGRAM', contentType: 'instagram_feed', meta: {is_ai_generated: true, collaborators: ['alice', 'bob'], thread_replies: [{text: 'First comment', media: []}]}},
  {platform: 'FACEBOOK', contentType: 'facebook_post', meta: {link_preview: false}},
  {platform: 'THREADS', contentType: 'threads_post', meta: {topic_tag: 'cats', thread_replies: [{text: '2/', media: []}, {text: 'Which?', media: [], poll: {options: ['a', 'b']}}]}},
  {platform: 'THREADS', contentType: 'threads_poll', meta: {poll: {options: ['Yes', 'No']}}},
  {platform: 'TIKTOK', contentType: 'tiktok_video', meta: {privacy_level: 'PUBLIC_TO_EVERYONE', allow_comments: true, allow_duet: false, allow_stitch: false, is_aigc: true, disclose: true, brand_content_toggle: true, brand_organic_toggle: false, auto_add_music: false}},
  {platform: 'YOUTUBE', contentType: 'youtube_video', meta: {title: 'A title', description: 'About it', category_id: '27', privacy_status: 'unlisted', license: 'creativeCommon', notify_subscribers: false, embeddable: true, made_for_kids: false, is_ai_generated: true}},
  {platform: 'PINTEREST', contentType: 'pinterest_pin', meta: {board_id: '123', title: 'Pin', link: 'https://example.com/a'}},
  {platform: 'TELEGRAM', contentType: 'telegram_post', meta: {}},
];

beforeEach(() => {
  resetStorage();
  setPublishDispatcher(() => undefined);
});

// Ported from TryPost: tests/Feature/Posts/ChannelMetaRoundTripTest.php ("a post keeps every setting of its network through create, edit and reopen")
// and the settings half of FullPostParityTest. Drafts: scheduling needs the network on (stage 5, H1).
describe('a post keeps every setting of its network', () => {
  it.each(SETTINGS)('$platform $contentType: through create, edit and reopen', async ({platform, contentType, meta}) => {
    const {user, workspace} = await setup();
    const channel = await account(workspace.id, {platform, platformUserId: `p-${Math.random()}`});
    const created = await send('post', `/workspaces/${workspace.id}/posts`, user.id, {status: 'draft', content: 'Caption', destinations: [{social_account_id: channel.id, content_type: contentType, meta}]});
    expect(created.status).toBe(201);
    const id = created.body.data[0].id as string;
    expect(created.body.data[0].meta).toMatchObject(meta);

    // Editing only the text keeps the settings the editor did not touch, and reopening reads them back the same.
    const edited = await send('put', `/workspaces/${workspace.id}/posts/${id}`, user.id, {content: 'New caption'});
    expect(edited.status).toBe(200);
    expect((await prisma.post.findUniqueOrThrow({where: {id}})).meta).toMatchObject(meta);
    const reopened = await send('get', `/workspaces/${workspace.id}/posts/${id}`, user.id);
    expect(reopened.body.data?.meta ?? reopened.body.meta).toMatchObject(meta);
  });

  it('drops a key no rule knows, on every network', async () => {
    const {user, workspace} = await setup();
    const channel = await account(workspace.id, {platform: 'TIKTOK', platformUserId: `p-${Math.random()}`});
    const res = await send('post', `/workspaces/${workspace.id}/posts`, user.id, {status: 'draft', content: 'x', destinations: [{social_account_id: channel.id, content_type: 'tiktok_video', meta: {privacy_level: 'SELF_ONLY', aspect_ratio: '9:16', bogus: 1}}]});
    expect(res.status).toBe(201);
    expect((await prisma.post.findUniqueOrThrow({where: {id: res.body.data[0].id}})).meta).toEqual({privacy_level: 'SELF_ONLY'});
  });

  it('refuses a setting no post may store, even as a draft, with the rule code', async () => {
    const {user, workspace} = await setup();
    const threads = await account(workspace.id, {platform: 'THREADS', platformUserId: `p-${Math.random()}`});
    const youtube = await account(workspace.id, {platform: 'YOUTUBE', platformUserId: `p-${Math.random()}`});
    const tag = await send('post', `/workspaces/${workspace.id}/posts`, user.id, {status: 'draft', content: 'x', destinations: [{social_account_id: threads.id, content_type: 'threads_post', meta: {topic_tag: 'a.b'}}]});
    expect(tag.status).toBe(422);
    expect(fieldsOf(tag.body)).toContain('destinations.0.meta.topic_tag');
    expect(codesOf(tag.body)).toContain('posts.form.threads.topic_invalid');
    const title = await send('post', `/workspaces/${workspace.id}/posts`, user.id, {status: 'draft', content: 'x', destinations: [{social_account_id: youtube.id, content_type: 'youtube_short', meta: {title: 'a<b'}}]});
    expect(codesOf(title.body)).toContain('posts.form.youtube.title_invalid');
    expect(await prisma.post.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('refuses to schedule on a network that is not on yet', async () => {
    const {user, workspace} = await setup();
    const channel = await account(workspace.id, {platform: 'TELEGRAM', platformUserId: `p-${Math.random()}`});
    const res = await send('post', `/workspaces/${workspace.id}/posts`, user.id, {status: 'scheduled', scheduled_at: new Date(Date.now() + 86_400_000).toISOString(), content: 'x', destinations: [{social_account_id: channel.id, content_type: 'telegram_post'}]});
    expect(res.status).toBe(422);
    expect(codesOf(res.body)).toContain('posts.errors.network_not_supported');
  });
});
