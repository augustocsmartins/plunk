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
