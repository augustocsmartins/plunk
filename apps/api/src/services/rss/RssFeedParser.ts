/** Reads RSS 2.0, RSS 1.0 (RDF), Atom and JSON Feed from the body, whatever the content type said (TryPost `RssFeedParser`). */
import {absoluteUrl, feedTitle, normalizeItem, type RawItem} from './RssFeedItemNormalizer.js';
import type {ParsedFeed, ParsedFeedItem} from './types.js';
import {element, elements, innerXml, InvalidFeedError, parseXml, textOf, type XmlElement} from './XmlLite.js';

export {InvalidFeedError};

const ATOM = 'http://www.w3.org/2005/Atom';
const RSS1 = 'http://purl.org/rss/1.0/';
const CONTENT = 'http://purl.org/rss/1.0/modules/content/';
const DC = 'http://purl.org/dc/elements/1.1/';
const MEDIA = 'http://search.yahoo.com/mrss/';
const JSON_FEED_VERSION = 'https://jsonfeed.org/version/1';
const DISCOVERABLE_TYPES = ['application/rss+xml', 'application/atom+xml', 'application/feed+json', 'application/json'];

function mediaImages(item: XmlElement): string[] {
  const groups = [item, ...elements(item, 'group', MEDIA)];
  const candidates: string[] = [];
  for (const group of groups) for (const thumbnail of elements(group, 'thumbnail', MEDIA)) candidates.push(thumbnail.attrs.url ?? '');
  for (const group of groups) {
    for (const content of elements(group, 'content', MEDIA)) {
      const medium = (content.attrs.medium ?? '').toLowerCase();
      const type = (content.attrs.type ?? '').toLowerCase();
      if (medium === 'image' || type.startsWith('image/')) candidates.push(content.attrs.url ?? '');
    }
  }
  return candidates;
}

const compact = (items: Array<ParsedFeedItem | null>): ParsedFeedItem[] => items.filter((item): item is ParsedFeedItem => item !== null);

function parseRss(root: XmlElement, baseUrl: string): ParsedFeed {
  const rdf = root.name === 'RDF';
  const ns = rdf ? RSS1 : '';
  const channel = element(root, 'channel', ns);
  const nodes = rdf ? elements(root, 'item', ns) : elements(channel, 'item', ns);
  const items = nodes.map(item => {
    const candidates = mediaImages(item);
    for (const enclosure of elements(item, 'enclosure', ns)) if ((enclosure.attrs.type ?? '').toLowerCase().startsWith('image/')) candidates.push(enclosure.attrs.url ?? '');
    const dc = (name: string) => textOf(element(item, name, DC));
    const raw: RawItem = {
      guid: textOf(element(item, 'guid', ns)),
      title: textOf(element(item, 'title', ns)),
      url: textOf(element(item, 'link', ns)),
      html: textOf(element(item, 'encoded', CONTENT)) ?? textOf(element(item, 'description', ns)),
      imageCandidates: candidates,
      author: textOf(element(item, 'author', ns)) ?? dc('creator'),
      dates: [textOf(element(item, 'pubDate', ns)), dc('date')],
    };
    return normalizeItem(raw, baseUrl);
  });
  return {format: 'rss', title: feedTitle(textOf(element(channel, 'title', ns)), baseUrl), siteUrl: absoluteUrl(textOf(element(channel, 'link', ns)), baseUrl), items: compact(items)};
}

function alternateLink(el: XmlElement): string | null {
  let withoutRel: string | null = null;
  for (const link of elements(el, 'link', ATOM)) {
    const href = (link.attrs.href ?? '').trim();
    if (href === '') continue;
    if (link.attrs.rel === undefined) {
      withoutRel ??= href;
      continue;
    }
    if (link.attrs.rel.trim().toLowerCase() === 'alternate') return href;
  }
  return withoutRel;
}

function atomContent(el: XmlElement | null): {html: string | null; text: string | null} | null {
  if (!el) return null;
  const type = (el.attrs.type ?? '').toLowerCase();
  if (type === 'xhtml') {
    const html = innerXml(el);
    return html.trim() === '' ? null : {html, text: null};
  }
  const value = textOf(el);
  if (value === null) return null;
  return type === 'html' || type === 'text/html' ? {html: value, text: null} : {html: null, text: value};
}

function parseAtom(root: XmlElement, baseUrl: string): ParsedFeed {
  const feedAuthor = textOf(element(element(root, 'author', ATOM), 'name', ATOM));
  const items = elements(root, 'entry', ATOM).map(entry => {
    const candidates = mediaImages(entry);
    for (const link of elements(entry, 'link', ATOM)) {
      if ((link.attrs.rel ?? '').toLowerCase() === 'enclosure' && (link.attrs.type ?? '').toLowerCase().startsWith('image/')) candidates.push(link.attrs.href ?? '');
    }
    const content = atomContent(element(entry, 'content', ATOM)) ?? atomContent(element(entry, 'summary', ATOM));
    const raw: RawItem = {
      guid: textOf(element(entry, 'id', ATOM)),
      title: textOf(element(entry, 'title', ATOM)),
      url: alternateLink(entry),
      html: content?.html ?? null,
      text: content?.text ?? null,
      imageCandidates: candidates,
      author: textOf(element(element(entry, 'author', ATOM), 'name', ATOM)) ?? feedAuthor,
      dates: [textOf(element(entry, 'published', ATOM)), textOf(element(entry, 'updated', ATOM))],
    };
    return normalizeItem(raw, baseUrl);
  });
  return {format: 'atom', title: feedTitle(textOf(element(root, 'title', ATOM)), baseUrl), siteUrl: absoluteUrl(alternateLink(root), baseUrl), items: compact(items)};
}

const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function parseJsonFeed(body: string, baseUrl: string): ParsedFeed {
  let feed: unknown;
  try {
    feed = JSON.parse(body);
  } catch {
    throw new InvalidFeedError();
  }
  const data = record(feed);
  const version = str(data?.version);
  if (!data || version === null || !version.startsWith(JSON_FEED_VERSION) || !Array.isArray(data.items)) throw new InvalidFeedError();
  const items = data.items.map(entry => {
    const item = record(entry);
    if (!item) return null;
    const id = item.id;
    const authors = Array.isArray(item.authors) ? record(item.authors[0]) : null;
    return normalizeItem(
      {
        guid: typeof id === 'number' ? String(id) : typeof id === 'string' ? id : null,
        title: str(item.title),
        url: str(item.url) ?? str(item.external_url),
        html: str(item.content_html),
        text: str(item.content_text) ?? str(item.summary),
        imageCandidates: [str(item.image), str(item.banner_image)],
        author: str(authors?.name) ?? str(record(item.author)?.name),
        dates: [str(item.date_published), str(item.date_modified)],
      },
      baseUrl,
    );
  });
  return {format: 'json_feed', title: feedTitle(str(data.title), baseUrl), siteUrl: absoluteUrl(str(data.home_page_url), baseUrl), items: compact(items)};
}

export function parseFeed(body: string, baseUrl: string): ParsedFeed {
  const trimmed = body.replace(/^\uFEFF/, '').trimStart();
  if (trimmed.startsWith('{')) return parseJsonFeed(trimmed, baseUrl);
  if (!trimmed.startsWith('<')) throw new InvalidFeedError();
  const root = parseXml(trimmed);
  if (root.name === 'rss' || root.name === 'RDF') return parseRss(root, baseUrl);
  if (root.name === 'feed' && root.ns === ATOM) return parseAtom(root, baseUrl);
  throw new InvalidFeedError();
}

/** The attributes of an html tag, by lower-cased name. */
export function tagAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of tag.matchAll(/([^\s=/<>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) attrs[match[1]!.toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  return attrs;
}

/** The address of the first feed an html page links to (`<link rel="alternate" type="...">`), in document order. */
export function discoverFeed(html: string, baseUrl: string): string | null {
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = tagAttributes(match[0]);
    if (attrs.rel === undefined || attrs.href === undefined) continue;
    const rel = attrs.rel.trim().toLowerCase().split(/\s+/);
    const type = (attrs.type ?? '').split(';')[0]!.trim().toLowerCase();
    const href = attrs.href.trim();
    if (rel.includes('alternate') && DISCOVERABLE_TYPES.includes(type) && href !== '') {
      const resolved = absoluteUrl(href.replace(/&amp;/g, '&'), baseUrl);
      if (resolved !== null) return resolved;
    }
  }
  return null;
}
