/**
 * Design 5.2: personal data of contacts and of whoever comments never goes to the provider. Free text typed in an e-mail,
 * WhatsApp or automation editor is cleaned here before it is put in a prompt. It removes what can be recognised without
 * knowing the contact: URLs that carry a profile, a token or an address, e-mail addresses, @handles, IPs, document and card
 * numbers, phone numbers and the name right after a greeting or an honorific ("Hi Maria", "Dear Mr. Silva", "Olá João", "Dr. Ana").
 * Template variables are kept. A name with no such cue cannot be told from a brand, a product, a place or an event ("Black Friday",
 * "Galaxy Phone", "São Paulo"), so it is left as written; the editors keep the text short and the person reviews every suggestion.
 * The inbox reply suggestion is the one function that does not use this.
 */
/**
 * BEST-EFFORT defence only. The guarantee of design 5.2 is structural: the e-mail, WhatsApp and automation suggestion paths
 * never read a contact or commenter record (no database access at all), so no record field can reach the provider; only
 * the text the workspace user typed does, plus template placeholders. This file merely removes obvious identifiers the user
 * may have typed; it does not try to recognise every name. Liquid tags and outputs ({{ ... }}, {% ... %}) are template code:
 * a small tokenizer finds them, respecting quoted string literals, and keeps every delimiter, operator, variable name and
 * number outside a literal byte for byte. Only the inside of a quoted literal gets the identifier masking of plain text
 * (e-mails, phones, token and profile URLs, documents, long numbers), with its quotes kept.
 */
const PLACEHOLDER = (index: number): string => `\u0000${index}\u0000`;
const SOCIAL_URL = /\b(?:https?:\/\/)?(?:www\.)?(?:instagram|facebook|fb|twitter|x|tiktok|linkedin|threads|t)\.(?:com|me)\/[^\s)]+|\bwa\.me\/[^\s)]+/gi;
const SENSITIVE_URL = /\bhttps?:\/\/[^\s)]*[?@#][^\s)]*/gi;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const HANDLE = /(?<![\p{L}\p{N}_@])@[\p{L}\p{N}_.]{2,30}/gu;
const IP = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
const DOCUMENT = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b|\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g;
const NUMBER_RUN = /\+?\d[\d\s().-]{4,}\d/g;
const ISO_DATE = /^\d{4}-\d{2}(?:-\d{2})?$/;

const NAME = "\\p{Lu}[\\p{L}'’-]*\\.?";
const PARTICLE = '(?:de|da|do|dos|das|van|von|di|del|la|le|bin)';
const NAME_RUN = `${NAME}(?:\\s+(?:${PARTICLE}\\s+)?${NAME}){0,3}`;
const CUES = ['hi', 'hello', 'hey', 'dear', 'mr', 'mrs', 'ms', 'miss', 'dr', 'dra', 'sr', 'sra', 'olá', 'ola', 'oi', 'prezado', 'prezada', 'querido', 'querida'];
const cue = (word: string): string => `[${word[0]!.toUpperCase()}${word[0]}]${word.slice(1)}`;
const CUE_NAME = new RegExp(`\\b(${CUES.map(cue).join('|')})(\\.?[,\\s]+)(?!\\{)${NAME_RUN}`, 'gu');

function maskNumber(match: string): string {
  const digits = (match.match(/\d/g) ?? []).length;
  return digits >= 6 && !ISO_DATE.test(match.trim()) && !/^\d{1,2}:\d{2}/.test(match.trim()) ? '[number]' : match;
}

/** URLs, addresses, handles, IPs and numbers, for the text outside template tags. */
function maskIdentifiers(text: string): string {
  return text
    .replace(SOCIAL_URL, '[link]')
    .replace(SENSITIVE_URL, '[link]')
    .replace(EMAIL, '[email]')
    .replace(HANDLE, '[handle]')
    .replace(IP, '[ip]')
    .replace(DOCUMENT, '[number]')
    .replace(NUMBER_RUN, maskNumber);
}

const CLOSERS: Record<string, string> = {'{{': '}}', '{%': '%}'};

const RAW_OPEN = /\{%-?\s*raw\s*-?%\}/y;
const RAW_CLOSE = /\{%-?\s*endraw\s*-?%\}/g;

/**
 * End (exclusive) of the Liquid region opened at `start`, honouring quotes, or -1 when no unquoted closer exists before the
 * end of the text. Callers stop honouring quotes after the first -1, so the text is scanned this way at most once to the end.
 */
function quotedRegionEnd(text: string, start: number, closer: string): number {
  let quote = '';
  for (let i = start + 2; i < text.length; i++) {
    const char = text[i]!;
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (text.startsWith(closer, i)) {
      return i + 2;
    }
  }
  return -1;
}

/**
 * Masks identifiers inside the quoted literals of one Liquid region (which ends with its closer); everything outside a
 * literal is kept as written. A literal whose quote does not close before the closer runs to the closer.
 */
function maskLiterals(region: string): string {
  const bodyEnd = region.length - 2;
  let out = region.slice(0, 2);
  let i = 2;
  while (i < bodyEnd) {
    const char = region[i]!;
    if (char !== '"' && char !== "'") {
      out += char;
      i += 1;
      continue;
    }
    const closeAt = region.indexOf(char, i + 1);
    const end = closeAt < 0 || closeAt >= bodyEnd ? bodyEnd : closeAt;
    out += char + maskIdentifiers(region.slice(i + 1, end)) + (end === closeAt ? char : '');
    i = end === closeAt ? end + 1 : end;
  }
  return out + region.slice(bodyEnd);
}

/**
 * Splits the text into plain text and Liquid regions in one left-to-right pass. `{% raw %}...{% endraw %}` content is plain
 * text (its tags are kept). If a region's quotes never balance, quote tracking is dropped for the rest of the text and each
 * region ends at its first closer, so no character is rescanned from every opener. An opener with no closer after it is plain text
 * (remembered per closer, so it is searched for once).
 */
function hideLiquid(text: string, kept: string[]): string {
  const keep = (region: string): string => PLACEHOLDER(kept.push(region) - 1);
  const missing = new Set<string>();
  let quotesTrusted = true;
  let out = '';
  let plainFrom = 0;
  let i = 0;
  while (i < text.length - 1) {
    const closer = text[i] === '{' ? CLOSERS[text.slice(i, i + 2)] : undefined;
    if (!closer || missing.has(closer)) {
      i += 1;
      continue;
    }
    RAW_OPEN.lastIndex = i;
    if (RAW_OPEN.test(text)) {
      RAW_CLOSE.lastIndex = RAW_OPEN.lastIndex;
      const close = RAW_CLOSE.exec(text);
      out += text.slice(plainFrom, i) + keep(text.slice(i, RAW_OPEN.lastIndex));
      if (!close) {
        plainFrom = RAW_OPEN.lastIndex;
        break;
      }
      out += text.slice(RAW_OPEN.lastIndex, close.index) + keep(close[0]);
      i = plainFrom = close.index + close[0].length;
      continue;
    }
    let end = quotesTrusted ? quotedRegionEnd(text, i, closer) : -1;
    if (end < 0) {
      quotesTrusted = false;
      const first = text.indexOf(closer, i + 2);
      if (first < 0) {
        missing.add(closer);
        i += 1;
        continue;
      }
      end = first + 2;
    }
    out += text.slice(plainFrom, i) + keep(maskLiterals(text.slice(i, end)));
    i = plainFrom = end;
  }
  return out + text.slice(plainFrom);
}

export function redactPersonalData(text: string): string {
  const kept: string[] = [];
  const hidden = hideLiquid(text.replace(/\u0000/g, ''), kept);
  const cleaned = maskIdentifiers(hidden).replace(CUE_NAME, (_match, word: string, gap: string) => `${word}${gap}${/^(hi|hello|hey|dear|ol[aá]|oi|prezad[oa]|querid[oa])$/i.test(word) ? '{{firstName}}' : '[name]'}`);
  return cleaned.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => kept[Number(index)] ?? '');
}
