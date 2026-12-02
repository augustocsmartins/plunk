/**
 * The text each network receives, ported from TryPost `ContentSanitizer` for the networks Plunk has: plain text for all but Telegram,
 * which takes the small HTML its `parse_mode=HTML` reads. `displayTextFor` is what the reader sees, the one a limit measures.
 */
import type {SocialNetwork} from './post-content-types.js';
import {blocksToLines, decodeHtmlEntities, displayText, escapeTypedBrackets, plainText, stripTags} from './post-helpers.js';

const TELEGRAM_TAGS = ['b', 'i', 'u', 's', 'a', 'code', 'pre'];

/** `strip_tags($html, $allowed)`: every tag goes except the allowed ones, which stay with their attributes. */
const stripTagsExcept = (html: string, allowed: readonly string[]): string =>
  html.replace(/<(\/?)([a-z][a-z0-9]*)\b[^>]*>|<[^>]*>/gi, (tag, _slash, name: string | undefined) => (name !== undefined && allowed.includes(name.toLowerCase()) ? tag : ''));

/** `toTelegramHtml`: strong and em renamed, the allowed tags kept, bare anchors dropped, bare ampersands escaped. */
function telegramHtml(content: string): string {
  let html = blocksToLines(escapeTypedBrackets(content));
  html = html.replace(/<(\/?)strong>/gi, '<$1b>').replace(/<(\/?)em>/gi, '<$1i>');
  html = stripTagsExcept(html, TELEGRAM_TAGS);
  html = html.replace(/<a(?![^>]*\shref=)[^>]*>(.*?)<\/a>/gis, '$1');
  html = html.replace(/&(?!(?:amp|lt|gt|quot|#\d+);)/g, '&amp;');
  return displayText(html);
}

/** What the network is sent for this content. */
export function sanitizeContent(content: string, network: SocialNetwork): string {
  return network === 'TELEGRAM' ? telegramHtml(content) : plainText(content);
}

/** What the reader sees: Telegram's markup resolved, every other network's text as sent. */
export function displayTextFor(content: string, network: SocialNetwork): string {
  const sanitized = sanitizeContent(content, network);
  return network === 'TELEGRAM' ? decodeHtmlEntities(stripTags(sanitized)) : sanitized;
}
