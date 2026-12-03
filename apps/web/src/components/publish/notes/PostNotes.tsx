import type {PostNoteDto, PostNoteMentionableDto, PostNotesPageDto} from '@plunk/types';
import {Button} from '@plunk/ui';
import {Pencil, SmilePlus, Trash2} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';

import {useTranslation} from '../../../lib/i18n';
import {network} from '../../../lib/network';
import {editorTextToBody, mentionMatches, noteToEditorText, openMention} from '../../../lib/publish/notes';
import {relativeTime} from '../../../lib/publish/postCard';

const REACTIONS = ['👍', '❤️', '😂', '🎉', '👀', '🙏'];
const MAX = 2000;

const failure = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

/** A textarea that offers the people who see the post when an `@` is typed (`all` first): arrows move, Enter or a click picks, Esc closes. */
function NoteField({value, onChange, people, picked, onPick, onSubmit, onCancel, testId, autoFocus}: {
  value: string;
  onChange: (value: string) => void;
  people: PostNoteMentionableDto[];
  picked: Record<string, string>;
  onPick: (name: string, id: string | null) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  testId: string;
  autoFocus?: boolean;
}) {
  const {t} = useTranslation();
  const field = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const mention = dismissed ? null : openMention(value, caret);
  const matches = mention ? mentionMatches(people, mention.query, t('all')) : [];
  const listOpen = mention !== null && !(matches.length === 0 && mention.query === '');

  const choose = (row: {id: string | null; name: string}) => {
    if (!mention) return;
    const name = `@${row.name}`;
    const next = `${value.slice(0, mention.start)}${name} ${value.slice(caret)}`;
    onPick(name, row.id);
    onChange(next);
    setDismissed(false);
    const position = mention.start + name.length + 1;
    requestAnimationFrame(() => {
      const element = field.current;
      if (!element) return;
      element.focus();
      // Only while nothing was typed since: a later keystroke owns the caret.
      if (element.value === next) element.setSelectionRange(position, position);
      setCaret(element.selectionStart);
    });
  };

  return (
    <div className="relative">
      <textarea
        ref={field}
        className="min-h-[72px] w-full resize-y rounded-md border border-neutral-200 p-2 text-sm"
        value={value}
        autoFocus={autoFocus}
        placeholder={t('Write a note...')}
        data-testid={testId}
        onChange={event => {
          onChange(event.target.value);
          setCaret(event.target.selectionStart);
          setActive(0);
          setDismissed(false);
        }}
        onSelect={event => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={event => {
          if (listOpen && matches.length > 0) {
            if (event.key === 'ArrowDown') return void (event.preventDefault(), setActive(index => (index + 1) % matches.length));
            if (event.key === 'ArrowUp') return void (event.preventDefault(), setActive(index => (index - 1 + matches.length) % matches.length));
            if (event.key === 'Enter' || event.key === 'Tab') return void (event.preventDefault(), choose(matches[Math.min(active, matches.length - 1)]!));
          }
          if (event.key === 'Escape') {
            if (listOpen) return void (event.preventDefault(), setDismissed(true));
            if (onCancel) return void (event.preventDefault(), onCancel());
          }
          // Backspace right after a picked mention removes it whole, leaving no `@` behind.
          if (event.key === 'Backspace' && event.currentTarget.selectionStart === event.currentTarget.selectionEnd) {
            const before = value.slice(0, event.currentTarget.selectionStart);
            const name = Object.keys(picked).concat([`@${t('all')}`]).sort((a, b) => b.length - a.length).find(candidate => before.endsWith(`${candidate} `) || before.endsWith(candidate));
            if (name) {
              event.preventDefault();
              const cut = before.endsWith(`${name} `) ? name.length + 1 : name.length;
              onChange(before.slice(0, before.length - cut) + value.slice(before.length));
              return;
            }
          }
          if (event.key === 'Enter' && !event.shiftKey) return void (event.preventDefault(), onSubmit());
        }}
      />
      {listOpen && (
        <ul role="listbox" className="absolute z-20 mt-1 max-h-48 w-64 overflow-y-auto rounded-md border border-neutral-200 bg-white p-1 shadow-md" data-testid={`${testId}-mentions`}>
          {matches.length === 0 && <li className="px-2 py-1.5 text-sm text-neutral-500" data-testid={`${testId}-no-mentionables`}>{t('No teammate matches')}</li>}
          {matches.map((row, index) => (
            <li key={row.id ?? 'all'} role="option" aria-selected={index === active} data-testid={`${testId}-mention-${row.id ?? 'all'}`} className={`cursor-pointer rounded px-2 py-1.5 text-sm ${index === active ? 'bg-neutral-100' : ''}`} onMouseEnter={() => setActive(index)} onMouseDown={event => (event.preventDefault(), choose(row))}>
              {row.id === null ? <><span className="font-medium">@{row.name}</span> <span className="text-xs text-neutral-500">{t('Everyone on this post')}</span></> : row.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One note: its author and time, its text with mentions, its reactions, and (for its author) edit and delete. */
function Note({note, viewerId, people, base, timezone, onChange, onRemove}: {note: PostNoteDto; viewerId: string | undefined; people: PostNoteMentionableDto[]; base: string; timezone: string; onChange: (note: PostNoteDto) => void; onRemove: (id: string) => void}) {
  const {t, locale} = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  const own = viewerId !== undefined && note.userId === viewerId;
  const edited = note.updatedAt !== note.createdAt;

  const startEdit = () => {
    const {text, people: map} = noteToEditorText(note.parts, t('unknown'), t('all'));
    setDraft(text);
    setPicked(map);
    setError(null);
    setEditing(true);
  };
  const save = async () => {
    if (draft.trim() === '') return;
    try {
      const response = await network.fetch<{success: true; data: PostNoteDto}>('PUT', `${base}/${note.id}`, {body: editorTextToBody(draft, picked, t('all'))} as never);
      onChange(response.data);
      setEditing(false);
    } catch (cause) {
      setError(failure(cause, t("Couldn't save your note. Try again.")));
    }
  };
  const remove = async () => {
    try {
      await network.fetch('DELETE', `${base}/${note.id}`);
      onRemove(note.id);
    } catch (cause) {
      setError(failure(cause, t("Couldn't delete the note. Try again.")));
    }
  };
  const react = async (emoji: string) => {
    const mine = note.reactions.some(reaction => reaction.emoji === emoji && reaction.users.some(user => user.id === viewerId));
    setPalette(false);
    try {
      const response = await network.fetch<{success: true; data: PostNoteDto}>(mine ? 'DELETE' : 'PUT', `${base}/${note.id}/reaction`, {emoji} as never);
      onChange(response.data);
    } catch (cause) {
      setError(failure(cause, t("Couldn't update the reaction. Try again.")));
    }
  };

  return (
    <li className="space-y-1.5 rounded-lg border border-neutral-200 p-3" data-testid={`post-note-${note.id}`}>
      <div className="flex items-center justify-between gap-2 text-xs text-neutral-500">
        <span data-testid={`post-note-author-${note.id}`}>{note.user?.name ?? t('unknown')}</span>
        <span title={new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeStyle: 'short', timeZone: timezone}).format(new Date(note.createdAt))} data-testid={`post-note-time-${note.id}`}>
          {relativeTime(note.createdAt, locale)}{edited && ` · ${t('edited')}`}
        </span>
      </div>
      {editing ? (
        <div className="space-y-2">
          <NoteField value={draft} onChange={setDraft} people={people} picked={picked} onPick={(name, id) => setPicked(current => (id ? {...current, [name]: id} : current))} onSubmit={() => void save()} onCancel={() => setEditing(false)} testId={`post-note-edit-${note.id}`} autoFocus />
          <div className="flex gap-2">
            <Button type="button" size="sm" data-testid={`post-note-save-${note.id}`} onClick={() => void save()}>{t('Save')}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>{t('Cancel')}</Button>
          </div>
        </div>
      ) : (
        <p className="whitespace-pre-line break-words text-sm" data-testid={`post-note-body-${note.id}`}>
          {note.parts.map((part, index) =>
            part.type === 'text' ? <span key={index}>{part.text}</span> : (
              <span key={index} className="rounded bg-neutral-100 px-1 font-medium" data-testid={`post-note-mention-${note.id}-${index}`} data-unknown={part.type === 'mention' && part.name === null ? 'true' : undefined}>
                @{part.type === 'everyone' ? t('all') : (part.name ?? t('unknown'))}
              </span>
            ),
          )}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {note.reactions.map(reaction => (
          <button key={reaction.emoji} type="button" title={reaction.users.map(user => user.name).join(', ')} aria-pressed={reaction.users.some(user => user.id === viewerId)} data-testid={`post-note-reaction-${note.id}-${reaction.emoji}`} className="inline-flex items-center gap-1 rounded-full border border-neutral-200 px-2 py-0.5 text-xs aria-pressed:border-neutral-900" onClick={() => void react(reaction.emoji)}>
            {reaction.emoji}<span>{reaction.count}</span>
          </button>
        ))}
        <span className="relative">
          <Button type="button" variant="ghost" size="icon" aria-label={t('Add reaction')} data-testid={`post-note-react-${note.id}`} onClick={() => setPalette(open => !open)}><SmilePlus className="size-4" /></Button>
          {palette && (
            <span className="absolute z-20 mt-1 flex gap-1 rounded-md border border-neutral-200 bg-white p-1 shadow-md" data-testid={`post-note-palette-${note.id}`}>
              {REACTIONS.map(emoji => <button key={emoji} type="button" className="rounded p-1 hover:bg-neutral-100" data-testid={`post-note-pick-${note.id}-${emoji}`} onClick={() => void react(emoji)}>{emoji}</button>)}
            </span>
          )}
        </span>
        {own && !editing && (
          <span className="ms-auto flex gap-1" aria-label={t('Note actions')}>
            <Button type="button" variant="ghost" size="icon" aria-label={t('Edit')} data-testid={`post-note-edit-button-${note.id}`} onClick={startEdit}><Pencil className="size-4" /></Button>
            <Button type="button" variant="ghost" size="icon" aria-label={t('Delete')} data-testid={`post-note-delete-${note.id}`} onClick={() => void remove()}><Trash2 className="size-4" /></Button>
          </span>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-red-600" data-testid={`post-note-error-${note.id}`}>{error}</p>}
    </li>
  );
}

/**
 * The notes of a post (TryPost `PostNotes`): the thread newest first, older ones on request by cursor, a composer that sends on Enter
 * (Shift+Enter breaks the line) and mentions teammates with `@`. Only the people who see the post are offered; the server keeps the rest out.
 */
export function PostNotes({workspaceId, postId, viewerId, timezone = 'UTC', highlightNoteId = null, onCount}: {workspaceId: string; postId: string; viewerId?: string; timezone?: string; highlightNoteId?: string | null; onCount?: (count: number) => void}) {
  const {t} = useTranslation();
  const base = `/workspaces/${workspaceId}/posts/${postId}/notes`;
  const [notes, setNotes] = useState<PostNoteDto[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [people, setPeople] = useState<PostNoteMentionableDto[]>([]);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const query = highlightNoteId ? `?note=${encodeURIComponent(highlightNoteId)}` : '';
    network.fetch<{success: true; data: PostNotesPageDto}>('GET', `${base}${query}`).then(
      response => {
        if (!live) return;
        setNotes(response.data.data);
        setCursor(response.data.nextCursor);
        setHighlighted(response.data.highlightedNoteId);
      },
      cause => live && (setNotes([]), setError(failure(cause, t('Something went wrong!')))),
    );
    network.fetch<{success: true; data: PostNoteMentionableDto[]}>('GET', `/workspaces/${workspaceId}/posts/${postId}/mentionables`).then(response => live && setPeople(response.data), () => undefined);
    return () => {
      live = false;
    };
  }, [base, highlightNoteId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (notes) onCount?.(notes.length);
  }, [notes?.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const older = useCallback(async () => {
    if (!cursor) return;
    try {
      const response = await network.fetch<{success: true; data: PostNotesPageDto}>('GET', `${base}?cursor=${encodeURIComponent(cursor)}`);
      // A note an older page repeats after a newer one was added is shown once.
      setNotes(current => [...(current ?? []), ...response.data.data.filter(row => !(current ?? []).some(existing => existing.id === row.id))]);
      setCursor(response.data.nextCursor);
    } catch (cause) {
      setError(failure(cause, t('Something went wrong!')));
    }
  }, [base, cursor, t]);

  const send = async () => {
    const value = text;
    if (value.trim() === '' || sending) return;
    setSending(true);
    setError(null);
    try {
      const response = await network.fetch<{success: true; data: PostNoteDto}>('POST', base, {body: editorTextToBody(value.trimEnd(), picked, t('all'))} as never);
      setNotes(current => [response.data, ...(current ?? [])]);
      // What was typed while the note was on its way stays; only the sent text goes.
      setText(current => (current.startsWith(value) ? current.slice(value.length) : ''));
      setPicked({});
    } catch (cause) {
      setError(failure(cause, t("Couldn't save your note. Try again.")));
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="space-y-3" data-testid={`post-notes-${postId}`} aria-label={t('Notes')}>
      <NoteField value={text} onChange={setText} people={people} picked={picked} onPick={(name, id) => setPicked(current => (id ? {...current, [name]: id} : current))} onSubmit={() => void send()} testId={`post-notes-field-${postId}`} />
      <div className="flex items-center justify-between gap-2">
        <span className={`text-xs ${text.length > MAX ? 'text-red-600' : 'text-neutral-500'}`}>{text.length}/{MAX}</span>
        <Button type="button" size="sm" disabled={text.trim() === '' || sending || text.length > MAX} data-testid={`post-notes-send-${postId}`} onClick={() => void send()}>{t('Send')}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-red-600" data-testid={`post-notes-error-${postId}`}>{error}</p>}
      {notes !== null && notes.length === 0 && <p className="text-sm text-neutral-500" data-testid={`post-notes-empty-${postId}`}>{t('No notes yet. Only your team sees them.')}</p>}
      <ul className="space-y-2" data-testid={`post-notes-list-${postId}`}>
        {(notes ?? []).map(note => (
          <div key={note.id} className={note.id === highlighted ? 'rounded-lg ring-2 ring-neutral-900' : undefined} data-highlighted={note.id === highlighted ? 'true' : undefined}>
            <Note note={note} viewerId={viewerId} people={people} base={base} timezone={timezone} onChange={updated => setNotes(current => (current ?? []).map(row => (row.id === updated.id ? updated : row)))} onRemove={id => setNotes(current => (current ?? []).filter(row => row.id !== id))} />
          </div>
        ))}
      </ul>
      {cursor && <Button type="button" variant="outline" size="sm" data-testid={`post-notes-older-${postId}`} onClick={() => void older()}>{t('Load older notes')}</Button>}
    </section>
  );
}
