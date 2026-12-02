import {THREADS_POLL_OPTION_MAX_LENGTH, THREADS_TOPIC_MAX} from '@plunk/shared';

/** The topic as the field keeps it (TryPost `ThreadsSettings.vue`): no leading #, no . or &, at most 50 characters; empty is none. */
export function cleanTopicTag(value: string): string | null {
  const cleaned = Array.from(value.replace(/^#+/, '').replace(/[.&]/g, '')).slice(0, THREADS_TOPIC_MAX).join('');
  return cleaned.trim() === '' ? null : cleaned;
}

export const THREADS_POLL_MIN_CHOICES = 2;
export const THREADS_POLL_MAX_CHOICES = 4;
export const THREADS_CHOICE_MAX_LENGTH = THREADS_POLL_OPTION_MAX_LENGTH;

/** The choices a poll field edits: what is stored, topped up to the two a poll needs (TryPost `editablePollOptions`). */
export function editablePollOptions(options: unknown, min = THREADS_POLL_MIN_CHOICES): string[] {
  const list = Array.isArray(options) ? options.map(option => (typeof option === 'string' ? option : '')) : [];
  while (list.length < min) list.push('');
  return list.slice(0, THREADS_POLL_MAX_CHOICES);
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The choices of the poll of a meta (a `threads_poll` post). */
export const pollOptionsOf = (meta: Record<string, unknown> | null | undefined): string[] => editablePollOptions(isRecord(meta?.poll) ? meta.poll.options : undefined);

/** The meta with the poll's choices set; the rest of the poll is kept. */
export const withPollOptions = (meta: Record<string, unknown>, options: string[]): Record<string, unknown> => ({...meta, poll: {...(isRecord(meta.poll) ? meta.poll : {}), options}});

/** What the preview draws under a post: its choices as typed, or null for a post that is not a poll (TryPost `previewPollOf`). */
export const previewPollOf = (contentType: string | undefined, meta: Record<string, unknown> | null | undefined): string[] | null => (contentType === 'threads_poll' ? pollOptionsOf(meta) : null);
