import type {PostNoteDto, PostNoteMentionableDto, PostNotePart} from '@plunk/types';
import {EVERYONE_MARKUP} from '@plunk/shared';

/** The word a note's `@all` shows; the picker lists it first. */
export const EVERYONE_KEY = '@all';

/** A note as the editor writes it: people and everyone as `@Name` text, with the ids to turn them back into markup. */
export function noteToEditorText(parts: PostNotePart[], unknown: string, everyone: string): {text: string; people: Record<string, string>} {
  const people: Record<string, string> = {};
  const text = parts
    .map(part => {
      if (part.type === 'text') return part.text;
      if (part.type === 'everyone') return `@${everyone}`;
      const name = `@${part.name ?? unknown}`;
      people[name] = part.id;
      return name;
    })
    .join('');
  return {text, people};
}

/** The editor text as the markup the API stores: each picked `@Name` (longest first, so one name inside another stays whole) becomes its id. */
export function editorTextToBody(text: string, people: Record<string, string>, everyone: string): string {
  let body = text;
  const entries = Object.entries({...people, [`@${everyone}`]: EVERYONE_MARKUP}).sort((a, b) => b[0].length - a[0].length);
  const marks = new Map<string, string>();
  entries.forEach(([name, value], index) => {
    const mark = `\u0000${index}\u0000`;
    marks.set(mark, value === EVERYONE_MARKUP ? value : `@[user:${value}]`);
    body = body.split(name).join(mark);
  });
  for (const [mark, value] of marks) body = body.split(mark).join(value);
  return body;
}

/** Who matches what was typed after the `@`, `all` first, accents and case ignored. */
export function mentionMatches(people: PostNoteMentionableDto[], query: string, everyone: string): Array<{id: string | null; name: string}> {
  const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const wanted = fold(query);
  const rows: Array<{id: string | null; name: string}> = [{id: null, name: everyone}, ...people.map(person => ({id: person.id, name: person.name}))];
  return rows.filter(row => fold(row.name).includes(wanted));
}

/** The caret's open mention: the text after the last `@` that follows a space or the start, up to the caret. */
export function openMention(text: string, caret: number): {start: number; query: string} | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]!)) || /\s/.test(before.slice(at + 1))) return null;
  return {start: at, query: before.slice(at + 1)};
}

export const noteCount = (notes: PostNoteDto[]): number => notes.length;
