import {beforeEach, describe, expect, it, vi} from 'vitest';

import {holdLock} from '../../services/posts/__tests__/QueueOps.shared';
import {account, prisma, rawPost, resetStorage, setup, storage} from '../../services/posts/__tests__/support';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const {SocialAccountService} = await import('../../services/social/SocialAccountService.js');

beforeEach(resetStorage);

const media = (workspaceId: string, postId: string, n: number) =>
  prisma.media.create({data: {workspaceId, postId, type: 'image', path: `plunk/${workspaceId}/medias/${n}.jpg`, originalFilename: 'a.jpg', mimeType: 'image/jpeg', size: BigInt(10)}});

// Deferred from the channels plan (disconnect table, cases 61 and 96): disconnecting deletes every post of the channel.
describe('disconnecting a channel deletes its posts', () => {
  it('deletes every post of the channel whatever its status or origin, with its media, and leaves other channels alone', async () => {
    const {workspace} = await setup();
    const [ig, other] = [await account(workspace.id), await account(workspace.id)];
    const states = [
      {status: 'draft'},
      {status: 'scheduled', scheduleMode: 'queue', scheduledAt: new Date(Date.now() + 86_400_000)},
      {status: 'publishing'},
      {status: 'published', publishStatus: 'published'},
      {status: 'published', publishStatus: 'deleted'},
      {status: 'failed', publishStatus: 'failed'},
      {status: 'scheduled', publishStatus: 'retrying', retryAt: new Date(Date.now() + 3_600_000)}, // waiting for a network limit
      {status: 'published', origin: 'network', publishStatus: 'published'},
    ];
    let n = 0;
    for (const state of states) await media(workspace.id, (await rawPost(workspace.id, ig.id, state)).id, ++n);
    const kept = await rawPost(workspace.id, other.id, {status: 'scheduled', scheduledAt: new Date(Date.now() + 86_400_000), scheduleMode: 'queue'});
    await media(workspace.id, kept.id, 99);

    await SocialAccountService.disconnect(workspace.id, ig.id);

    expect(await prisma.post.count({where: {socialAccountId: ig.id}})).toBe(0);
    expect(await prisma.media.count({where: {postId: {not: null}, workspaceId: workspace.id}})).toBe(1);
    expect(await prisma.post.count({where: {id: kept.id}})).toBe(1);
    expect(storage.queued.flat().sort()).toEqual(Array.from({length: states.length}, (_, i) => `plunk/${workspace.id}/medias/${i + 1}.jpg`).sort());
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: ig.id}})).status).toBe('DISCONNECTED');
  });

  it('works for the other networks and is idempotent', async () => {
    const {workspace} = await setup();
    const tiktok = await account(workspace.id, {platform: 'TIKTOK'});
    await rawPost(workspace.id, tiktok.id, {status: 'scheduled', platform: 'TIKTOK'});
    await SocialAccountService.disconnect(workspace.id, tiktok.id);
    await SocialAccountService.disconnect(workspace.id, tiktok.id);
    expect(await prisma.post.count({where: {socialAccountId: tiktok.id}})).toBe(0);
  });

  it('deletes more posts than one chunk holds', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
    await prisma.post.createMany({data: Array.from({length: 450}, () => ({workspaceId: workspace.id, socialAccountId: ig.id, platform: 'INSTAGRAM', status: 'draft' as const}))});
    await SocialAccountService.disconnect(workspace.id, ig.id);
    expect(await prisma.post.count({where: {socialAccountId: ig.id}})).toBe(0);
  });

  it('another workspace cannot disconnect the channel and its posts stay', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
    await rawPost(workspace.id, ig.id, {status: 'draft'});
    const outsider = await setup();
    await expect(SocialAccountService.disconnect(outsider.workspace.id, ig.id)).rejects.toMatchObject({code: 404});
    expect(await prisma.post.count({where: {socialAccountId: ig.id}})).toBe(1);
  });

  it('a disconnect waits for the channel queue lock and changes nothing while a save holds it', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
    const post = await rawPost(workspace.id, ig.id, {status: 'draft'});
    const release = await holdLock(ig.id);
    try {
      await expect(SocialAccountService.disconnect(workspace.id, ig.id)).rejects.toMatchObject({code: 409});
    } finally {
      await release();
    }
    expect(await prisma.post.count({where: {id: post.id}})).toBe(1);
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: ig.id}})).status).not.toBe('DISCONNECTED');
  });
});
