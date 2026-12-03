/** TryPost `RssFeedParserTest` (fixtures written inline): RSS 2.0, RSS 1.0, Atom and JSON Feed, images, safety against hostile XML, discovery. */
import {describe, expect, it} from 'vitest';

import {discoverFeed, InvalidFeedError, parseFeed} from '../RssFeedParser.js';

const BASE = 'https://changelog.announcekit.app/rss.xml';
const KB_URL = 'https://changelog.announcekit.app/knowledge-base-beta-is-here---want-in-j4YNy';
const KB_IMAGE = 'https://img.announcekit.app/ebff770ecce2db3fb0af61c177f52901?s=c1aafb253bb356c315969b190b9d085f';
const LONG_TEXT = 'Your changelog just got a new best friend. 👀 We’re launching the Knowledge Base, a new way to keep your docs next to your updates &amp; announcements. '.repeat(3);

const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/">
<channel><title>AnnounceKit Product Updates</title><link>https://changelog.announcekit.app</link>
<item><guid>445968</guid><title>🚀 Knowledge Base beta is here - want in?</title><link>${KB_URL}</link><pubDate>Thu, 13 Aug 2026 18:05:36 +0000</pubDate>
<description><![CDATA[<div class="cta-button">x</div><p><img src="${KB_IMAGE}"/>${LONG_TEXT}</p>]]></description></item>
<item><guid>2</guid><title>Second</title><link>https://changelog.announcekit.app/two</link><description>Plain &amp;amp; simple</description></item>
<item><guid>3</guid><title>Third</title></item>
</channel></rss>`;

const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"><title>Atom Title</title><link rel="self" href="https://example.net/atom.xml"/><link rel="alternate" href="https://example.net/"/>
<author><name>Feed Author</name></author>
<entry><id>tag:example.net,2026:1</id><title>Published wins</title><link rel="enclosure" type="image/jpeg" href="https://example.net/one.jpg"/><link rel="alternate" href="https://example.net/entries/one"/><link href="https://example.net/other"/>
<updated>2026-09-12T09:00:00Z</updated><published>2026-09-10T09:00:00Z</published><author><name>Grace Hopper</name></author><summary>Short summary.</summary></entry>
<entry><id>tag:example.net,2026:2</id><title>Second</title><link href="https://example.net/entries/two"/><updated>2026-09-16T09:00:00Z</updated>
<content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>XHTML <b>content</b></p></div></content></entry></feed>`;

describe('RssFeedParser', () => {
  it('parses an RSS 2.0 feed', () => {
    const feed = parseFeed(rss, BASE);
    const [first, second, third] = feed.items;
    expect(feed).toMatchObject({format: 'rss', title: 'AnnounceKit Product Updates', siteUrl: 'https://changelog.announcekit.app'});
    expect(feed.items).toHaveLength(3);
    expect(first).toMatchObject({guid: '445968', url: KB_URL, title: '🚀 Knowledge Base beta is here - want in?', imageUrl: KB_IMAGE, author: null});
    expect(first!.publishedAt!.toISOString()).toBe('2026-08-13T18:05:36.000Z');
    expect(second!.imageUrl).toBeNull();
    expect(third!.imageUrl).toBeNull();
    for (const item of [first!, second!]) {
      expect([...item.excerpt!].length).toBeLessThanOrEqual(300);
      expect(item.excerpt).not.toContain('<');
      expect(item.excerpt).not.toContain('&amp;');
    }
    expect(first!.excerpt).not.toContain('cta-button');
    expect(first!.excerpt!.startsWith('x Your changelog just got a new best friend. 👀 We’re launching')).toBe(true);
    expect(first!.excerpt!.endsWith('…')).toBe(true);
  });

  it('parses an Atom feed preferring published, rel alternate and the entry author', () => {
    const feed = parseFeed(atom, 'https://example.net/atom.xml');
    const [first, second] = feed.items;
    expect(feed).toMatchObject({format: 'atom', title: 'Atom Title', siteUrl: 'https://example.net/'});
    expect(first).toMatchObject({title: 'Published wins', url: 'https://example.net/entries/one', guid: 'tag:example.net,2026:1', author: 'Grace Hopper', imageUrl: 'https://example.net/one.jpg', excerpt: 'Short summary.'});
    expect(first!.publishedAt!.toISOString()).toBe('2026-09-10T09:00:00.000Z');
    expect(second).toMatchObject({author: 'Feed Author', excerpt: 'XHTML content', url: 'https://example.net/entries/two'});
    expect(second!.publishedAt!.toISOString()).toBe('2026-09-16T09:00:00.000Z');
  });

  it('parses a JSON Feed', () => {
    const body = JSON.stringify({version: 'https://jsonfeed.org/version/1.1', title: 'JSON', home_page_url: 'https://example.io', items: [
      {id: 'a', url: 'https://example.io/a', title: 'A', content_html: '<p>Body</p>', image: 'https://example.io/image-1.jpg', authors: [{name: 'Katherine Johnson'}], date_published: '2026-09-05T08:00:00Z'},
      {id: 'b', external_url: 'https://elsewhere.example.com/story', title: 'B', banner_image: '/banner-2.jpg', author: {name: 'Legacy Author'}},
      {id: 'c', content_text: 'x'.repeat(120)},
    ]});
    const feed = parseFeed(body, 'https://example.io/feed.json');
    const [a, b, c] = feed.items;
    expect(feed).toMatchObject({format: 'json_feed', title: 'JSON', siteUrl: 'https://example.io'});
    expect(a).toMatchObject({imageUrl: 'https://example.io/image-1.jpg', author: 'Katherine Johnson', excerpt: 'Body'});
    expect(b).toMatchObject({imageUrl: 'https://example.io/banner-2.jpg', url: 'https://elsewhere.example.com/story', author: 'Legacy Author', publishedAt: null});
    expect(c!.title).toBe('x'.repeat(80));
  });

  it('casts a numeric JSON Feed id to a string and ignores a string tags field', () => {
    const body = JSON.stringify({version: 'https://jsonfeed.org/version/1', title: 'Quirks', items: [{id: 445968, url: 'https://example.com/a', title: 'Numeric id', tags: '[]', content_html: '<p>Body</p>'}]});
    expect(parseFeed(body, 'https://example.com/feed.json').items[0]).toMatchObject({guid: '445968', title: 'Numeric id', excerpt: 'Body'});
  });

  it('parses RSS 1.0 with Dublin Core fields', () => {
    const body = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <channel><title>Example RDF Feed</title><link>https://example.org/</link></channel>
      <item><title>First RDF post</title><link>https://example.org/posts/first</link><description>A plain &amp; simple description.</description><dc:creator>Ada Lovelace</dc:creator><dc:date>2026-09-01T08:00:00+00:00</dc:date></item></rdf:RDF>`;
    const feed = parseFeed(body, 'https://example.org/index.rdf');
    expect(feed).toMatchObject({format: 'rss', title: 'Example RDF Feed', siteUrl: 'https://example.org/'});
    expect(feed.items[0]).toMatchObject({title: 'First RDF post', url: 'https://example.org/posts/first', guid: 'https://example.org/posts/first', excerpt: 'A plain & simple description.', author: 'Ada Lovelace'});
    expect(feed.items[0]!.publishedAt!.toISOString()).toBe('2026-09-01T08:00:00.000Z');
  });

  it('picks images in media, enclosure, inline order and resolves relative urls', () => {
    const body = `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>M</title><link>/</link>
      <item><guid>item-a</guid><title>A</title><media:thumbnail url="https://cdn.example.com/a-thumb.jpg"/><media:content url="https://cdn.example.com/a-content.jpg" medium="image"/></item>
      <item><title>B</title><media:group><media:content url="https://cdn.example.com/b-content.jpg" type="image/jpeg"/></media:group></item>
      <item><title>C</title><enclosure url="https://cdn.example.com/c-enclosure.png" type="image/png"/><description>&lt;img src="https://cdn.example.com/c-inline.png"&gt;</description></item>
      <item><title>D</title><link>/posts/d</link><description>&lt;img src="/images/d.png"&gt;</description></item>
      <item><title>${'t'.repeat(300)}</title><enclosure url="http://insecure.example.com/e.jpg" type="image/jpeg"/></item></channel></rss>`;
    const feed = parseFeed(body, 'https://example.com/feed.xml');
    const [a, b, c, d, e] = feed.items;
    expect(feed.siteUrl).toBe('https://example.com/');
    expect([a!.imageUrl, b!.imageUrl, c!.imageUrl, d!.imageUrl, e!.imageUrl]).toEqual(['https://cdn.example.com/a-thumb.jpg', 'https://cdn.example.com/b-content.jpg', 'https://cdn.example.com/c-enclosure.png', 'https://example.com/images/d.png', null]);
    expect(a!.guid).toBe('item-a');
    expect(d).toMatchObject({url: 'https://example.com/posts/d', guid: 'https://example.com/posts/d'});
    expect(e).toMatchObject({url: null, guid: null});
    expect([...e!.title]).toHaveLength(255);
  });

  it.each([['json feed', JSON.stringify({version: 'https://jsonfeed.org/version/1', title: 'J', items: []}), 'json_feed'], ['rss', rss, 'rss'], ['atom', atom, 'atom']])('detects the format from the body: %s', (_n, body, format) => {
    expect(parseFeed(body, 'https://example.com/feed')).toMatchObject({format});
  });

  it('accepts a UTF-8 BOM and leading whitespace', () => {
    expect(parseFeed(`\uFEFF\n  ${rss}`, BASE).items).toHaveLength(3);
  });

  it('never expands an external entity', () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss version="2.0"><channel><title>XXE</title><item><title>Leak&xxe;</title><description>Body&xxe;</description></item></channel></rss>`;
    const feed = parseFeed(xxe, 'https://example.com/feed');
    expect(feed.title).toBe('XXE');
    expect(feed.items[0]).toMatchObject({title: 'Leak', excerpt: 'Body'});
    expect(`${feed.title}${feed.items[0]!.title}${feed.items[0]!.excerpt}`).not.toContain('root:');
  });

  it('rejects an entity expansion bomb', () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;">]><rss version="2.0"><channel><title>&lol3;</title></channel></rss>`;
    expect(() => parseFeed(bomb, 'https://example.com/feed')).toThrow(InvalidFeedError);
  });

  it.each([
    ['malformed xml', '<rss version="2.0"><channel><title>x</channel></rss>'],
    ['malformed json', '{"version": "https://jsonfeed.org/version/1", "items": ['],
    ['json that is not a feed', '{"hello": "world"}'],
    ['html page', '<!doctype html><html><head><title>x</title></head><body><p>hi</p></body></html>'],
    ['plain text', 'hello world'],
    ['other xml', '<?xml version="1.0"?><sitemap><url/></sitemap>'],
    ['foreign feed element', '<feed xmlns="https://example.com/not-atom"><title>x</title></feed>'],
    ['json array', '[1, 2, 3]'],
  ])('rejects bodies that are not a feed: %s', (_n, body) => {
    expect(() => parseFeed(body, 'https://example.com/')).toThrow(InvalidFeedError);
  });

  it('a hostile nesting depth is refused, not recursed into', () => {
    expect(() => parseFeed(`<rss>${'<a>'.repeat(500)}${'</a>'.repeat(500)}</rss>`, 'https://example.com/')).toThrow(InvalidFeedError);
  });

  it('drops urls longer than the column allows', () => {
    const long = `https://example.com/${'a'.repeat(2048)}`;
    const body = `<?xml version="1.0"?><rss version="2.0"><channel><title>Long</title><link>${long}</link>
      <item><title>Long link</title><guid>g-1</guid><link>${long}</link><enclosure url="${long}.jpg" type="image/jpeg"/><description><![CDATA[<img src="https://example.com/ok.jpg">Body]]></description></item>
      <item><title>Ok link</title><link>https://example.com/ok</link></item></channel></rss>`;
    const feed = parseFeed(body, 'https://example.com/feed.xml');
    expect(feed.siteUrl).toBeNull();
    expect(feed.items[0]).toMatchObject({url: null, guid: 'g-1', imageUrl: 'https://example.com/ok.jpg'});
    expect(feed.items[1]!.url).toBe('https://example.com/ok');
  });
});

describe('discoverFeed', () => {
  const page = `<html><head><link rel="stylesheet" href="/a.css"><link rel="alternate" type="application/rss+xml" href="/feed.xml"><link rel="alternate" type="application/atom+xml" href="/atom.xml"></head></html>`;
  it('discovers the first feed link in document order', () => {
    expect(discoverFeed(page, 'https://blog.example.com/posts/')).toBe('https://blog.example.com/feed.xml');
  });
  it('discovers a plain application/json alternate', () => {
    expect(discoverFeed('<link rel="alternate" type="application/json" href="jsonfeed.json">', 'https://changelog.example.com/')).toBe('https://changelog.example.com/jsonfeed.json');
  });
  it.each(['application/rss+xml', 'application/atom+xml', 'application/feed+json', 'application/json'])('discovers each feed link type: %s', type => {
    expect(discoverFeed(`<html><head><link rel="alternate" type="${type}" href="feed"></head></html>`, 'https://example.com/blog/')).toBe('https://example.com/blog/feed');
  });
  it('discovers nothing on a page without a feed link', () => {
    expect(discoverFeed('<html><head><title>x</title><link rel="icon" href="/i.png"></head></html>', 'https://example.com/')).toBeNull();
  });
});
