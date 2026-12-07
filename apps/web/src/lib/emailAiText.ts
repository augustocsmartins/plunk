const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (text: string): string => escapeHtml(text).replace(/"/g, '&quot;');

const LINK_TAIL = /\]\(\[\[L(\d+)\]\]\)/g;

/**
 * Turns each "[label]([[Ln]])" of already escaped text into a link to the n-th destination. The label may hold balanced brackets
 * of its own ("[Read [the FAQ]]([[L1]])"): the opening bracket is the one that balances the closing bracket before "([[Ln]])".
 * A bare "[[Ln]]" inside a label becomes its destination as plain text, never a nested link. A label cannot span a line break; a tail with no opening bracket, or with no destination n, is left to the bare-placeholder rule.
 */
function labelledLinks(text: string, links: string[]): string {
  let out = '';
  let cursor = 0;
  for (const tail of text.matchAll(LINK_TAIL)) {
    const close = tail.index;
    if (close < cursor) continue;
    let depth = 0;
    let open = -1;
    for (let i = close - 1; i >= cursor && text[i] !== '\n'; i--) {
      if (text[i] === ']') depth += 1;
      else if (text[i] === '[') {
        if (depth === 0) {
          open = i;
          break;
        }
        depth -= 1;
      }
    }
    if (open < 0) continue;
    const href = links[Number(tail[1]) - 1];
    // A bare placeholder inside a label is written as its destination in plain text: an anchor can never sit inside another anchor.
    const label = text.slice(open + 1, close).replace(/\[\[L(\d+)\]\]/g, (_match, index: string) => escapeHtml(links[Number(index) - 1] ?? ''));
    out += text.slice(cursor, open) + (href !== undefined ? `<a href="${escapeAttribute(href)}">${label}</a>` : label);
    cursor = close + tail[0].length;
  }
  return out + text.slice(cursor);
}

/**
 * A plain-text suggestion as the paragraphs of an e-mail body (blank line = new paragraph, single line break = line break).
 * `links` are the destinations kept in the browser: a "[label]([[L1]])" in the text becomes a link to the first one, and a
 * bare "[[L1]]" becomes a link to it too, so a picked variation keeps its working links.
 */
export function textToHtml(text: string, links: string[] = []): string {
  return text.split(/\n{2,}/).filter(part => part.trim() !== '').map(part => {
    const html = labelledLinks(escapeHtml(part.trim()), links)
      .replace(/\[\[L(\d+)\]\]/g, (match, index: string) => (links[Number(index) - 1] !== undefined ? `<a href="${escapeAttribute(links[Number(index) - 1]!)}">${escapeHtml(links[Number(index) - 1]!)}</a>` : ''))
      .replace(/\n/g, '<br>');
    return `<p>${html}</p>`;
  }).join('');
}

/**
 * The text of an e-mail body (HTML), one line per block, for the AI to rewrite. Link destinations never leave the browser:
 * each anchor becomes "[label]([[Ln]])" and its href is returned in `links` (index n - 1), to be put back by {@link textToHtml}.
 */
export function htmlToAiText(html: string): {text: string; links: string[]} {
  const document = new DOMParser().parseFromString(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '$&\n\n'), 'text/html');
  document.querySelectorAll('script,style').forEach(node => node.remove());
  const links: string[] = [];
  document.querySelectorAll('a[href]').forEach(anchor => {
    links.push(anchor.getAttribute('href') ?? '');
    anchor.replaceWith(document.createTextNode(`[${anchor.textContent ?? ''}]([[L${links.length}]])`));
  });
  return {text: (document.body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim(), links};
}

const PLAIN_TAGS = new Set(['P', 'BR', 'A']);

/** A full HTML document (not the fragment the visual editor makes): nothing can be appended after it. */
export const isHtmlDocument = (html: string): boolean => /<!doctype|<\/?(?:html|head|body)[\s>]/i.test(html);

/**
 * Whether the body is only paragraphs, line breaks and links (plus `{{...}}` text), which is all {@link textToHtml} writes. Any other
 * markup (images, buttons, tables, headings, lists, bold, styles, a full document) would be lost if a suggestion replaced the body.
 */
export function isPlainEmailBody(html: string): boolean {
  if (isHtmlDocument(html)) return false;
  const document = new DOMParser().parseFromString(html, 'text/html');
  return Array.from(document.body.querySelectorAll('*')).every(element => PLAIN_TAGS.has(element.tagName));
}
