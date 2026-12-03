/** TryPost `RssFeedFetcherTest`: SSRF guard on every hop, size cap, discovery with one hop and a time budget. */
import {describe, expect, it, vi} from 'vitest';

import {RSS_FEEDS_MAX_RESPONSE_BYTES} from '../../../app/constants.js';
import {fetchFeed, RssFeedFetchError} from '../RssFeedFetcher.js';
import {rssBody, useFeedNet} from './support';

const {net} = useFeedNet();
const FEED = 'https://example.com/feed.xml';
const rejected = async (promise: Promise<unknown>) => (await promise.then(() => null, (error: RssFeedFetchError) => error)) as RssFeedFetchError;
const page = (href: string) => `<html><head><link rel="alternate" type="application/rss+xml" href="${href}"></head></html>`;

describe('fetchFeed', () => {
  it.each(['http://localhost/feed', 'https://169.254.169.254/latest/meta-data', 'http://10.0.0.1/feed', 'http://[::1]/feed'])('refuses private and metadata hosts before any request: %s', async url => {
    expect((await rejected(fetchFeed(url))).errorKey).toBe('blocked_url');
    expect(net().requests).toEqual([]);
  });

  it('refuses a host whose name resolves to a private address', async () => {
    net().privateHosts.add('internal.example.com');
    expect((await rejected(fetchFeed('https://internal.example.com/feed'))).errorKey).toBe('blocked_url');
    expect(net().requests).toEqual([]);
  });

  it('a redirect to a private host is unreachable and never followed', async () => {
    net().privateHosts.add('internal.example.com');
    net().routes.set(FEED, {status: 302, headers: {location: 'https://internal.example.com/feed'}});
    expect((await rejected(fetchFeed(FEED))).errorKey).toBe('unreachable');
    expect(net().requests).toEqual([`93.184.216.34 ${FEED}`]);
  });

  it('a body over the size cap is unreachable', async () => {
    net().routes.set(FEED, {body: 'x'.repeat(RSS_FEEDS_MAX_RESPONSE_BYTES + 1)});
    expect((await rejected(fetchFeed(FEED))).errorKey).toBe('unreachable');
  });

  it('a failing response is unreachable', async () => {
    net().routes.set(FEED, {status: 500, body: 'oops'});
    expect((await rejected(fetchFeed(FEED))).errorKey).toBe('unreachable');
    expect((await rejected(fetchFeed('https://example.com/missing'))).errorKey).toBe('unreachable');
  });

  it('a transport failure is unreachable', async () => {
    net().routes.set(FEED, new Error('socket hang up'));
    expect((await rejected(fetchFeed(FEED))).errorKey).toBe('unreachable');
  });

  it('adds https to an address written without a scheme', async () => {
    net().routes.set(FEED, {body: rssBody('Bare')});
    expect((await fetchFeed('example.com/feed.xml')).feed.title).toBe('Bare');
  });

  it('returns the final url after a redirect', async () => {
    net().routes.set('https://example.com/old', {status: 301, headers: {location: '/feed.xml'}});
    net().routes.set(FEED, {body: rssBody('Moved')});
    const fetched = await fetchFeed('https://example.com/old');
    expect(fetched.url).toBe(FEED);
    expect(fetched.feed.title).toBe('Moved');
  });

  it('parses a JSON Feed served as html', async () => {
    net().routes.set(FEED, {headers: {'content-type': 'text/html'}, body: JSON.stringify({version: 'https://jsonfeed.org/version/1', title: 'J', items: [{id: '1', title: 'A', url: 'https://example.com/a'}]})});
    expect((await fetchFeed(FEED)).feed.format).toBe('json_feed');
  });

  it('inflates a gzip body under the same cap', async () => {
    const {gzipSync} = await import('node:zlib');
    net().routes.set(FEED, {headers: {'content-encoding': 'gzip'}, body: gzipSync(Buffer.from(rssBody('Zipped')))});
    expect((await fetchFeed(FEED)).feed.title).toBe('Zipped');
    net().routes.set(FEED, {headers: {'content-encoding': 'gzip'}, body: gzipSync(Buffer.alloc(RSS_FEEDS_MAX_RESPONSE_BYTES + 10, 'a'))});
    expect((await rejected(fetchFeed(FEED))).errorKey).toBe('unreachable');
  });

  it('discovers the feed of an html page when allowed', async () => {
    net().routes.set('https://example.com/blog/', {body: page('/feed.xml')});
    net().routes.set(FEED, {body: rssBody('Discovered')});
    const fetched = await fetchFeed('https://example.com/blog/', true);
    expect(fetched.url).toBe(FEED);
    expect(fetched.feed.title).toBe('Discovered');
  });

  it('an html page is not a feed without discovery', async () => {
    net().routes.set('https://example.com/blog/', {body: page('/feed.xml')});
    expect((await rejected(fetchFeed('https://example.com/blog/'))).errorKey).toBe('not_a_feed');
    expect(net().requests).toHaveLength(1);
  });

  it('an html page without a feed link is not a feed even with discovery', async () => {
    net().routes.set('https://example.com/blog/', {body: '<html><head></head></html>'});
    expect((await rejected(fetchFeed('https://example.com/blog/', true))).errorKey).toBe('not_a_feed');
  });

  it('a discovered link that is not a feed either stops after one hop', async () => {
    net().routes.set('https://example.com/blog/', {body: page('/second')});
    net().routes.set('https://example.com/second', {body: page('/third')});
    expect((await rejected(fetchFeed('https://example.com/blog/', true))).errorKey).toBe('not_a_feed');
    expect(net().requests).toHaveLength(2);
  });

  it('a discovered feed on a private host is blocked and never requested', async () => {
    net().privateHosts.add('internal.example.com');
    net().routes.set('https://example.com/blog/', {body: page('https://internal.example.com/feed.xml')});
    expect((await rejected(fetchFeed('https://example.com/blog/', true))).errorKey).toBe('blocked_url');
    expect(net().requests).toHaveLength(1);
  });

  it('discovery is skipped once the time budget is spent', async () => {
    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(new Date('2026-12-03T10:00:00Z'));
    const {setGetTransport} = await import('../SafeFetch.js');
    setGetTransport(async ({endpoint}) => {
      net().requests.push(endpoint.url.toString());
      vi.setSystemTime(new Date('2026-12-03T10:01:00Z'));
      return {status: 200, headers: {}, body: Buffer.from(page('/feed.xml')), truncated: false};
    });
    expect((await rejected(fetchFeed('https://example.com/blog/', true))).errorKey).toBe('not_a_feed');
    expect(net().requests).toEqual(['https://example.com/blog/']);
  });

  it('a redirect after the time budget is spent is not followed', async () => {
    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(new Date('2026-12-03T10:00:00Z'));
    const {setGetTransport} = await import('../SafeFetch.js');
    setGetTransport(async ({endpoint}) => {
      net().requests.push(endpoint.url.toString());
      vi.setSystemTime(new Date('2026-12-03T10:01:00Z'));
      return {status: 302, headers: {location: '/feed.xml'}, body: Buffer.alloc(0), truncated: false};
    });
    expect((await rejected(fetchFeed('https://example.com/old'))).errorKey).toBe('unreachable');
    expect(net().requests).toEqual(['https://example.com/old']);
  });

  it('an address longer than the column is unreachable', async () => {
    expect((await rejected(fetchFeed(`https://example.com/${'a'.repeat(2100)}`))).errorKey).toBe('unreachable');
    expect(net().requests).toEqual([]);
  });
});
