import {randomUUID} from 'node:crypto';

import {beforeEach, describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {composerBundle, composerData, composerKey} from '../ComposerData.js';

const prisma = getPrismaClient();
const PLATFORMS = ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM'] as const;
let workspaceId: string;

async function channel(platform: string) {
  return prisma.socialAccount.create({data: {workspaceId, platform, platformUserId: `p-${randomUUID()}`, username: platform.toLowerCase(), accessToken: 'enc', scopes: []} as never});
}

beforeEach(async () => {
  workspaceId = (await factories.createUserWithWorkspace()).workspace.id;
});

// Ported from TryPost: ComposerLiveDataTest ("the live data leaves the composer bundle out while the client key is current", "the live data
// carries the fresh bundle...", "the composer open itself never waits on pinterest or tiktok") plus the per network flags of stage 5, task A5.
describe('composer data of the stage 5 networks', () => {
  it('tells per channel whether its network publishes and whether its settings wait for live data', async () => {
    const channels = Object.fromEntries(await Promise.all(PLATFORMS.map(async platform => [platform, (await channel(platform)).id])));
    const bundle = await composerBundle(workspaceId);
    for (const platform of PLATFORMS) {
      const data = bundle.accounts[channels[platform]!]!;
      expect(data.live, platform).toBe(platform === 'INSTAGRAM');
      expect(data.waitsForLiveData, platform).toBe(platform === 'TIKTOK' || platform === 'PINTEREST');
      expect(data.platformConfig.platform).toBe(platform);
    }
  });

  it('lists only the post types a network publishes, so a network that is off offers none', async () => {
    const instagram = await channel('INSTAGRAM');
    const tiktok = await channel('TIKTOK');
    const bundle = await composerBundle(workspaceId);
    expect(bundle.accounts[instagram.id]!.platformConfig.contentTypes).toEqual(expect.arrayContaining(['instagram_feed', 'instagram_reel', 'instagram_story']));
    expect(bundle.accounts[tiktok.id]!.platformConfig.contentTypes).toEqual([]);
  });

  it('carries the limits of each network', async () => {
    const threads = await channel('THREADS');
    const pinterest = await channel('PINTEREST');
    const youtube = await channel('YOUTUBE');
    const bundle = await composerBundle(workspaceId);
    expect(bundle.accounts[threads.id]!.platformConfig).toMatchObject({maxContentLength: 500, maxHashtags: null, altTextMaxLength: 1000});
    expect(bundle.accounts[pinterest.id]!.platformConfig).toMatchObject({maxContentLength: 800, altTextMaxLength: 500});
    expect(bundle.accounts[youtube.id]!.platformConfig.maxContentLength).toBe(5000);
  });

  it('leaves the bundle out while the client key is current and sends it fresh when a channel changed', async () => {
    const tiktok = await channel('TIKTOK');
    const first = await composerData(workspaceId, null);
    expect(first.composer).not.toBeNull();
    expect((await composerData(workspaceId, first.composerKey)).composer).toBeNull();
    await prisma.socialAccount.update({where: {id: tiktok.id}, data: {timezone: 'Asia/Tokyo'}});
    const next = await composerData(workspaceId, first.composerKey);
    expect(next.composerKey).not.toBe(first.composerKey);
    expect(next.composer!.accounts[tiktok.id]!.timezone).toBe('Asia/Tokyo');
    expect(await composerKey(workspaceId)).toBe(next.composerKey);
  });

  it('reads no network to open: the bundle and its key are database reads only', async () => {
    await channel('TIKTOK');
    await channel('PINTEREST');
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      throw new Error('the composer open must not call a network');
    }) as typeof fetch;
    try {
      await composerData(workspaceId, null);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
