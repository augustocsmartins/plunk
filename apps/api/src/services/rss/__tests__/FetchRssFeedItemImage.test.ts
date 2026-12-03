/** TryPost `FetchRssFeedItemImageTest`: the cover of the article page, read once, from the first bytes only, through the guard. */
import {describe, expect, it} from 'vitest';

import {RSS_FEEDS_OG_IMAGE_MAX_PAGE_BYTES} from '../../../app/constants.js';
import {registerRssHandlers, resetRssHandlers} from '../../../jobs/rss-processor.js';
import {processStage6Job} from '../../../jobs/stage6-processors.js';
import {fetchItemImage} from '../RssItems.js';
import {makeFeed, prisma, scene, useFeedNet} from './support';

const {net} = useFeedNet();
const PAGE = 'https://example.com/post';
const meta = (content: string) => `<html><head><meta property="og:image" content="${content}"></head></html>`;

async function itemAt(over: Record<string, unknown> = {}) {
  const {workspace} = await scene();
  const feed = await makeFeed(workspace.id);
  return prisma.rssFeedItem.create({data: {feedId: feed.id, guidHash: Math.random().toString(16).slice(2).padStart(64, '0'), title: 't', url: PAGE, publishedAt: new Date(), ...over}});
}
const reload = (id: string) => prisma.rssFeedItem.findUniqueOrThrow({where: {id}});

describe('fetchItemImage', () => {
  it('stores the og:image of the item page, resolved against the final url', async () => {
    net().routes.set(PAGE, {status: 301, headers: {location: 'https://example.com/final/post'}});
    net().routes.set('https://example.com/final/post', {body: meta('/img/cover.png')});
    const item = await itemAt();
    await fetchItemImage(item.id);
    expect(await reload(item.id)).toMatchObject({imageUrl: 'https://example.com/img/cover.png'});
    expect((await reload(item.id)).imageCheckedAt).not.toBeNull();
  });

  it('drops an insecure og:image; a page without tags is checked once and never again', async () => {
    net().routes.set(PAGE, {body: meta('http://example.com/a.jpg')});
    const item = await itemAt();
    await fetchItemImage(item.id);
    expect(await reload(item.id)).toMatchObject({imageUrl: null});
    expect((await reload(item.id)).imageCheckedAt).not.toBeNull();
    const calls = net().requests.length;
    await fetchItemImage(item.id);
    expect(net().requests).toHaveLength(calls);
  });

  it('blocked hosts are never requested and the item is marked checked', async () => {
    net().privateHosts.add('internal.example.com');
    const item = await itemAt({url: 'https://internal.example.com/p'});
    await fetchItemImage(item.id);
    expect(net().requests).toHaveLength(0);
    expect((await reload(item.id)).imageCheckedAt).not.toBeNull();
  });

  it('only the first bytes of a large page are read', async () => {
    net().routes.set(PAGE, {body: `${meta('https://cdn.example.com/a.jpg')}${'x'.repeat(RSS_FEEDS_OG_IMAGE_MAX_PAGE_BYTES * 2)}`});
    const item = await itemAt();
    await fetchItemImage(item.id);
    expect((await reload(item.id)).imageUrl).toBe('https://cdn.example.com/a.jpg');
  });

  it('items that already have an image or were checked are skipped; an image stored meanwhile is not overwritten', async () => {
    net().routes.set(PAGE, {body: meta('https://cdn.example.com/page.jpg')});
    const withImage = await itemAt({imageUrl: 'https://cdn.example.com/feed.jpg'});
    const checked = await itemAt({imageCheckedAt: new Date()});
    await fetchItemImage(withImage.id);
    await fetchItemImage(checked.id);
    expect(net().requests).toHaveLength(0);
    const racing = await itemAt();
    const {setGetTransport} = await import('../SafeFetch.js');
    setGetTransport(async () => {
      await prisma.rssFeedItem.update({where: {id: racing.id}, data: {imageUrl: 'https://cdn.example.com/winner.jpg'}});
      return {status: 200, headers: {}, body: Buffer.from(meta('https://cdn.example.com/loser.jpg')), truncated: false};
    });
    await fetchItemImage(racing.id);
    expect((await reload(racing.id)).imageUrl).toBe('https://cdn.example.com/winner.jpg');
  });

  it('the job runs on the rss queue', async () => {
    net().routes.set(PAGE, {body: meta('https://cdn.example.com/a.jpg')});
    const item = await itemAt();
    resetRssHandlers();
    registerRssHandlers();
    await processStage6Job('rss', {data: {kind: 'fetch-item-image', itemId: item.id}} as never);
    expect((await reload(item.id)).imageUrl).toBe('https://cdn.example.com/a.jpg');
  });
});
