import type {PostNoteDto, PostNoteMentionableDto} from '@plunk/types';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {editorTextToBody, mentionMatches, noteToEditorText, openMention} from '../../../lib/publish/notes';
import {PostNotes} from '../notes/PostNotes';
import {installDomShims} from './libraryFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));

const ANA = '11111111-1111-4111-8111-111111111111';
const BIA = '22222222-2222-4222-8222-222222222222';
const people: PostNoteMentionableDto[] = [{id: ANA, name: 'ana@example.com', photoUrl: null, timezone: 'UTC'}, {id: BIA, name: 'bia@example.com', photoUrl: null, timezone: 'UTC'}];
const note = (id: string, overrides: Partial<PostNoteDto> = {}): PostNoteDto => ({
  id, body: `note ${id}`, userId: ANA, mentions: [], parts: [{type: 'text', text: `note ${id}`}], reactions: [],
  createdAt: '2030-01-01T10:00:00Z', updatedAt: '2030-01-01T10:00:00Z', user: {id: ANA, name: 'ana@example.com', photoUrl: null}, ...overrides,
});

/** An in-memory API of the notes of one post. */
function server(initial: PostNoteDto[] = [], pages: Record<string, {data: PostNoteDto[]; nextCursor: string | null}> = {}) {
  const calls: Array<[string, string, unknown]> = [];
  mocks.fetch.mockImplementation(async (method, path, body) => {
    calls.push([method, path, body]);
    if (path.endsWith('/mentionables')) return {success: true, data: people};
    if (method === 'GET' && path.includes('cursor=')) return {success: true, data: {...pages[new URL(`http://x${path}`).searchParams.get('cursor')!]!, highlightedNoteId: null}};
    if (method === 'GET') return {success: true, data: {data: initial, nextCursor: pages.first ? 'first' : null, highlightedNoteId: null}};
    if (method === 'POST') return {success: true, data: note('new', {body: (body as {body: string}).body, parts: [{type: 'text', text: (body as {body: string}).body}]})};
    throw new Error(`unexpected ${method} ${path}`);
  });
  return calls;
}

beforeEach(() => installDomShims());
afterEach(() => {
  cleanup();
  mocks.fetch.mockReset();
});

const mount = (props: Partial<Parameters<typeof PostNotes>[0]> = {}) => render(<PostNotes workspaceId="studio" postId="p1" viewerId={ANA} {...props} />);
const field = () => screen.getByTestId('post-notes-field-p1') as HTMLTextAreaElement;

describe('note text helpers', () => {
  it('turn picked @Name text into markup, longest name first, and back', () => {
    expect(editorTextToBody('Hi @Ana Maria and @Ana, @all', {'@Ana': ANA, '@Ana Maria': BIA}, 'all')).toBe(`Hi @[user:${BIA}] and @[user:${ANA}], @[everyone]`);
    const {text, people: map} = noteToEditorText([{type: 'text', text: 'Hi '}, {type: 'mention', id: ANA, name: null}, {type: 'everyone'}], 'unknown', 'all');
    expect(text).toBe('Hi @unknown@all');
    expect(map).toEqual({'@unknown': ANA});
    expect(openMention('hello @an', 9)).toEqual({start: 6, query: 'an'});
    expect(openMention('mail@x', 6)).toBeNull();
    expect(mentionMatches(people, 'BIA', 'all').map(row => row.name)).toEqual(['bia@example.com']);
    expect(mentionMatches(people, '', 'all')[0]).toEqual({id: null, name: 'all'});
  });
});

// Ported from TryPost: tests/Browser/PostNotesTest.php (the editor is a textarea with a mention list, not TipTap chips).
describe('post notes', () => {
  it('a note mentions a teammate picked from the list and takes reactions', async () => {
    const calls = server();
    mount();
    await waitFor(() => expect(screen.getByTestId('post-notes-empty-p1')).toBeTruthy());
    await userEvent.type(field(), 'Hi @bi');
    await userEvent.click(await screen.findByTestId(`post-notes-field-p1-mention-${BIA}`));
    expect(field().value).toBe('Hi @bia@example.com ');
    await userEvent.type(field(), 'ok');
    await userEvent.click(screen.getByTestId('post-notes-send-p1'));
    await screen.findByTestId('post-note-new');
    expect(calls.find(([method]) => method === 'POST')![2]).toEqual({body: `Hi @[user:${BIA}] ok`});
    await userEvent.click(screen.getByTestId('post-note-react-new'));
    mocks.fetch.mockResolvedValueOnce({success: true, data: note('new', {reactions: [{emoji: '🎉', count: 1, users: [{id: ANA, name: 'ana@example.com'}]}]})});
    await userEvent.click(screen.getByTestId('post-note-pick-new-🎉'));
    expect((await screen.findByTestId('post-note-reaction-new-🎉')).textContent).toContain('1');
    expect(mocks.fetch).toHaveBeenLastCalledWith('PUT', '/workspaces/studio/posts/p1/notes/new/reaction', {emoji: '🎉'});
  });

  it('the mention list works from the keyboard, says when nobody matches, and Esc closes it', async () => {
    server();
    mount();
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
    await userEvent.type(field(), '@');
    const options = await screen.findAllByRole('option');
    expect(options.map(option => option.textContent)[0]).toContain('all');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(field().value).toBe('@ana@example.com ');
    await userEvent.type(field(), '@zzz');
    expect(await screen.findByTestId('post-notes-field-p1-no-mentionables')).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('post-notes-field-p1-mentions')).toBeNull();
  });

  it('@all is offered first in the list and goes as everyone', async () => {
    const calls = server();
    mount();
    await userEvent.type(field(), '@');
    await userEvent.keyboard('{Enter}');
    expect(field().value).toBe('@all ');
    await userEvent.click(screen.getByTestId('post-notes-send-p1'));
    await screen.findByTestId('post-note-new');
    expect(calls.find(([method]) => method === 'POST')![2]).toEqual({body: '@[everyone]'});
  });

  it('the note composer enables send only with text and sends on Enter but not Shift+Enter', async () => {
    const calls = server();
    mount();
    const send = screen.getByTestId('post-notes-send-p1') as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await userEvent.type(field(), 'line one');
    expect(send.disabled).toBe(false);
    await userEvent.keyboard('{Shift>}{Enter}{/Shift}line two');
    expect(field().value).toBe('line one\nline two');
    expect(calls.filter(([method]) => method === 'POST')).toHaveLength(0);
    await userEvent.keyboard('{Enter}');
    await screen.findByTestId('post-note-new');
    expect(calls.find(([method]) => method === 'POST')![2]).toEqual({body: 'line one\nline two'});
    expect(field().value).toBe('');
  });

  it('text typed while a note is sending stays in the composer without the sent text', async () => {
    server();
    let release!: () => void;
    const gate = new Promise<void>(resolve => void (release = resolve));
    mocks.fetch.mockImplementation(async (method, path) => {
      if (path.endsWith('/mentionables')) return {success: true, data: people};
      if (method === 'GET') return {success: true, data: {data: [], nextCursor: null, highlightedNoteId: null}};
      await gate;
      return {success: true, data: note('slow', {body: 'first'})};
    });
    mount();
    await userEvent.type(field(), 'first');
    await userEvent.click(screen.getByTestId('post-notes-send-p1'));
    fireEvent.change(field(), {target: {value: 'first and more'}});
    release();
    await screen.findByTestId('post-note-slow');
    await waitFor(() => expect(field().value).toBe(' and more'));
  });

  it('a mention of someone who no longer exists reads as unknown, and stays unknown in its edit', async () => {
    const gone = note('g1', {body: `Hi @[user:${BIA}]`, parts: [{type: 'text', text: 'Hi '}, {type: 'mention', id: BIA, name: null}]});
    const calls = server([gone]);
    mount();
    expect((await screen.findByTestId('post-note-mention-g1-1')).textContent).toBe('@unknown');
    mocks.fetch.mockImplementationOnce(async (method, path, body) => (calls.push([method, path, body]), {success: true, data: gone}));
    await userEvent.click(screen.getByTestId('post-note-edit-button-g1'));
    expect((screen.getByTestId('post-note-edit-g1') as HTMLTextAreaElement).value).toBe('Hi @unknown');
    await userEvent.click(screen.getByTestId('post-note-save-g1'));
    expect(calls.find(([method]) => method === 'PUT')![2]).toEqual({body: `Hi @[user:${BIA}]`});
  });

  it('Backspace removes a mention whole, leaving no @ behind, and Enter sends while the list finds nobody', async () => {
    const calls = server();
    mount();
    await userEvent.type(field(), '@an');
    await userEvent.keyboard('{Enter}');
    expect(field().value).toBe('@ana@example.com ');
    await userEvent.keyboard('{Backspace}');
    expect(field().value).toBe('');
    await userEvent.type(field(), 'plain @qq');
    await userEvent.keyboard('{Enter}');
    await screen.findByTestId('post-note-new');
    expect(calls.find(([method]) => method === 'POST')![2]).toEqual({body: 'plain @qq'});
  });

  it('an edit the server refuses keeps the editor open with the text and says why, and Esc cancels', async () => {
    server([note('e1')]);
    mount();
    await userEvent.click(await screen.findByTestId('post-note-edit-button-e1'));
    mocks.fetch.mockRejectedValueOnce(new Error('Notes can have up to 2000 characters.'));
    await userEvent.click(screen.getByTestId('post-note-save-e1'));
    expect((await screen.findByTestId('post-note-error-e1')).textContent).toBe('Notes can have up to 2000 characters.');
    expect((screen.getByTestId('post-note-edit-e1') as HTMLTextAreaElement).value).toBe('note e1');
    await userEvent.click(screen.getByTestId('post-note-edit-e1'));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('post-note-edit-e1')).toBeNull();
  });

  it('a refused delete or reaction says so, and only the author edits or deletes', async () => {
    server([note('own'), note('theirs', {userId: BIA, user: {id: BIA, name: 'bia@example.com', photoUrl: null}})]);
    mount();
    await screen.findByTestId('post-note-own');
    expect(screen.queryByTestId('post-note-delete-theirs')).toBeNull();
    mocks.fetch.mockRejectedValueOnce(new Error('nope'));
    await userEvent.click(screen.getByTestId('post-note-delete-own'));
    expect((await screen.findByTestId('post-note-error-own')).textContent).toBe('nope');
    expect(screen.getByTestId('post-note-own')).toBeTruthy();
    mocks.fetch.mockRejectedValueOnce(new Error('no reaction'));
    await userEvent.click(screen.getByTestId('post-note-react-theirs'));
    await userEvent.click(screen.getByTestId('post-note-pick-theirs-👍'));
    expect((await screen.findByTestId('post-note-error-theirs')).textContent).toBe('no reaction');
    mocks.fetch.mockResolvedValueOnce({});
    await userEvent.click(screen.getByTestId('post-note-delete-own'));
    await waitFor(() => expect(screen.queryByTestId('post-note-own')).toBeNull());
  });

  it('older notes load by cursor, and one an older page repeats after a new one is shown once', async () => {
    server([note('n3'), note('n2')], {first: {data: [note('n2'), note('n1')], nextCursor: null}});
    const counts: number[] = [];
    mount({onCount: count => void counts.push(count)});
    await screen.findByTestId('post-note-n3');
    await userEvent.click(screen.getByTestId('post-notes-older-p1'));
    await screen.findByTestId('post-note-n1');
    expect(screen.getAllByTestId(/^post-note-n\d$/)).toHaveLength(3);
    expect(screen.queryByTestId('post-notes-older-p1')).toBeNull();
    expect(counts.at(-1)).toBe(3);
  });

  it('a note timestamp follows the display zone and the notes of another post replace the thread', async () => {
    server([note('t1', {createdAt: '2030-01-01T02:00:00Z'})]);
    const view = mount({timezone: 'America/Sao_Paulo'});
    expect((await screen.findByTestId('post-note-time-t1')).getAttribute('title')).toMatch(/11:00 PM|23:00/);
    server([note('other')]);
    view.rerender(<PostNotes workspaceId="studio" postId="p2" viewerId={ANA} />);
    expect(await screen.findByTestId('post-note-other')).toBeTruthy();
    expect(screen.queryByTestId('post-note-t1')).toBeNull();
  });
});
