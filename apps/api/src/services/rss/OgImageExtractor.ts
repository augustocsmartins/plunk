/** The cover of an article page (TryPost `OgImageExtractor`): `og:image` first, then `twitter:image`, https only, resolved against the page. */
import {tagAttributes} from './RssFeedParser.js';
import {absoluteUrl, decodeEntities} from './RssFeedItemNormalizer.js';

const PROPERTIES = [['og:image', 'og:image:secure_url', 'og:image:url'], ['twitter:image', 'twitter:image:src']];

export function extractOgImage(html: string, pageUrl: string): string | null {
  if (html.trim() === '') return null;
  const metas = [...html.matchAll(/<meta\b[^>]*>/gi)]
    .map(match => tagAttributes(match[0]))
    .map(attrs => ({key: (attrs.property || attrs.name || '').trim().toLowerCase(), content: (attrs.content ?? '').trim()}))
    .filter(meta => meta.content !== '');
  for (const keys of PROPERTIES) {
    for (const meta of metas.filter(entry => keys.includes(entry.key))) {
      const url = absoluteUrl(decodeEntities(meta.content), pageUrl);
      if (url !== null && url.toLowerCase().startsWith('https://')) return url;
    }
  }
  return null;
}
