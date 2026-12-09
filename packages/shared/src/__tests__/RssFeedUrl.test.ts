import {describe, expect, it} from 'vitest';

import {rssFeedUrlIdentity} from '../rss-feed-url.js';

describe('rssFeedUrlIdentity (TryPost RssFeedUrlTest)', () => {
  it.each([
    ['http, uppercase host, trailing slash', 'http://Example.COM/feed/'],
    ['https', 'https://example.com/feed'],
    ['https default port', 'https://example.com:443/feed'],
    ['http default port', 'http://example.com:80/feed'],
    ['fragment', 'https://example.com/feed#top'],
    ['userinfo', 'https://user:pw@example.com/feed'],
    ['trailing dot host', 'https://example.com./feed'],
    ['dot segments', 'https://example.com/a/../feed'],
  ])('url variants of one feed share an identity: %s', (_name, url) => {
    expect(rssFeedUrlIdentity(url)).toBe('example.com/feed');
  });

  it.each([
    ['query', 'https://example.com/feed?format=rss'],
    ['path case', 'https://example.com/Feed'],
    ['www', 'https://www.example.com/feed'],
    ['custom port', 'https://example.com:8443/feed'],
  ])('meaningful differences produce a distinct identity: %s', (_name, url) => {
    expect(rssFeedUrlIdentity(url)).not.toBe('example.com/feed');
  });

  it('keeps the query string and a custom port', () => {
    expect(rssFeedUrlIdentity('https://example.com/feed?format=rss')).toBe('example.com/feed?format=rss');
    expect(rssFeedUrlIdentity('https://example.com:8443/feed')).toBe('example.com:8443/feed');
  });

  it.each(['https://example.com', 'https://example.com/'])('an empty path and the root path are the root: %s', url => {
    expect(rssFeedUrlIdentity(url)).toBe('example.com/');
  });
});
