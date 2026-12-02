import {randomUUID} from 'node:crypto';

import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {AssignTikTokVideoId, VideoHeldByAnotherPostError} from '../AssignTikTokVideoId.js';

const prisma = getPrismaClient();
const VIDEO_ID = '7694860629638940686';
const PENDING = 'v_pub_url~v2-1.pending';

async function channel(username: string | null = 'tiktoker') {
  const {workspace} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'TIKTOK', platformUserId: `tt-${randomUUID()}`, username, accessToken: 'enc', scopes: ['video.publish']} as never});
  return {workspace, account};
}

const awaiting = (workspaceId: string, socialAccountId: string | null, platformPostId = PENDING, extra: Record<string, unknown> = {}) =>
  prisma.post.create({
    data: {workspaceId, socialAccountId, platform: 'TIKTOK', contentType: 'tiktok_video', status: 'published', publishStatus: 'published', platformPostId, platformUrl: 'https://www.tiktok.com/@tiktoker', publishedAt: new Date(), meta: {privacy_level: 'PUBLIC_TO_EVERYONE'}, ...extra} as never,
  });
const reload = (id: string) => prisma.post.findUnique({where: {id}});

// Ported from TryPost: tests/Feature/Actions/Post/AssignTikTokVideoIdTest.php. The analytics publication it also moves is stage 6;
// what is left is the post: its id and url, the video another post holds, and the copy the importer made.
describe('assigning the video id TikTok reported', () => {
  it('gives the post the video id and its url', async () => {
    const {workspace, account} = await channel();
    const post = await awaiting(workspace.id, account.id);
    await new AssignTikTokVideoId().handle(post.id, VIDEO_ID);
    expect(await reload(post.id)).toMatchObject({platformPostId: VIDEO_ID, platformUrl: `https://www.tiktok.com/@tiktoker/video/${VIDEO_ID}`});
  });

  it('moves the publication clock, so the stuck-post recovery sees the work', async () => {
    const {workspace, account} = await channel();
    const post = await awaiting(workspace.id, account.id);
    const before = (await reload(post.id))!.publicationUpdatedAt;
    await new AssignTikTokVideoId().handle(post.id, VIDEO_ID);
    expect((await reload(post.id))!.publicationUpdatedAt).not.toEqual(before);
  });

  it('leaves a post deleted before its video id is assigned as it is', async () => {
    const {workspace, account} = await channel();
    const post = await awaiting(workspace.id, account.id);
    await prisma.post.delete({where: {id: post.id}});
    await expect(new AssignTikTokVideoId().handle(post.id, VIDEO_ID)).resolves.toBeUndefined();
    expect(await reload(post.id)).toBeNull();
  });

  it('keeps the post url it had when the channel has no username', async () => {
    const {workspace, account} = await channel(null);
    const post = await awaiting(workspace.id, account.id);
    await new AssignTikTokVideoId().handle(post.id, VIDEO_ID);
    expect(await reload(post.id)).toMatchObject({platformPostId: VIDEO_ID, platformUrl: 'https://www.tiktok.com/@tiktoker'});
  });

  it('keeps the url and still moves the id of a post whose channel is gone', async () => {
    const {workspace, account} = await channel();
    const post = await awaiting(workspace.id, account.id);
    await prisma.post.update({where: {id: post.id}, data: {socialAccountId: null}});
    await new AssignTikTokVideoId().handle(post.id, VIDEO_ID);
    expect(await reload(post.id)).toMatchObject({platformPostId: VIDEO_ID, platformUrl: 'https://www.tiktok.com/@tiktoker'});
  });

  it('refuses a video another post of the channel holds, and writes nothing', async () => {
    const {workspace, account} = await channel();
    const post = await awaiting(workspace.id, account.id);
    await awaiting(workspace.id, account.id, VIDEO_ID);
    await expect(new AssignTikTokVideoId().handle(post.id, VIDEO_ID)).rejects.toBeInstanceOf(VideoHeldByAnotherPostError);
    expect(await reload(post.id)).toMatchObject({platformPostId: PENDING, platformUrl: 'https://www.tiktok.com/@tiktoker'});
  });

  it('takes its video back from the copy the importer made, which is dropped', async () => {
    const {workspace, account} = await channel();
    const post = await awaiting(workspace.id, account.id);
    const imported = await awaiting(workspace.id, account.id, VIDEO_ID, {origin: 'network', platformUrl: `https://www.tiktok.com/@tiktoker/video/${VIDEO_ID}?share=1`});
    await new AssignTikTokVideoId().handle(post.id, VIDEO_ID);
    expect(await reload(imported.id)).toBeNull();
    expect((await reload(post.id))!.platformPostId).toBe(VIDEO_ID);
  });

  it('is not stopped by a post of another channel with the same id', async () => {
    const {workspace, account} = await channel();
    const other = await channel();
    const post = await awaiting(workspace.id, account.id);
    const elsewhere = await awaiting(other.workspace.id, other.account.id, VIDEO_ID);
    await new AssignTikTokVideoId().handle(post.id, VIDEO_ID);
    expect((await reload(post.id))!.platformPostId).toBe(VIDEO_ID);
    expect(await reload(elsewhere.id)).not.toBeNull();
  });
});
