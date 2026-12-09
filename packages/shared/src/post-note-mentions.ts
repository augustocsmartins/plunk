/**
 * Mentions inside a note body, by id only (TryPost `PostNoteMentions`): a person is written `@[user:{uuid}]` and
 * everyone who sees the post `@[everyone]`. Names are never stored in the body; they come from the people who see
 * the post. This is the one place that reads the markup.
 */
export const NOTE_MAX_LENGTH = 2000;

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const PATTERN = () => new RegExp(`@\\[(?:user:(${UUID})|everyone)\\]`, 'gu');
const SPLIT = new RegExp(`(@\\[(?:user:${UUID}|everyone)\\])`, 'u');
export const EVERYONE_MARKUP = '@[everyone]';

export interface NotePerson {
  id: string;
  name: string | null;
}

export type NotePart = {type: 'text'; text: string} | {type: 'mention'; id: string; name: string | null} | {type: 'everyone'};

/** The unique user ids mentioned in the body (lower case), in order of appearance. */
export function extractNoteMentions(body: string | null | undefined): string[] {
  const ids: string[] = [];
  for (const match of (body ?? '').matchAll(PATTERN())) {
    const id = match[1]?.toLowerCase();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export const noteMentionsEveryone = (body: string | null | undefined): boolean => (body ?? '').includes(EVERYONE_MARKUP);

/** The body without its mentions of anyone outside `peopleIds` (the people who see the post). */
export function withoutMentionsOutside(body: string, peopleIds: readonly string[]): string {
  const known = new Set(peopleIds.map(id => id.toLowerCase()));
  return body.replace(PATTERN(), (whole, id: string | undefined) => (!id || known.has(id.toLowerCase()) ? whole : ''));
}

/** The body split into its text and its mentions, in order; a mention of someone who is gone has a null name. */
export function noteParts(body: string, people: readonly NotePerson[]): NotePart[] {
  const names = new Map(people.map(person => [person.id.toLowerCase(), person.name]));
  return body
    .split(SPLIT)
    .filter(piece => piece !== '')
    .map((piece): NotePart => {
      if (piece === EVERYONE_MARKUP) return {type: 'everyone'};
      const id = extractNoteMentions(piece)[0];
      return id ? {type: 'mention', id, name: names.get(id) ?? null} : {type: 'text', text: piece};
    });
}

/** The body as people read it: `@Name` for each person (`@unknown` once gone) and `@everyone` for all. */
export function noteToPlainText(body: string | null | undefined, people: readonly NotePerson[], everyone: string, unknown: string): string {
  return noteParts(body ?? '', people)
    .map(part => (part.type === 'text' ? part.text : part.type === 'everyone' ? `@${everyone}` : `@${part.name ?? unknown}`))
    .join('');
}

const MAX_CODE_POINTS = 16;
const EMOJI = /^(?:\p{Regional_Indicator}{2}|[0-9#*]️?⃣|\p{Extended_Pictographic})/u;

/** Exactly one emoji: one grapheme that is a pictograph (with tone, selector or joined pictographs), a flag or a keycap. */
export function isSingleEmoji(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || [...value].length > MAX_CODE_POINTS) return false;
  const graphemes = [...new Intl.Segmenter('en', {granularity: 'grapheme'}).segment(value)];
  return graphemes.length === 1 && EMOJI.test(value);
}
