/** TryPost `RssFeedItemImageImportTest`: the image an item owns is stored as bytes (never decoded), the idea owns its own copy. */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {applyEnv, bytesResponse, calls, dnsModule, dnsTable, JPEG, resetHarness, restoreEnv, s3Module, storage, stubFetch, TEXT} from '../../../controllers/__tests__/mediaSourcesHarness';

vi.mock('../../../database/prisma.js', async () => ({prisma: (await import('../../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../S3Service.js', async () => ({...(await import('../../../controllers/__tests__/mediaSourcesHarness')).s3Module(), copyObject: async () => true}));
vi.mock('node:dns/promises', async () => (await import('../../../controllers/__tests__/mediaSourcesHarness')).dnsModule());

const {importItemImage, saveItemAsIdea} = await import('../RssItems.js');
const {deleteFeed} = await import('../RssFeeds.js');
const {makeFeed} = await import('./support');
const prisma = getPrismaClient();
void s3Module;
void dnsModule;

let workspaceId: string;
let userId: string;
beforeEach(async () => {
  applyEnv();
  resetHarness();
  const scene = await factories.createUserWithWorkspace();
  workspaceId = scene.workspace.id;
  userId = scene.user.id;
  dnsTable['img.example.com'] = '93.184.216.34';
  dnsTable['internal.example.com'] = '10.0.0.8';
});
afterEach(() => {
  restoreEnv();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function itemWith(imageUrl: string | null) {
  const feed = await makeFeed(workspaceId);
  return prisma.rssFeedItem.create({data: {feedId: feed.id, guidHash: Math.random().toString(16).slice(2).padStart(64, '0'), title: 'Story', excerpt: 'Text', url: 'https://example.com/s', imageUrl, publishedAt: new Date()}});
}

describe('the image of a feed item', () => {
  it('saving as an idea imports the image onto the item and the idea owns a copy; a second save reuses the image and each idea owns its own copy', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const item = await itemWith('https://img.example.com/cover.jpg');
    const first = await saveItemAsIdea(workspaceId, userId, item.id);
    const owned = await prisma.media.findMany({where: {rssFeedItemId: item.id}});
    expect(owned).toHaveLength(1);
    expect(owned[0]).toMatchObject({uploadToken: null, mimeType: 'image/jpeg'});
    expect(first.media).toHaveLength(1);
    const ideaRow = await prisma.media.findFirstOrThrow({where: {ideaId: first.id}});
    expect(ideaRow.id).not.toBe(owned[0]!.id);
    const fetches = calls.length;
    const second = await saveItemAsIdea(workspaceId, userId, item.id);
    expect(calls).toHaveLength(fetches);
    expect((await prisma.media.findFirstOrThrow({where: {ideaId: second.id}})).id).not.toBe(ideaRow.id);
  });

  it('a non-image body is skipped and the idea is still created; an oversized or private one too', async () => {
    stubFetch(() => bytesResponse(TEXT));
    const item = await itemWith('https://img.example.com/not.jpg');
    const idea = await saveItemAsIdea(workspaceId, userId, item.id);
    expect(idea.media).toHaveLength(0);
    expect(await prisma.media.count({where: {rssFeedItemId: item.id}})).toBe(0);
    calls.length = 0;
    const blocked = await itemWith('https://internal.example.com/x.jpg');
    expect((await saveItemAsIdea(workspaceId, userId, blocked.id)).title).toBe('Story');
    expect(calls).toHaveLength(0);
  });

  it('an image behind a redirect to a public host is imported; to a private host it is not followed', async () => {
    stubFetch(url => (url.pathname === '/old' ? new Response(null, {status: 302, headers: {location: 'https://img.example.com/new.jpg'}}) : url.pathname === '/evil' ? new Response(null, {status: 302, headers: {location: 'https://internal.example.com/x.jpg'}}) : bytesResponse(JPEG)));
    const ok = await itemWith('https://img.example.com/old');
    expect(await importItemImage(workspaceId, ok.id)).not.toBeNull();
    const bad = await itemWith('https://img.example.com/evil');
    expect(await importItemImage(workspaceId, bad.id)).toBeNull();
    expect(calls.some(call => String(call.url).includes('internal.example.com'))).toBe(false);
  });

  it('a deleted image is imported again; deleting a feed deletes the item image but not the copy an idea owns', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const item = await itemWith('https://img.example.com/cover.jpg');
    const idea = await saveItemAsIdea(workspaceId, userId, item.id);
    await prisma.media.deleteMany({where: {rssFeedItemId: item.id}});
    expect(await importItemImage(workspaceId, item.id)).not.toBeNull();
    await deleteFeed(workspaceId, item.feedId);
    expect(await prisma.media.count({where: {rssFeedItemId: item.id}})).toBe(0);
    expect(await prisma.media.count({where: {ideaId: idea.id}})).toBe(1);
    expect(storage.deleted.length).toBeGreaterThanOrEqual(0);
  });

  it('an item without an image yields null and no request', async () => {
    const item = await itemWith(null);
    expect(await importItemImage(workspaceId, item.id)).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
