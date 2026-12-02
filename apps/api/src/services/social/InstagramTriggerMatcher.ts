import type {InstagramTriggerSource, InstagramWorkflowTriggerConfig} from '@plunk/types';

export interface KeywordMatchResult {
  matched: boolean;
  matchedKeyword: string | null;
}

const NO_MATCH: KeywordMatchResult = Object.freeze({matched: false, matchedKeyword: null});

// Ported from OpenReply. Fold keyboard variants, optional vocalization and formatting marks.
const ARABIC_SCRIPT_FOLDING: Array<[RegExp, string]> = [
  [/[يىے]/gu, 'ی'],
  [/ك/gu, 'ک'],
  [/ة/gu, 'ه'],
  [/[آأإٱ]/gu, 'ا'],
  [/[ً-ْٰ]/gu, ''],
  [/ـ/gu, ''],
  [/[\u200c\u200e\u200f]/gu, ''],
];

export function normalizeArabicScript(text: string): string {
  for (const [pattern, replacement] of ARABIC_SCRIPT_FOLDING) {
    text = text.replace(pattern, replacement);
  }
  return text.replace(/[۰-۹٠-٩]/gu, digit => {
    const code = digit.charCodeAt(0);
    return String(code - (code >= 0x06f0 ? 0x06f0 : 0x0660));
  });
}

export function stripSpecialCharacters(text: string): string {
  return text
    .replace(
      // Variation selectors, ZWJ and keycap are alternatives (not in the class) so the class has no combined/joined sequences.
      /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}]|\u{200D}|\u{20E3}|[\u{FE00}-\u{FE0F}]/gu,
      '',
    )
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Drop Latin accents while preserving combining marks needed by other scripts. */
export function foldDiacritics(text: string): string {
  let folded = '';
  let baseIsLatin = false;
  for (const char of text.normalize('NFD')) {
    if (/\p{M}/u.test(char)) {
      if (!baseIsLatin) folded += char;
      continue;
    }
    baseIsLatin = /\p{Script=Latin}/u.test(char);
    folded += char;
  }
  return folded.normalize('NFC');
}

function normalize(text: string): string {
  return foldDiacritics(stripSpecialCharacters(normalizeArabicScript(text))).toLowerCase();
}

export function matchKeywords(text: string, keywords: readonly string[], wholeWordMatch = true): KeywordMatchResult {
  const normalizedText = normalize(text);
  if (!normalizedText) return NO_MATCH;

  for (const keyword of keywords) {
    const cleanedKeyword = normalize(keyword);
    if (!cleanedKeyword) continue;

    // The letter O can stand in for 0 only in numeric codes.
    const numericCode = /^[0-9o]+$/.test(cleanedKeyword);
    const candidate = numericCode ? normalizedText.replace(/o/g, '0') : normalizedText;
    const query = numericCode ? cleanedKeyword.replace(/o/g, '0') : cleanedKeyword;
    const matches = wholeWordMatch
      ? new RegExp(`(?<![\\p{L}\\p{N}])${query}(?![\\p{L}\\p{N}])`, 'iu').test(candidate)
      : candidate.includes(query);
    if (matches) return {matched: true, matchedKeyword: keyword};
  }
  return NO_MATCH;
}

export function matchInstagramTrigger(
  trigger: InstagramWorkflowTriggerConfig,
  event: {source: InstagramTriggerSource; text: string; mediaId?: string; originalMediaId?: string},
  nextReelMediaId?: string | null,
): KeywordMatchResult {
  if (!trigger.sources.includes(event.source)) return NO_MATCH;
  if (event.source === 'COMMENT') {
    const scope = trigger.commentScope;
    if (!scope) return NO_MATCH;
    if (scope.type !== 'ANY') {
      const target = scope.type === 'POST' ? scope.mediaId : nextReelMediaId;
      if (!target || (target !== event.mediaId && target !== event.originalMediaId)) return NO_MATCH;
    }
  }
  if (trigger.match.mode === 'ANY_TEXT') {
    return {matched: event.text.trim().length > 0, matchedKeyword: null};
  }
  return matchKeywords(event.text, trigger.match.keywords, trigger.match.mode === 'WHOLE_WORD');
}
