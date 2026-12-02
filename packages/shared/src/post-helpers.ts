/**
 * Text and value helpers shared by the composer and the API, ported from TryPost
 * (`resources/js/lib/{characters,helpers,hashtags}.ts`, `App\Support\{Hashtags,UrlDetector}`),
 * so both sides measure a caption the same way.
 */

/** Characters as the server counts them: one per code point, so an emoji is one. */
export const characterCount = (text: string): number => Array.from(text).length;

/** PHP `trim()`'s default characters. */
const PHP_TRIM = /^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g;

/** The text a network measures: edges trimmed and three or more line breaks collapsed to two. */
export const displayText = (text: string): string => text.replace(/\n{3,}/g, '\n\n').replace(PHP_TRIM, '');

/** Characters a network's limit counts for this text. */
export const displayLength = (text: string): number => characterCount(displayText(text));

const INVISIBLE =
  '\\s\\0\\u{0085}\\u{00A0}\\u{00AD}\\u{034F}\\u{061C}\\u{115F}\\u{1160}\\u{17B4}\\u{17B5}\\u{180E}\\u{2000}-\\u{200F}\\u{202F}\\u{205F}\\u{2060}-\\u{2065}\\u{206A}-\\u{206F}\\u{3000}\\u{2800}\\u{3164}\\u{FEFF}\\u{FFA0}\\u{1D159}\\u{1D173}-\\u{1D17A}\\u{E0020}';
const BLANK = new RegExp(`^[${INVISIBLE}]*$`, 'u');

/** Whitespace and invisible characters count as nothing (Laravel `Str::trim()`). */
export const isBlankText = (text: string): boolean => BLANK.test(text);

/** Laravel's `blank()`: null, undefined, whitespace-only strings and empty arrays/objects. Numbers and booleans never are. */
export const blank = (value: unknown): boolean => {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.keys(value as object).length === 0;
  }
  return false;
};

export const filled = <T>(value: T): value is NonNullable<T> => !blank(value);

export const isString = (value: unknown): value is string => typeof value === 'string';

export const isNumber = (value: unknown): value is number => typeof value === 'number' && !Number.isNaN(value);

/** Laravel's `transform()`: the callback's result when the value is filled, else the fallback. */
export const transform = <T, R, F = null>(value: T, callback: (value: NonNullable<T>) => R, fallback: F = null as F): R | F =>
  filled(value) ? callback(value as NonNullable<T>) : fallback;

/** Laravel's `Number::clamp()`. */
export const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

/**
 * Hashtags as Instagram links them: `#` at the start or after a character that cannot be part of a word,
 * URL path or HTML entity, followed by letters, digits or `_` with at least one letter.
 */
const HASHTAG = '(?:^|[^\\p{L}\\p{N}_&#/])#(?=[\\p{N}_]*\\p{L})[\\p{L}\\p{N}_]+';

export function countHashtags(text: string): number {
  return Array.from(text.matchAll(new RegExp(HASHTAG, 'gu'))).length;
}

/** Drops every hashtag after the first `limit`, with the space before it. */
export function keepFirstHashtags(text: string, limit: number): string {
  let seen = 0;
  return text.replace(new RegExp(HASHTAG, 'gu'), match => {
    if (++seen <= limit) return match;
    const prefix = match.slice(0, match.indexOf('#'));
    return /^[^\S\r\n]$/u.test(prefix) ? '' : prefix;
  });
}

const URL_PATTERN = /(https?:\/\/[^\s]+)/u;

/** Trailing sentence punctuation and an unmatched closing paren are almost never part of a URL. */
export function trimTrailingUrlPunctuation(url: string): string {
  let trimmed = url;
  if (/[.,;:!?]$/.test(trimmed)) trimmed = trimmed.slice(0, -1);
  if (trimmed.endsWith(')') && !trimmed.includes('(')) trimmed = trimmed.slice(0, -1);
  return trimmed;
}

export function firstUrl(text: string): string | null {
  const match = URL_PATTERN.exec(text);
  return match ? trimTrailingUrlPunctuation(match[0]) : null;
}

/** A `<` that opens no tag is text the person typed (`ContentSanitizer::escapeTypedBrackets()`). */
const TYPED_BRACKET = /<(?!\/?[a-z][^<>]*>)/gi;

/** Older rich-editor markup as lines, in `ContentSanitizer::blocksToLines()` order. */
const BLOCK_MARKUP: ReadonlyArray<readonly [RegExp, string]> = [
  [/<p\b[^>]*>/gi, ''],
  [/<li\b[^>]*>/gi, '- '],
  [/<br\s*\/?>|<\/(?:p|li|div|h[1-6]|blockquote)>/gi, '\n'],
];

/** Any tag left once typed brackets are escaped (`strip_tags()`). */
const TAG = /<[^>]*>/g;

/** `&#x41;`, `&#65;` or `&name;`: the references `html_entity_decode()` reads. */
const HTML_REFERENCE = /&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z][a-z0-9]*));/gi;

/**
 * Code points PHP's HTML5 decoder writes out (`unicode_cp_is_allowed()`, plus U+000D, which it never decodes);
 * any other numeric reference stays as written.
 */
const DECODABLE_CODE_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0x09, 0x0a],
  [0x0c, 0x0c],
  [0x20, 0x7e],
  [0xa0, 0xd7ff],
  [0xe000, 0xfdcf],
  [0xfdf0, 0x10ffff],
];

/** The last two code points of every plane are noncharacters. */
const isDecodable = (codePoint: number): boolean =>
  codePoint % 0x10000 < 0xfffe && DECODABLE_CODE_POINTS.some(([first, last]) => codePoint >= first && codePoint <= last);

/**
 * Named references decoded (case-sensitive, like the HTML5 table). PHP knows the whole table; this is the
 * subset a caption carries, and any other name stays as written.
 */
const NAMED_REFERENCES: Readonly<Record<string, string>> = {
  amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>', quot: '"', QUOT: '"', apos: "'",
  nbsp: ' ', copy: '©', COPY: '©', reg: '®', REG: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•', middot: '·', euro: '€',
  pound: '£', yen: '¥', cent: '¢', deg: '°', plusmn: '±', times: '×', divide: '÷', iexcl: '¡', iquest: '¿',
  sect: '§', para: '¶', hearts: '♥', larr: '←', rarr: '→', uarr: '↑', darr: '↓',
};

const decodeReference = (reference: string, hex?: string, decimal?: string, name?: string): string => {
  if (name !== undefined) return NAMED_REFERENCES[name] ?? reference;
  const codePoint = hex !== undefined ? parseInt(hex, 16) : parseInt(decimal ?? '', 10);
  return Number.isFinite(codePoint) && isDecodable(codePoint) ? String.fromCodePoint(codePoint) : reference;
};

/** `html_entity_decode()`: the references of the text decoded once. */
export const decodeHtmlEntities = (text: string): string =>
  text.replace(HTML_REFERENCE, (reference, hex, decimal, name) => decodeReference(reference, hex, decimal, name));

/** A `<` that opens no tag is typed text: written as `&lt;` before any tag is read (`ContentSanitizer::escapeTypedBrackets()`). */
export const escapeTypedBrackets = (text: string): string => text.replace(TYPED_BRACKET, '&lt;');

/** Rich-editor blocks as lines (`ContentSanitizer::blocksToLines()`): paragraphs and breaks end a line, list items start with a dash. */
export const blocksToLines = (html: string): string => BLOCK_MARKUP.reduce((text, [markup, line]) => text.replace(markup, line), html);

/** `strip_tags()` without an allowlist. */
export const stripTags = (html: string): string => html.replace(TAG, '');

/**
 * The text a network receives for plain-text content, as the reader counts it: TryPost's
 * `ContentSanitizer::plainText()` step by step, then `displayText()`. Decoding is by the server's rules (PHP
 * `html_entity_decode`), without a DOM, so the API and the browser agree.
 */
export const plainText = (text: string): string => displayText(decodeHtmlEntities(stripTags(blocksToLines(escapeTypedBrackets(text)))));

/** Hosts a Facebook page feed will not take as a link preview: its own (`FacebookLinkPreview::OWNED_HOSTS`). */
const FACEBOOK_OWNED_HOST = /(?:^|\.)(?:facebook\.com|fb\.com|fb\.me)$/i;

const isFacebookOwned = (url: string): boolean => {
  try {
    return FACEBOOK_OWNED_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

/**
 * The link a Facebook post carries as its preview card (`FacebookLinkPreview::url`): the first http(s) link of the text that is not
 * Facebook's own, trailing punctuation dropped; null when there is none and the post goes out as plain text.
 */
export function facebookLinkPreviewUrl(text: string): string | null {
  for (const match of text.matchAll(new RegExp(URL_PATTERN.source, 'gu'))) {
    const candidate = trimTrailingUrlPunctuation(match[0]);
    if (!isFacebookOwned(candidate)) return candidate;
  }
  return null;
}
