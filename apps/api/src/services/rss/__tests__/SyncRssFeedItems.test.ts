/** TryPost `SyncRssFeedItemsTest`: stable items, the newest kept, dates clamped, metadata following the source, bounded cover lookups. */
import {describe, expect, it} from 'vitest';

import {RSS_FEEDS_MAX_ITEMS_PER_FEED, RSS_FEEDS_OG_IMAGE_MAX_ITEMS} from '../../../app/constants.js';
import {syncFeedItems} from '../SyncFeedItems.js';
import type {ParsedFeed, ParsedFeedItem} from '../types.js';
import {makeFeed, prisma, recordRssQueue, scene, useFeedNet} from './support';

useFeedNet();

const item = (n: number, over: Partial<ParsedFeedItem> = {}): ParsedFeedItem => ({guid: `g${n}`, title: `Item ${n}`, url: `https://example.com/${n}`, excerpt: null, imageUrl: null, author: null, publishedAt: new Date(Date.UTC(2026, 10, 1, 0, 0, n)), ...over});
const feedOf = (items: ParsedFeedItem[], over: Partial<ParsedFeed> = {}): ParsedFeed => ({format: 'rss', title: 'T', siteUrl: 'https://example.com/', items, ...over});

async function setup() {
  const {workspace} = await scene();
  return {workspace, feed: await makeFeed(workspace.id, {url: 'https://example.com/feed'})};
}

describe('syncFeedItems', () => {
  it('a second sync of the same items adds nothing', async () => {
    recordRssQueue();
    const {feed} = await setup();
    expect(await syncFeedItems(feed, feedOf([item(1), item(2)]))).toBe(2);
    expect(await syncFeedItems(feed, feedOf([item(1), item(2)]))).toBe(0);
    expect(await prisma.rssFeedItem.count({where: {feedId: feed.id}})).toBe(2);
  });

  it('an existing item keeps its id and date when its title changes', async () => {
    recordRssQueue();
    const {feed} = await setup();
    await syncFeedItems(feed, feedOf([item(1)]));
    const before = await prisma.rssFeedItem.findFirstOrThrow({where: {feedId: feed.id}});
    await syncFeedItems(feed, feedOf([item(1, {title: 'Renamed', publishedAt: new Date(Date.UTC(2026, 10, 9))})]));
    const after = await prisma.rssFeedItem.findFirstOrThrow({where: {feedId: feed.id}});
    expect(after).toMatchObject({id: before.id, title: 'Renamed'});
    expect(after.publishedAt.getTime()).toBe(before.publishedAt.getTime());
  });

  it('only the newest items are kept', async () => {
    recordRssQueue();
    const {feed} = await setup();
    const many = Array.from({length: RSS_FEEDS_MAX_ITEMS_PER_FEED + 5}, (_v, n) => item(n));
    await syncFeedItems(feed, feedOf(many));
    const stored = await prisma.rssFeedItem.findMany({where: {feedId: feed.id}, orderBy: {publishedAt: 'asc'}});
    expect(stored).toHaveLength(RSS_FEEDS_MAX_ITEMS_PER_FEED);
    expect(stored[0]!.title).toBe('Item 5');
    // A later sync that brings only older items does not push newer ones out.
    await syncFeedItems(feed, feedOf([item(0), item(1)]));
    expect(await prisma.rssFeedItem.count({where: {feedId: feed.id}})).toBe(RSS_FEEDS_MAX_ITEMS_PER_FEED);
    expect(await prisma.rssFeedItem.count({where: {feedId: feed.id, title: 'Item 0'}})).toBe(0);
  });

  it('missing, future and pre-1970 dates become the fetch time', async () => {
    recordRssQueue();
    const {feed} = await setup();
    const before = Date.now() - 2000;
    await syncFeedItems(feed, feedOf([item(1, {publishedAt: null}), item(2, {publishedAt: new Date('2999-01-01')}), item(3, {publishedAt: new Date('1960-01-01')}), item(4)]));
    const rows = await prisma.rssFeedItem.findMany({where: {feedId: feed.id}, orderBy: {title: 'asc'}});
    for (const row of rows.slice(0, 3)) expect(row.publishedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(rows[3]!.publishedAt.toISOString()).toBe('2026-11-01T00:00:04.000Z');
  });

  it('the feed metadata follows the source and keeps the user fields; the icon falls back to the feed host', async () => {
    recordRssQueue();
    const {workspace} = await scene();
    const collection = await prisma.rssFeedCollection.create({data: {workspaceId: workspace.id, name: 'C'}});
    const feed = await makeFeed(workspace.id, {url: 'https://feeds.example.org/f.xml', customTitle: 'Mine', collectionId: collection.id});
    await syncFeedItems(feed, feedOf([item(1)], {title: 'New title', format: 'atom', siteUrl: 'https://site.example.net/'}));
    expect(await prisma.rssFeed.findUniqueOrThrow({where: {id: feed.id}})).toMatchObject({title: 'New title', format: 'atom', siteUrl: 'https://site.example.net/', iconUrl: 'https://site.example.net/favicon.ico', customTitle: 'Mine', collectionId: collection.id});
    await syncFeedItems(feed, feedOf([item(1)], {siteUrl: null}));
    expect((await prisma.rssFeed.findUniqueOrThrow({where: {id: feed.id}})).iconUrl).toBe('https://feeds.example.org/favicon.ico');
  });

  it('cover lookups are queued only for new recent items without an image, capped per poll and never repeated', async () => {
    const queued = recordRssQueue();
    const {feed} = await setup();
    const recent = (n: number, over: Partial<ParsedFeedItem> = {}) => item(n, {publishedAt: new Date(Date.now() - n * 60_000), ...over});
    const items = [recent(1, {imageUrl: 'https://cdn.example.com/a.jpg'}), recent(2, {url: null}), recent(3, {publishedAt: new Date(Date.now() - 40 * 86_400_000)}), ...Array.from({length: RSS_FEEDS_OG_IMAGE_MAX_ITEMS + 5}, (_v, n) => recent(10 + n))];
    await syncFeedItems(feed, feedOf(items));
    expect(queued.filter(job => job.name === 'fetch-item-image')).toHaveLength(RSS_FEEDS_OG_IMAGE_MAX_ITEMS);
    const ids = queued.map(job => job.data.itemId as string);
    const rows = await prisma.rssFeedItem.findMany({where: {id: {in: ids}}});
    expect(rows.some(row => row.title === 'Item 1' || row.title === 'Item 2' || row.title === 'Item 3')).toBe(false);
    queued.length = 0;
    await syncFeedItems(feed, feedOf(items));
    expect(queued).toHaveLength(0);
  });

  it('a feed image replaces the stored one and a re-sync keeps an image found on the page', async () => {
    recordRssQueue();
    const {feed} = await setup();
    await syncFeedItems(feed, feedOf([item(1)]));
    await prisma.rssFeedItem.updateMany({where: {feedId: feed.id}, data: {imageUrl: 'https://cdn.example.com/page.jpg', imageCheckedAt: new Date()}});
    await syncFeedItems(feed, feedOf([item(1)]));
    expect((await prisma.rssFeedItem.findFirstOrThrow({where: {feedId: feed.id}})).imageUrl).toBe('https://cdn.example.com/page.jpg');
    await syncFeedItems(feed, feedOf([item(1, {imageUrl: 'https://cdn.example.com/feed.jpg'})]));
    expect((await prisma.rssFeedItem.findFirstOrThrow({where: {feedId: feed.id}})).imageUrl).toBe('https://cdn.example.com/feed.jpg');
  });

  it('a huge feed syncs without hitting placeholder limits', async () => {
    recordRssQueue();
    const {feed} = await setup();
    await syncFeedItems(feed, feedOf(Array.from({length: 40_000}, (_v, n) => item(n, {url: null, publishedAt: new Date(Date.UTC(2026, 0, 1) + n * 1000)}))));
    expect(await prisma.rssFeedItem.count({where: {feedId: feed.id}})).toBe(RSS_FEEDS_MAX_ITEMS_PER_FEED);
  }, 60_000);

  it('items stored with the fetch time keep their rank on later syncs', async () => {
    recordRssQueue();
    const {feed} = await setup();
    await syncFeedItems(feed, feedOf([item(1, {publishedAt: null})]));
    const first = await prisma.rssFeedItem.findFirstOrThrow({where: {feedId: feed.id}});
    await new Promise(resolve => setTimeout(resolve, 1100));
    await syncFeedItems(feed, feedOf([item(1, {publishedAt: null})]));
    expect((await prisma.rssFeedItem.findFirstOrThrow({where: {feedId: feed.id}})).publishedAt.getTime()).toBe(first.publishedAt.getTime());
  });
});
