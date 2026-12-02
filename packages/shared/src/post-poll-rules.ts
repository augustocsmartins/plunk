/**
 * Poll rules, ported from TryPost `Support\Social\Poll` and `ThreadsPoll` (the one network with a poll in Plunk): two to four
 * choices of 1 to 25 characters (counted in UTF-16 units, as Threads counts them), no two the same, the post text is the question,
 * no media. A reply of a thread can be a poll too, under the same rules, so every function takes the field prefix of its place.
 */
import {isBlankText, isString} from './post-helpers.js';
import {displayTextFor} from './post-sanitizer.js';
import type {PostMeta, RuleViolation} from './post-network-rules/types.js';

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 4;
export const THREADS_POLL_OPTION_MAX_LENGTH = 25;

const OPTION_KEYS = ['option_a', 'option_b', 'option_c', 'option_d'] as const;

const isRecord = (value: unknown): value is PostMeta => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The choices as text: strings only, trimmed, blank ones dropped. */
export const pollChoices = (options: unknown): string[] =>
  (Array.isArray(options) ? options : []).filter(isString).map(option => option.trim()).filter(option => option !== '');

const flag = (value: unknown): boolean | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'on', 'yes'].includes(String(value).toLowerCase());
};

/** A poll as stored (`Poll::normalize`): choices trimmed (a non-text one becomes empty), length as a number, flags as booleans, nulls dropped. */
export function normalizePoll(poll: PostMeta): PostMeta {
  const options = Array.isArray(poll.options) ? poll.options.map(option => (isString(option) ? option.trim() : '')) : [];
  const minutes = poll.duration_minutes === null || poll.duration_minutes === undefined ? null : Math.trunc(Number(poll.duration_minutes));
  const entries: Array<[string, unknown]> = [['options', options], ['duration_minutes', minutes], ['multiple', flag(poll.multiple)], ['hide_totals', flag(poll.hide_totals)]];
  return Object.fromEntries(entries.filter(([, value]) => value !== null));
}

const utf16Length = (text: string): number => text.length;

/** More than four filled choices (`Poll::optionsCountViolation`). */
export const pollOptionsCountViolation = (options: unknown): RuleViolation | null =>
  pollChoices(options).length > POLL_MAX_OPTIONS ? {field: 'poll.options', code: 'posts.form.poll.options_max', params: {max: POLL_MAX_OPTIONS}} : null;

/** Shape errors no poll may carry, even on a draft: repeated choices (case-insensitive) and a choice over 25 characters. */
export function pollFormatErrors(meta: PostMeta | null | undefined, prefix = ''): RuleViolation[] {
  const errors: RuleViolation[] = [];
  const poll = isRecord(meta?.poll) ? (meta!.poll as PostMeta) : {};
  const lowered = pollChoices(poll.options).map(option => option.toLowerCase());
  if (new Set(lowered).size !== lowered.length) errors.push({field: `${prefix}poll.options`, code: 'posts.form.poll.options_distinct'});
  (Array.isArray(poll.options) ? poll.options : []).forEach((option, index) => {
    if (isString(option) && utf16Length(option.trim()) > THREADS_POLL_OPTION_MAX_LENGTH) {
      errors.push({field: `${prefix}poll.options.${index}`, code: 'posts.form.poll.choice_max', params: {max: THREADS_POLL_OPTION_MAX_LENGTH}});
    }
  });
  return errors;
}

/** The first thing wrong with a poll that must publish: a format error, else fewer than two choices. */
export function pollFirstViolation(meta: PostMeta | null | undefined): RuleViolation | null {
  const [format] = pollFormatErrors(meta);
  if (format) return format;
  const poll = isRecord(meta?.poll) ? (meta!.poll as PostMeta) : {};
  return pollChoices(poll.options).length < POLL_MIN_OPTIONS ? {field: 'poll.options', code: 'posts.form.poll.options_required', params: {min: POLL_MIN_OPTIONS}} : null;
}

/** The text is the question: it cannot be empty once the markup and invisible characters are gone. */
export const pollQuestionViolation = (content: string | null | undefined): RuleViolation | null =>
  isBlankText(displayTextFor(content ?? '', 'THREADS')) ? {field: 'content', code: 'posts.form.poll.question_required'} : null;

/** `Poll::publishViolation`: question, then media (a poll takes none), then the poll itself. */
export function pollPublishViolation(question: string | null | undefined, hasMedia: boolean, meta: PostMeta | null | undefined): RuleViolation | null {
  const missing = pollQuestionViolation(question);
  if (missing) return missing;
  if (hasMedia) return {field: 'media', code: 'posts.errors.media_not_accepted'};
  return pollFirstViolation(meta);
}

/** The `option_a` to `option_d` fields the Threads API takes for a poll attachment. */
export function threadsPollPayload(meta: PostMeta | null | undefined): Record<string, string> {
  const poll = isRecord(meta?.poll) ? (meta!.poll as PostMeta) : {};
  return Object.fromEntries(pollChoices(poll.options).slice(0, POLL_MAX_OPTIONS).map((option, index) => [OPTION_KEYS[index]!, option]));
}
