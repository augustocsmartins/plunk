/**
 * Limits shared by the AI endpoints and the composer counters, ported from TryPost `App\Support\AiPromptRules`.
 */

/** Maximum prompt length in characters; the composer counter mirrors it. */
export const AI_PROMPT_MAX_LENGTH = 10_000;

/** A prompt asking the assistant to write a caption needs at least this many words. */
export const AI_PROMPT_MIN_WORDS = 4;

/** What the assistant may be sent as existing text: as long as the longest post (TryPost `Post::CONTENT_MAX_LENGTH`, X's long post). */
export const AI_CONTENT_MAX_LENGTH = 25_000;

/** Business and audience answers of the idea generator. */
export const AI_IDEA_ANSWER_MAX_LENGTH = 1_000;

/** Stored idea titles are cut to this many characters (`ideas.title`). */
export const AI_IDEA_TITLE_MAX_LENGTH = 255;

const IDEOGRAPH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;

/** Counts whitespace-separated words; each Han, Hiragana or Katakana character counts as one word since those scripts use no spaces. */
export function wordCount(text: string): number {
  const ideographs = text.match(IDEOGRAPH)?.length ?? 0;
  const rest = text.replace(IDEOGRAPH, ' ').trim().split(/\s+/u).filter(word => word !== '');
  return ideographs + rest.length;
}
