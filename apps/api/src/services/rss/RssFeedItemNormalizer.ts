/** Turns what a feed says into what an item stores (TryPost `RssFeedItemNormalizer`): clean text, absolute https images, bounded lengths. */
import type {ParsedFeedItem} from './types.js';

export const MAX_URL_LENGTH = 2048;
const MAX_TITLE_LENGTH = 255;
const MAX_EXCERPT_LENGTH = 300;
const FALLBACK_TITLE_LENGTH = 80;
const BLOCK_TAGS = /<(?:\/?(?:p|div|li|ul|ol|h[1-6]|blockquote|pre|tr|td|th|section|article|figure|figcaption|table)\b[^>]*|br\b[^>]*|hr\b[^>]*)>/gi;

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', euro: '€', laquo: '«', raquo: '»', middot: '·', deg: '°', times: '×',
};

/** `html_entity_decode` for the entities feeds actually use: numeric ones and the common named ones. */
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (match, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1]!.toLowerCase() === 'x' ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : match;
    }
    return NAMED[ref.toLowerCase()] ?? match;
  });
}

export const squish = (value: string): string => value.replace(/[\s\u00a0]+/g, ' ').trim();
const stripTags = (value: string): string => value.replace(/<[^>]*>/g, '');
const chars = (value: string): string[] => [...value];

const textFromHtml = (html: string): string =>
  squish(decodeEntities(stripTags(html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(BLOCK_TAGS, ' '))));

function truncate(value: string, limit: number, end: string): string {
  const all = chars(value);
  return all.length <= limit ? value : `${all.slice(0, limit - end.length).join('').trimEnd()}${end}`;
}

const nonEmpty = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/** Absolute http(s) address no longer than the column, or null. */
export function absoluteUrl(value: unknown, baseUrl: string): string | null {
  const text = nonEmpty(value);
  if (text === null) return null;
  let resolved: URL;
  try {
    resolved = new URL(text, baseUrl);
  } catch {
    return null;
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
  // An address that was already absolute is kept as written (no added slash, no re-encoding), as `UriResolver` does.
  const href = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : resolved.toString();
  return chars(href).length > MAX_URL_LENGTH ? null : href;
}

function firstImageSource(html: string): string | null {
  if (!/<img/i.test(html)) return null;
  const match = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(html);
  return nonEmpty(decodeEntities(match?.[1] ?? match?.[2] ?? ''));
}

function image(candidates: unknown[], html: string | null, baseUrl: string): string | null {
  const all = [...candidates];
  if (html !== null) all.push(firstImageSource(html));
  for (const candidate of all) {
    const url = absoluteUrl(candidate, baseUrl);
    if (url !== null && url.toLowerCase().startsWith('https://')) return url;
  }
  return null;
}

function date(values: unknown[]): Date | null {
  for (const value of values) {
    const text = nonEmpty(value);
    if (text === null) continue;
    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

export interface RawItem {
  guid?: string | null;
  title?: string | null;
  url?: string | null;
  html?: string | null;
  text?: string | null;
  imageCandidates?: unknown[];
  author?: string | null;
  dates?: unknown[];
}

export function normalizeItem(raw: RawItem, baseUrl: string): ParsedFeedItem | null {
  const url = absoluteUrl(raw.url, baseUrl);
  const html = nonEmpty(raw.html);
  let excerpt: string | null = html !== null ? textFromHtml(html) : squish(raw.text ?? '');
  excerpt = excerpt === '' ? null : truncate(excerpt, MAX_EXCERPT_LENGTH, '…');
  let title = squish(decodeEntities(stripTags(raw.title ?? '')));
  if (title === '' && excerpt !== null) title = chars(excerpt).slice(0, FALLBACK_TITLE_LENGTH).join('').trimEnd();
  if (title === '' && url === null && excerpt === null) return null;
  if (title === '') title = url ?? '';
  const author = squish(decodeEntities(stripTags(raw.author ?? '')));
  return {
    guid: nonEmpty(raw.guid) ?? url,
    title: chars(title).slice(0, MAX_TITLE_LENGTH).join(''),
    url,
    excerpt,
    imageUrl: image(raw.imageCandidates ?? [], html, baseUrl),
    author: author === '' ? null : chars(author).slice(0, MAX_TITLE_LENGTH).join(''),
    publishedAt: date(raw.dates ?? []),
  };
}

export function feedTitle(title: string | null | undefined, baseUrl: string): string {
  let text = squish(decodeEntities(stripTags(title ?? '')));
  if (text === '') {
    try {
      text = new URL(baseUrl).hostname;
    } catch {
      text = '';
    }
  }
  return chars(text).slice(0, MAX_TITLE_LENGTH).join('');
}
