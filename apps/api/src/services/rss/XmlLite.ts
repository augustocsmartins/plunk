/**
 * A small, strict XML reader for feeds: namespaces, CDATA, the five predefined entities and numeric references, nothing else. It is used
 * instead of a general parser on purpose: a DOCTYPE is skipped (no entity, internal or external, is ever expanded, so there is no
 * external entity to leak a file and no expansion bomb), a declaration whose value refers to another entity is refused, and a document
 * that is not well formed throws. Input is already capped by the fetcher, nesting is capped here.
 */
export class InvalidFeedError extends Error {
  constructor(message = 'The body is not a feed.') {
    super(message);
    this.name = 'InvalidFeedError';
  }
}

export interface XmlElement {
  /** Local name (without prefix). */
  name: string;
  /** Namespace URI, '' when none. */
  ns: string;
  /** Attributes by local name (a prefixed attribute is stored under its local name when no plain one exists). */
  attrs: Record<string, string>;
  children: Array<XmlElement | string>;
}

const MAX_DEPTH = 64;
const NAMED: Record<string, string> = {lt: '<', gt: '>', amp: '&', quot: '"', apos: "'"};

function decodeReferences(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (_match, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1]!.toLowerCase() === 'x' ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
    }
    // An entity declared by the document is never expanded; an unknown one reads as empty.
    return NAMED[ref] ?? '';
  });
}

interface Raw {
  qname: string;
  attrs: Array<[string, string]>;
  children: Array<Raw | string>;
}

const NAME = /[^\s/>=]+/y;

/** Parses a document; throws {@link InvalidFeedError} when it is not well formed. */
export function parseXml(source: string): XmlElement {
  let i = 0;
  const n = source.length;
  const stack: Raw[] = [];
  let root: Raw | null = null;

  const skipDoctype = () => {
    // `<!DOCTYPE name [ internal subset ]>`: find the matching end, refuse entity values that refer to other entities.
    let depth = 0;
    let j = i + 9;
    for (; j < n; j++) {
      const c = source[j];
      if (c === '[') depth++;
      else if (c === ']') depth--;
      else if (c === '>' && depth <= 0) break;
    }
    if (j >= n) throw new InvalidFeedError();
    const declaration = source.slice(i, j + 1);
    for (const entity of declaration.matchAll(/<!ENTITY\s+(?:%\s+)?[^\s]+\s+(["'])(.*?)\1/gis)) {
      if (/&[a-z#]/i.test(entity[2]!)) throw new InvalidFeedError('Entity expansion is not allowed.');
    }
    i = j + 1;
  };

  while (i < n) {
    if (source[i] !== '<') {
      const end = source.indexOf('<', i);
      const text = source.slice(i, end === -1 ? n : end);
      if (stack.length > 0) stack[stack.length - 1]!.children.push(decodeReferences(text));
      else if (text.trim() !== '') throw new InvalidFeedError();
      i = end === -1 ? n : end;
      continue;
    }
    if (source.startsWith('<!--', i)) {
      const end = source.indexOf('-->', i + 4);
      if (end === -1) throw new InvalidFeedError();
      i = end + 3;
    } else if (source.startsWith('<![CDATA[', i)) {
      const end = source.indexOf(']]>', i + 9);
      if (end === -1 || stack.length === 0) throw new InvalidFeedError();
      stack[stack.length - 1]!.children.push(source.slice(i + 9, end));
      i = end + 3;
    } else if (source.startsWith('<?', i)) {
      const end = source.indexOf('?>', i + 2);
      if (end === -1) throw new InvalidFeedError();
      i = end + 2;
    } else if (source.startsWith('<!DOCTYPE', i)) {
      if (root || stack.length > 0) throw new InvalidFeedError();
      skipDoctype();
    } else if (source.startsWith('</', i)) {
      const end = source.indexOf('>', i);
      if (end === -1) throw new InvalidFeedError();
      const name = source.slice(i + 2, end).trim();
      const open = stack.pop();
      if (!open || open.qname !== name) throw new InvalidFeedError();
      i = end + 1;
    } else {
      NAME.lastIndex = i + 1;
      const match = NAME.exec(source);
      if (!match) throw new InvalidFeedError();
      const element: Raw = {qname: match[0], attrs: [], children: []};
      let j = NAME.lastIndex;
      let selfClosing = false;
      for (;;) {
        while (j < n && /\s/.test(source[j]!)) j++;
        if (j >= n) throw new InvalidFeedError();
        if (source[j] === '>') {
          j++;
          break;
        }
        if (source[j] === '/' && source[j + 1] === '>') {
          selfClosing = true;
          j += 2;
          break;
        }
        NAME.lastIndex = j;
        const attr = NAME.exec(source);
        if (!attr || source[NAME.lastIndex] !== '=') throw new InvalidFeedError();
        j = NAME.lastIndex + 1;
        const quote = source[j];
        if (quote !== '"' && quote !== "'") throw new InvalidFeedError();
        const end = source.indexOf(quote, j + 1);
        if (end === -1) throw new InvalidFeedError();
        element.attrs.push([attr[0], decodeReferences(source.slice(j + 1, end))]);
        j = end + 1;
      }
      i = j;
      if (stack.length > 0) stack[stack.length - 1]!.children.push(element);
      else if (root) throw new InvalidFeedError();
      else root = element;
      if (!selfClosing) {
        stack.push(element);
        if (stack.length > MAX_DEPTH) throw new InvalidFeedError();
      }
    }
  }
  if (!root || stack.length > 0) throw new InvalidFeedError();
  return resolveNamespaces(root, {xml: 'http://www.w3.org/XML/1998/namespace'});
}

function resolveNamespaces(raw: Raw, inherited: Record<string, string>): XmlElement {
  const scope = {...inherited};
  for (const [name, value] of raw.attrs) {
    if (name === 'xmlns') scope[''] = value;
    else if (name.startsWith('xmlns:')) scope[name.slice(6)] = value;
  }
  const colon = raw.qname.indexOf(':');
  const prefix = colon === -1 ? '' : raw.qname.slice(0, colon);
  const attrs: Record<string, string> = {};
  for (const [name, value] of raw.attrs) {
    if (name === 'xmlns' || name.startsWith('xmlns:')) continue;
    const local = name.includes(':') ? name.slice(name.indexOf(':') + 1) : name;
    if (!name.includes(':') || !(local in attrs)) attrs[local] = value;
  }
  return {
    name: colon === -1 ? raw.qname : raw.qname.slice(colon + 1),
    ns: scope[prefix] ?? '',
    attrs,
    children: raw.children.map(child => (typeof child === 'string' ? child : resolveNamespaces(child, scope))),
  };
}

export const elements = (el: XmlElement | null | undefined, name: string, ns: string): XmlElement[] =>
  el ? (el.children.filter(child => typeof child !== 'string' && child.name === name && child.ns === ns) as XmlElement[]) : [];

export const element = (el: XmlElement | null | undefined, name: string, ns: string): XmlElement | null => elements(el, name, ns)[0] ?? null;

/** The element's own text (CDATA included), trimmed; null when empty. */
export function textOf(el: XmlElement | null | undefined): string | null {
  if (!el) return null;
  const value = el.children.filter((child): child is string => typeof child === 'string').join('').trim();
  return value === '' ? null : value;
}

const escapeText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The children of an element as markup (the content of an Atom `xhtml` element). */
export function innerXml(el: XmlElement): string {
  const write = (node: XmlElement | string): string =>
    typeof node === 'string'
      ? escapeText(node)
      : `<${node.name}${Object.entries(node.attrs).map(([key, value]) => ` ${key}="${value.replace(/"/g, '&quot;')}"`).join('')}>${node.children.map(write).join('')}</${node.name}>`;
  return el.children.map(write).join('');
}
