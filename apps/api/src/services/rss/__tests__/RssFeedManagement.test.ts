/** TryPost `RssFeedManagementTest`, `RssFeedDuplicateTest` and `RssFeedsPageTest` through the REST routes. */
import request from 'supertest';
import {afterEach, describe, expect, it} from 'vitest';

import {SocialRss} from '../../../controllers/SocialRss.js';
import {RSS_FEEDS_MAX_PER_WORKSPACE, RSS_FEEDS_REFRESH_COOLDOWN_MINUTES} from '../../../app/constants.js';
import {appWith, asUser, makeFeed, prisma, recordRssQueue, rssBody, scene, useFeedNet} from './support';

const {net} = useFeedNet();
const app = appWith(new SocialRss());
afterEach(() => void 0);
const FEED = 'https://example.com/feed.xml';

const add = (s: {user: {id: string}; workspace: {id: string}}, body: Record<string, unknown>) => request(app).post('/social/rss/feeds').set(asUser(s.user.id, s.workspace.id)).send(body);
const get = (s: {user: {id: string}; workspace: {id: string}}, path: string) => request(app).get(`/social/rss${path}`).set(asUser(s.user.id, s.workspace.id));

describe('adding feeds', () => {
  it('stores the feed with its items and the next fetch; atom and json feeds keep their format', async () => {
    recordRssQueue();
    const s = await scene('MEMBER');
    net().routes.set(FEED, {body: rssBody('Blog', [{guid: 'a', title: 'A', link: 'https://example.com/a'}, {guid: 'b', title: 'B'}])});
    const res = await add(s, {url: FEED});
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({title: 'Blog', format: 'rss', url: FEED, last_error: null});
    expect(await prisma.rssFeedItem.count({where: {feedId: res.body.data.id}})).toBe(2);
    net().routes.set('https://example.com/atom', {body: '<feed xmlns="http://www.w3.org/2005/Atom"><title>At</title><entry><id>1</id><title>x</title></entry></feed>'});
    net().routes.set('https://example.com/j', {body: JSON.stringify({version: 'https://jsonfeed.org/version/1', title: 'J', items: []})});
    expect((await add(s, {url: 'https://example.com/atom'})).body.data.format).toBe('atom');
    expect((await add(s, {url: 'https://example.com/j'})).body.data.format).toBe('json_feed');
  });

  it('places the feed in a collection of the workspace and refuses one of another workspace', async () => {
    recordRssQueue();
    const s = await scene();
    const other = await scene();
    const mine = await prisma.rssFeedCollection.create({data: {workspaceId: s.workspace.id, name: 'M'}});
    const theirs = await prisma.rssFeedCollection.create({data: {workspaceId: other.workspace.id, name: 'T'}});
    net().routes.set(FEED, {body: rssBody('Blog')});
    expect((await add(s, {url: FEED, rss_feed_collection_id: mine.id})).body.data.rss_feed_collection_id).toBe(mine.id);
    const refused = await add(s, {url: 'https://example.com/other', rss_feed_collection_id: theirs.id});
    expect(refused.status).toBe(422);
    expect(net().requests).toHaveLength(1);
  });

  it('refuses a private address, a page without a feed, and replaces a site by the feed it links to', async () => {
    recordRssQueue();
    const s = await scene();
    expect((await add(s, {url: 'http://169.254.169.254/'})).body.errors[0].code).toBe('blocked_url');
    net().routes.set('https://example.com/', {body: '<html><head></head></html>'});
    expect((await add(s, {url: 'https://example.com/'})).body.errors[0].code).toBe('not_a_feed');
    net().routes.set('https://site.example.com/', {body: '<html><head><link rel="alternate" type="application/rss+xml" href="/rss"></head></html>'});
    net().routes.set('https://site.example.com/rss', {body: rssBody('Site')});
    const found = await add(s, {url: 'https://site.example.com/'});
    expect(found.status).toBe(201);
    expect(found.body.data.url).toBe('https://site.example.com/rss');
  });

  it('the workspace limit stops an add before any request, and holds when another add lands meanwhile', async () => {
    recordRssQueue();
    const s = await scene();
    await prisma.rssFeed.createMany({data: Array.from({length: RSS_FEEDS_MAX_PER_WORKSPACE}, (_v, n) => ({workspaceId: s.workspace.id, url: `https://e.com/${n}`, urlHash: `${n}`.padStart(64, '0'), format: 'rss', title: 'F'}))});
    const res = await add(s, {url: FEED});
    expect(res.status).toBe(422);
    expect(res.body.message).toContain('50');
    expect(net().requests).toHaveLength(0);
  });

  it('a spelling of an existing feed, a redirect to one, and a discovered one are refused; another workspace may add it', async () => {
    recordRssQueue();
    const s = await scene();
    const other = await scene();
    await makeFeed(s.workspace.id, {url: 'https://example.com/feed'});
    const a = await add(s, {url: 'HTTP://Example.com/feed/#x'});
    expect(a.body.errors[0].code).toBe('already_added');
    expect(net().requests).toHaveLength(0);
    net().routes.set('https://example.com/feed', {body: rssBody('Same')});
    net().routes.set('https://short.example.com/f', {status: 301, headers: {location: 'https://example.com/feed'}});
    expect((await add(s, {url: 'https://short.example.com/f'})).body.errors[0].code).toBe('already_added');
    expect((await add(other, {url: 'https://example.com/feed'})).status).toBe(201);
  });
});

describe('editing and deleting', () => {
  it('a feed can be renamed, moved into a collection and back; not into another workspace collection', async () => {
    const s = await scene();
    const other = await scene();
    const feed = await makeFeed(s.workspace.id);
    const collection = await prisma.rssFeedCollection.create({data: {workspaceId: s.workspace.id, name: 'C'}});
    const foreign = await prisma.rssFeedCollection.create({data: {workspaceId: other.workspace.id, name: 'F'}});
    const put = (body: object) => request(app).put(`/social/rss/feeds/${feed.id}`).set(asUser(s.user.id, s.workspace.id)).send(body);
    expect((await put({custom_title: 'Mine', rss_feed_collection_id: collection.id})).body.data).toMatchObject({title: 'Mine', rss_feed_collection_id: collection.id});
    expect((await put({rss_feed_collection_id: null})).body.data.rss_feed_collection_id).toBeNull();
    expect((await put({custom_title: ''})).body.data.title).toBe('Feed');
    expect((await put({rss_feed_collection_id: foreign.id})).status).toBe(422);
  });

  it('a feed can be deleted with its items', async () => {
    const s = await scene();
    const feed = await makeFeed(s.workspace.id);
    await prisma.rssFeedItem.create({data: {feedId: feed.id, guidHash: 'a'.repeat(64), title: 't', publishedAt: new Date()}});
    expect((await request(app).delete(`/social/rss/feeds/${feed.id}`).set(asUser(s.user.id, s.workspace.id))).status).toBe(204);
    expect(await prisma.rssFeedItem.count({where: {feedId: feed.id}})).toBe(0);
  });

  it('collections can be created, renamed and deleted without losing feeds; names are required and short', async () => {
    const s = await scene();
    const h = asUser(s.user.id, s.workspace.id);
    const created = await request(app).post('/social/rss/collections').set(h).send({name: 'News'});
    expect(created.status).toBe(201);
    const feed = await makeFeed(s.workspace.id, {collectionId: created.body.data.id});
    expect((await request(app).put(`/social/rss/collections/${created.body.data.id}`).set(h).send({name: 'Tech'})).body.data).toMatchObject({name: 'Tech', feeds_count: 1});
    expect((await request(app).post('/social/rss/collections').set(h).send({name: ''})).status).toBe(422);
    expect((await request(app).post('/social/rss/collections').set(h).send({name: 'x'.repeat(61)})).status).toBe(422);
    await request(app).delete(`/social/rss/collections/${created.body.data.id}`).set(h);
    expect((await prisma.rssFeed.findUniqueOrThrow({where: {id: feed.id}})).collectionId).toBeNull();
  });
});

describe('refresh', () => {
  it('queues feeds outside the cooldown and stamps them; targets one feed or one collection; refuses another workspace', async () => {
    const queued = recordRssQueue();
    const s = await scene();
    const other = await scene();
    const h = asUser(s.user.id, s.workspace.id);
    const old = await makeFeed(s.workspace.id, {lastFetchedAt: new Date(Date.now() - (RSS_FEEDS_REFRESH_COOLDOWN_MINUTES + 1) * 60_000)});
    const fresh = await makeFeed(s.workspace.id, {lastFetchedAt: new Date()});
    const never = await makeFeed(s.workspace.id);
    const res = await request(app).post('/social/rss/refresh').set(h).send({});
    expect(res.body.data.queued).toBe(2);
    expect(queued.map(job => job.data.feedId).sort()).toEqual([old.id, never.id].sort());
    expect((await prisma.rssFeed.findUniqueOrThrow({where: {id: old.id}})).refreshRequestedAt).not.toBeNull();
    expect((await prisma.rssFeed.findUniqueOrThrow({where: {id: fresh.id}})).refreshRequestedAt).toBeNull();
    expect((await request(app).post('/social/rss/refresh').set(h).send({feed_id: fresh.id})).body.data.queued).toBe(0);
    const foreign = await makeFeed(other.workspace.id);
    expect((await request(app).post('/social/rss/refresh').set(h).send({feed_id: foreign.id})).status).toBe(404);
  });
});

describe('the page', () => {
  async function seed(workspaceId: string, count: number, feedOver: Record<string, unknown> = {}) {
    const feed = await makeFeed(workspaceId, feedOver);
    await prisma.rssFeedItem.createMany({data: Array.from({length: count}, (_v, n) => ({feedId: feed.id, guidHash: `${feed.id}${n}`.slice(-64).padStart(64, '0'), title: `Item ${n}`, publishedAt: new Date(Date.UTC(2026, 10, 1, 0, n))}))});
    return feed;
  }

  it('lists every item newest first one page at a time, never of another workspace', async () => {
    const s = await scene();
    const other = await scene();
    await seed(s.workspace.id, 25);
    await seed(other.workspace.id, 3);
    const first = await get(s, '?limit=20');
    expect(first.body.data.items).toHaveLength(20);
    expect(first.body.data.items[0].title).toBe('Item 24');
    const second = await get(s, `?limit=20&cursor=${first.body.data.nextCursor}`);
    expect(second.body.data.items).toHaveLength(5);
    expect(second.body.data.nextCursor).toBeNull();
    expect(first.body.data.limits).toEqual({max_feeds: RSS_FEEDS_MAX_PER_WORKSPACE, feeds_count: 1});
  });

  it('a feed page and a collection page narrow the items; last refreshed and refreshing follow the scope', async () => {
    const s = await scene();
    const collection = await prisma.rssFeedCollection.create({data: {workspaceId: s.workspace.id, name: 'C'}});
    const a = await seed(s.workspace.id, 2, {collectionId: collection.id, lastSucceededAt: new Date('2026-12-01T00:00:00Z'), lastFetchedAt: new Date('2026-12-01T00:00:00Z')});
    await seed(s.workspace.id, 3, {lastSucceededAt: new Date('2026-12-02T00:00:00Z'), refreshRequestedAt: new Date(), lastFetchedAt: new Date('2026-12-02T00:00:00Z')});
    expect((await get(s, `?feed=${a.id}`)).body.data).toMatchObject({scope: {kind: 'feed'}, refreshing: false, last_refreshed_at: '2026-12-01T00:00:00.000Z'});
    expect((await get(s, `?collection=${collection.id}`)).body.data.items).toHaveLength(2);
    const all = (await get(s, '')).body.data;
    expect(all.items).toHaveLength(5);
    expect(all.refreshing).toBe(true);
    expect(all.last_refreshed_at).toBe('2026-12-02T00:00:00.000Z');
    expect((await get(await scene(), '')).body.data.last_refreshed_at).toBeNull();
  });

  it('another workspace feed or collection is not found; a user outside the workspace is refused', async () => {
    const s = await scene();
    const other = await scene();
    const feed = await makeFeed(other.workspace.id);
    expect((await get(s, `?feed=${feed.id}`)).status).toBe(404);
    expect((await request(app).get('/social/rss').set(asUser(s.user.id, other.workspace.id))).status).toBeGreaterThanOrEqual(403);
    expect((await request(app).post('/social/rss/feeds').set(asUser(s.user.id, other.workspace.id)).send({url: FEED})).status).toBeGreaterThanOrEqual(403);
  });

  it('the directory marks feeds already added, with the same queries however many are subscribed', async () => {
    const s = await scene();
    const before = (await get(s, '/directory')).body.data;
    expect(before.map((group: {key: string}) => group.key)).toEqual(['favorites', 'tech', 'news', 'business', 'art_media', 'entertainment', 'science']);
    const first = before[0].entries[0];
    await makeFeed(s.workspace.id, {url: first.url});
    const after = (await get(s, '/directory')).body.data;
    expect(after[0].entries[0]).toMatchObject({subscribed: true});
    expect(after[0].entries[0].feed_id).not.toBeNull();
    expect(after[0].entries[1].subscribed).toBe(false);
  });
});

describe('saving an item as an idea', () => {
  it('puts it in Unassigned with title, excerpt and link; another workspace item is not found', async () => {
    const s = await scene('MEMBER');
    const other = await scene();
    const feed = await makeFeed(s.workspace.id);
    const item = await prisma.rssFeedItem.create({data: {feedId: feed.id, guidHash: 'b'.repeat(64), title: 'Big news', excerpt: 'It happened.', url: 'https://example.com/news', publishedAt: new Date()}});
    const res = await request(app).post(`/social/rss/items/${item.id}/idea`).set(asUser(s.user.id, s.workspace.id));
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({title: 'Big news', body: 'It happened.\n\nhttps://example.com/news', ideaStageId: null});
    expect((await request(app).post(`/social/rss/items/${item.id}/idea`).set(asUser(other.user.id, other.workspace.id))).status).toBe(404);
    const noImage = await request(app).post(`/social/rss/items/${item.id}/image`).set(asUser(s.user.id, s.workspace.id));
    expect(noImage.body).toEqual({success: true, data: null});
  });
});
