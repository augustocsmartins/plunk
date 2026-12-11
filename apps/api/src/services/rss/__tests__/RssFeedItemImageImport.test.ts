/** TryPost `RssFeedItemImageImportTest`: the image an item owns is stored as bytes (never decoded), an idea saved from an item keeps only the link, and the file is imported when the idea becomes a post. */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {applyEnv, bytesResponse, calls, dnsModule, dnsTable, JPEG, resetHarness, restoreEnv, s3Module, storage, stubFetch, TEXT} from '../../../controllers/__tests__/mediaSourcesHarness';

vi.mock('../../../database/prisma.js', async () => ({prisma: (await import('../../../../../../test/helpers')).getPrismaClient()}));
vi.mock('../../S3Service.js', async () => ({...(await import('../../../controllers/__tests__/mediaSourcesHarness')).s3Module(), copyObject: async () => true}));
vi.mock('node:dns/promises', async () => (await import('../../../controllers/__tests__/mediaSourcesHarness')).dnsModule());

const {importItemImage, saveItemAsIdea} = await import('../RssItems.js');
const {duplicateIdea, importIdeaImage, updateIdea} = await import('../../ideas/Ideas.js');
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
  it('saving as an idea stores only the link: no request, no Media row, no bucket write; a second save the same', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const item = await itemWith('https://img.example.com/cover.jpg');
    const first = await saveItemAsIdea(workspaceId, userId, item.id);
    const second = await saveItemAsIdea(workspaceId, userId, item.id);
    expect(first.imageUrl).toBe('https://img.example.com/cover.jpg');
    expect(second.imageUrl).toBe('https://img.example.com/cover.jpg');
    expect(first.media).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(storage.puts.size).toBe(0);
    expect(await prisma.media.count({where: {workspaceId}})).toBe(0);
  });

  it('an item without an image yields an idea without a link', async () => {
    const item = await itemWith(null);
    expect((await saveItemAsIdea(workspaceId, userId, item.id)).imageUrl).toBeNull();
  });

  it('when the idea becomes a post its image link is imported as a temporary upload', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const idea = await saveItemAsIdea(workspaceId, userId, (await itemWith('https://img.example.com/cover.jpg')).id);
    const media = await importIdeaImage(workspaceId, idea.id);
    expect(media).toMatchObject({mimeType: 'image/jpeg', workspaceId});
    expect(media?.uploadToken).not.toBeNull();
    expect(storage.puts.size).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it('a failed fetch (not an image, private host) gives null and never throws', async () => {
    stubFetch(() => bytesResponse(TEXT));
    const notImage = await saveItemAsIdea(workspaceId, userId, (await itemWith('https://img.example.com/not.jpg')).id);
    expect(await importIdeaImage(workspaceId, notImage.id)).toBeNull();
    calls.length = 0;
    const blocked = await saveItemAsIdea(workspaceId, userId, (await itemWith('https://internal.example.com/x.jpg')).id);
    expect(await importIdeaImage(workspaceId, blocked.id)).toBeNull();
    expect(calls).toHaveLength(0);
    expect(await prisma.media.count({where: {workspaceId}})).toBe(0);
  });

  it('an idea with files of its own, or without a link, imports nothing; removing the link clears it and duplicating keeps it', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const idea = await saveItemAsIdea(workspaceId, userId, (await itemWith('https://img.example.com/cover.jpg')).id);
    const copy = await duplicateIdea(workspaceId, userId, idea.id);
    expect(copy.imageUrl).toBe('https://img.example.com/cover.jpg');
    expect(copy.media).toHaveLength(0);
    expect(await prisma.media.count({where: {workspaceId}})).toBe(0);
    await prisma.idea.update({where: {id: idea.id}, data: {media: [{id: 'x'}]}});
    expect(await importIdeaImage(workspaceId, idea.id)).toBeNull();
    const cleared = await updateIdea(workspaceId, copy.id, {image_url: null});
    expect(cleared.imageUrl).toBeNull();
    expect(await importIdeaImage(workspaceId, copy.id)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('the item image used directly (importItemImage): a redirect to a public host is imported; to a private host it is not followed', async () => {
    stubFetch(url => (url.pathname === '/old' ? new Response(null, {status: 302, headers: {location: 'https://img.example.com/new.jpg'}}) : url.pathname === '/evil' ? new Response(null, {status: 302, headers: {location: 'https://internal.example.com/x.jpg'}}) : bytesResponse(JPEG)));
    const ok = await itemWith('https://img.example.com/old');
    expect(await importItemImage(workspaceId, ok.id)).not.toBeNull();
    const bad = await itemWith('https://img.example.com/evil');
    expect(await importItemImage(workspaceId, bad.id)).toBeNull();
    expect(calls.some(call => String(call.url).includes('internal.example.com'))).toBe(false);
  });

  it('a deleted item image is imported again; deleting a feed deletes the item image', async () => {
    stubFetch(() => bytesResponse(JPEG));
    const item = await itemWith('https://img.example.com/cover.jpg');
    expect(await importItemImage(workspaceId, item.id)).not.toBeNull();
    await prisma.media.deleteMany({where: {rssFeedItemId: item.id}});
    expect(await importItemImage(workspaceId, item.id)).not.toBeNull();
    await deleteFeed(workspaceId, item.feedId);
    expect(await prisma.media.count({where: {rssFeedItemId: item.id}})).toBe(0);
  });

  it('an item without an image yields null and no request', async () => {
    const item = await itemWith(null);
    expect(await importItemImage(workspaceId, item.id)).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
