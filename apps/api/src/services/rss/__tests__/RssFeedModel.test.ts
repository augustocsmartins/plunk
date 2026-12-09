/** TryPost `RssFeedModelTest`: the tables, their cascades and unique indexes, the display title, the due scope, the directory. */
import {RSS_DIRECTORY} from '@plunk/shared';
import {describe, expect, it} from 'vitest';

import {RSS_FEEDS_MAX_PER_WORKSPACE, RSS_FEEDS_POLL_INTERVAL_MINUTES} from '../../../app/constants.js';
import {feedTitle} from '../RssFeeds.js';
import {hashGuid, rssFeedUrlHash} from '../RssFeedUrl.js';
import {makeFeed, prisma, recordRssQueue, scene, useFeedNet} from './support';

useFeedNet();

describe('RSS tables', () => {
  it('two items with the same guid hash in one feed violate the unique index', async () => {
    const {workspace} = await scene();
    const feed = await makeFeed(workspace.id);
    const data = {feedId: feed.id, guidHash: hashGuid('g'), title: 't', publishedAt: new Date()};
    await prisma.rssFeedItem.create({data});
    await expect(prisma.rssFeedItem.create({data})).rejects.toThrow();
    const other = await makeFeed(workspace.id);
    await expect(prisma.rssFeedItem.create({data: {...data, feedId: other.id}})).resolves.toBeDefined();
  });

  it('a 2048 character url is stored', async () => {
    const {workspace} = await scene();
    const url = `https://example.com/${'a'.repeat(2028)}`;
    const feed = await makeFeed(workspace.id, {url});
    expect((await prisma.rssFeed.findUniqueOrThrow({where: {id: feed.id}})).url).toHaveLength(2048);
  });

  it('deleting a collection uncollects its feeds', async () => {
    const {workspace} = await scene();
    const collection = await prisma.rssFeedCollection.create({data: {workspaceId: workspace.id, name: 'C'}});
    const feed = await makeFeed(workspace.id, {collectionId: collection.id});
    await prisma.rssFeedCollection.delete({where: {id: collection.id}});
    expect((await prisma.rssFeed.findUniqueOrThrow({where: {id: feed.id}})).collectionId).toBeNull();
  });

  it('deleting a feed deletes its items', async () => {
    const {workspace} = await scene();
    const feed = await makeFeed(workspace.id);
    await prisma.rssFeedItem.create({data: {feedId: feed.id, guidHash: hashGuid('a'), title: 't', publishedAt: new Date()}});
    await prisma.rssFeed.delete({where: {id: feed.id}});
    expect(await prisma.rssFeedItem.count({where: {feedId: feed.id}})).toBe(0);
  });

  it('deleting the workspace cascades collections, feeds and items', async () => {
    const {workspace} = await scene();
    const collection = await prisma.rssFeedCollection.create({data: {workspaceId: workspace.id, name: 'C'}});
    const feed = await makeFeed(workspace.id, {collectionId: collection.id});
    await prisma.rssFeedItem.create({data: {feedId: feed.id, guidHash: hashGuid('a'), title: 't', publishedAt: new Date()}});
    await prisma.workspace.delete({where: {id: workspace.id}});
    expect(await prisma.rssFeed.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect(await prisma.rssFeedCollection.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect(await prisma.rssFeedItem.count({where: {feedId: feed.id}})).toBe(0);
  });

  it('the display title prefers the custom title', () => {
    expect(feedTitle({title: 'Own', customTitle: null})).toBe('Own');
    expect(feedTitle({title: 'Own', customTitle: 'Mine'})).toBe('Mine');
  });

  it('the poll queues feeds never fetched or past their next fetch, and only those', async () => {
    const queued = recordRssQueue();
    const {pollFeeds} = await import('../RssFeeds.js');
    const {workspace} = await scene();
    const now = new Date('2026-12-03T12:00:00Z');
    const never = await makeFeed(workspace.id, {nextFetchAt: null});
    const past = await makeFeed(workspace.id, {nextFetchAt: new Date(now.getTime() - 1000)});
    const future = await makeFeed(workspace.id, {nextFetchAt: new Date(now.getTime() + 60_000)});
    await pollFeeds(now);
    const ids = queued.map(job => job.data.feedId);
    expect(ids).toEqual(expect.arrayContaining([never.id, past.id]));
    expect(ids).not.toContain(future.id);
    // They hold a 30 minute lease, so a second poll does not queue them again.
    expect((await prisma.rssFeed.findUniqueOrThrow({where: {id: never.id}})).nextFetchAt!.getTime()).toBe(now.getTime() + 30 * 60_000);
    queued.length = 0;
    await pollFeeds(now);
    expect(queued.map(job => job.data.feedId)).not.toContain(never.id);
  });

  it('the directory and limits are configured', () => {
    expect(Object.keys(RSS_DIRECTORY)).toEqual(['favorites', 'tech', 'news', 'business', 'art_media', 'entertainment', 'science']);
    expect(Object.values(RSS_DIRECTORY).map(entries => entries.length)).toEqual([7, 23, 15, 14, 14, 12, 12]);
    expect(RSS_FEEDS_POLL_INTERVAL_MINUTES).toBe(480);
    expect(RSS_FEEDS_MAX_PER_WORKSPACE).toBe(50);
    for (const entries of Object.values(RSS_DIRECTORY)) {
      const urls = entries.map(entry => entry.url);
      expect(new Set(urls).size).toBe(urls.length);
      for (const entry of entries) expect(entry.name !== '' && entry.url.startsWith('https://')).toBe(true);
    }
  });

  it('url variants of one feed cannot be added twice to a workspace, but may be added to two', async () => {
    const {workspace} = await scene();
    const other = await scene();
    await makeFeed(workspace.id, {url: 'https://example.com/feed'});
    await expect(makeFeed(workspace.id, {url: 'http://EXAMPLE.com/feed/'})).rejects.toThrow();
    await expect(makeFeed(other.workspace.id, {url: 'https://example.com/feed'})).resolves.toBeDefined();
    expect(rssFeedUrlHash('https://example.com/feed')).toBe(rssFeedUrlHash('https://example.com:443/feed/'));
  });
});
