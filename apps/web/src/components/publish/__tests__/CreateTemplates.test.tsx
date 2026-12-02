import type {LibraryTemplateDto, PostTemplateDto, TemplatesPageDto} from '@plunk/types';
import {cleanup, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {TemplatesPage} from '../../create/templates/TemplatesPage';
import {renderWithSwr, routerState} from './ideasHarness';
import {installDomShims} from './libraryFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(), openPostComposer: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('sonner', () => ({toast: {success: mocks.toastSuccess, error: mocks.toastError}}));
vi.mock('../composer/composerStore', async importOriginal => ({...(await importOriginal<typeof import('../composer/composerStore')>()), openPostComposer: mocks.openPostComposer}));
vi.mock('next/router', async () => {
  const {routerState: state} = await import('./ideasHarness');
  return {useRouter: () => state.use()};
});

const lib = (key: string, type: string, overrides: Partial<LibraryTemplateDto> = {}): LibraryTemplateDto => ({key, emoji: '💡', type, audiences: ['business'], format: 'single', goal: 'education', featured: false, title: `Library ${key}`, description: `About ${key}`, body: `• ${key} body`, ...overrides});
const custom = (id: string, visibility: 'team' | 'personal', overrides: Partial<PostTemplateDto> = {}): PostTemplateDto => ({id, emoji: null, title: `Title ${id}`, description: null, body: `Body ${id}`, visibility, author: 'alice@test.com', canEdit: true, canChangeVisibility: true, createdAt: '2030-01-01T00:00:00.000Z', ...overrides});

const TYPES = ['tip', 'case_study', 'story', 'how_to', 'question', 'opinion', 'list', 'behind_the_scenes'];
const facets = {types: TYPES, audiences: ['business', 'individual'], formats: ['single', 'thread'], goals: ['engagement', 'education']};

/** The Templates API in memory: Discover rows capped at ten, filters AND across facets, keyset pages of the workspace's templates, writes that answer like the API. */
function server(init: {library: LibraryTemplateDto[]; team?: PostTemplateDto[]; personal?: PostTemplateDto[]}) {
  const state = {library: init.library, team: [...(init.team ?? [])], personal: [...(init.personal ?? [])], requests: [] as Array<{method: string; path: string; body?: unknown}>, nextId: 1, discoverSlow: null as null | Promise<void>};
  const handler = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    state.requests.push({method, path, body});
    const url = new URL(path, 'http://app.test');
    const params = url.searchParams;
    const input = (body ?? {}) as Record<string, unknown>;
    if (method === 'GET' && url.pathname === '/workspaces/studio/create/templates') {
      const view = (params.get('view') as 'team' | 'personal' | null) ?? 'discover';
      const search = (params.get('search') ?? '').toLowerCase();
      const facet = (key: string) => params.getAll(`${key}[]`);
      const filters = {search: search || null, types: facet('types'), audiences: facet('audiences'), formats: facet('formats'), goals: facet('goals')};
      const page: TemplatesPageDto = {view, filters, facets};
      if (params.get('counts') !== '0') page.counts = {discover: state.library.length, team: state.team.length, personal: state.personal.length};
      if (view === 'discover') {
        if (state.discoverSlow && search) await state.discoverSlow;
        const active = search || filters.types.length || filters.audiences.length || filters.formats.length || filters.goals.length;
        if (active) {
          page.library = {results: state.library.filter(entry => (!search || entry.title.toLowerCase().includes(search)) && (!filters.types.length || filters.types.includes(entry.type)) && (!filters.audiences.length || entry.audiences.some(value => filters.audiences.includes(value))))};
        } else {
          page.library = {featured: state.library.filter(entry => entry.featured), rows: TYPES.map(type => ({type, templates: state.library.filter(entry => entry.type === type).slice(0, 10), total: state.library.filter(entry => entry.type === type).length}))};
        }
      } else {
        const rows = (view === 'team' ? state.team : state.personal).filter(entry => !search || entry.title.toLowerCase().includes(search));
        const start = Number(params.get('cursor') ?? 0);
        page.templates = {data: rows.slice(start, start + 2), nextCursor: start + 2 < rows.length ? String(start + 2) : null};
      }
      return {success: true, data: page};
    }
    const rest = url.pathname.replace('/workspaces/studio/post-templates', '');
    const make = (visibility: 'team' | 'personal', overrides: Partial<PostTemplateDto>) => custom(`new-${state.nextId++}`, visibility, overrides);
    const store = (row: PostTemplateDto) => (row.visibility === 'team' ? state.team : state.personal).unshift(row);
    if (method === 'POST' && rest === '') {
      if (!String(input.title ?? '').trim()) return Promise.reject(Object.assign(new Error('This field is required.'), {status: 422, errors: [{field: 'title', message: 'This field is required.'}]}));
      const row = make(input.visibility as 'team' | 'personal', {title: String(input.title), body: String(input.body), emoji: (input.emoji as string) ?? null, description: (input.description as string) ?? null});
      store(row);
      return {success: true, data: row};
    }
    const library = rest.match(/^\/library\/([^/]+)\/duplicate$/);
    if (method === 'POST' && library) {
      const source = state.library.find(entry => entry.key === library[1])!;
      const row = make(input.visibility as 'team' | 'personal', {title: `${source.title} (copy)`, body: source.body, emoji: source.emoji, description: source.description});
      store(row);
      return {success: true, data: row};
    }
    const target = rest.match(/^\/([^/]+)(\/duplicate)?$/);
    if (target) {
      const all = [...state.team, ...state.personal];
      const row = all.find(entry => entry.id === target[1]);
      if (!row) return Promise.reject(Object.assign(new Error('Template not found'), {status: 404}));
      if (method === 'DELETE') {
        state.team = state.team.filter(entry => entry.id !== row.id);
        state.personal = state.personal.filter(entry => entry.id !== row.id);
        return {};
      }
      if (method === 'PUT') {
        const next = {...row, ...(input as Partial<PostTemplateDto>)};
        state.team = state.team.filter(entry => entry.id !== row.id);
        state.personal = state.personal.filter(entry => entry.id !== row.id);
        store(next);
        return {success: true, data: next};
      }
      if (method === 'POST' && target[2]) {
        const copy = make(input.visibility as 'team' | 'personal', {title: `${row.title} (copy)`, body: row.body});
        store(copy);
        return {success: true, data: copy};
      }
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  };
  return {state, handler};
}

let api: ReturnType<typeof server>;
const seed = (init: Parameters<typeof server>[0]) => {
  api = server(init);
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(api.handler);
};
const mount = () => renderWithSwr(<TemplatesPage workspaceId="studio" />, path => mocks.fetch('GET', path));
const library = (count: number, type = 'tip') => Array.from({length: count}, (_, index) => lib(`${type}${index}`, type, {featured: index < 1}));
const writes = () => api.state.requests.filter(request => request.method !== 'GET');

beforeEach(() => {
  installDomShims();
  window.localStorage.clear();
  routerState.set({});
  routerState.replace.mockClear();
  mocks.openPostComposer.mockClear();
  mocks.toastSuccess.mockClear();
  seed({library: [...library(12, 'tip'), ...library(3, 'story')], team: [custom('t1', 'team', {title: 'Team recap'})], personal: [custom('p1', 'personal', {title: 'My template'})]});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Ported from TryPost: tests/Browser/CreateTemplatesTest.php (the pixels of the dialogs and the click outside are in the manual script).
describe('the templates page', () => {
  it('discover shows the featured band, capped rows and the scope counts', async () => {
    mount();
    await screen.findByTestId('templates-featured');
    expect(within(screen.getByTestId('templates-featured')).getAllByRole('article')).toHaveLength(2);
    const tip = screen.getByTestId('templates-row-tip');
    expect(within(tip).getAllByRole('article')).toHaveLength(10);
    expect(within(tip).getByTestId('templates-see-all-tip')).toBeTruthy();
    expect(screen.getByTestId('templates-count-discover').textContent).toBe('15');
    expect(screen.getByTestId('templates-count-team').textContent).toBe('1');
    expect(screen.getByTestId('templates-count-personal').textContent).toBe('1');
    expect(screen.getByTestId('templates-scope-discover').getAttribute('aria-selected')).toBe('true');
  });

  it('the filter narrows the library, updates the url and resets', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('templates-featured');
    await user.click(screen.getByTestId('templates-filter'));
    await user.click(await screen.findByTestId('templates-filter-type-story'));
    await waitFor(() => expect(routerState.get()['types[]']).toEqual(['story']));
    await waitFor(() => expect(screen.queryByTestId('templates-featured')).toBeNull());
    expect(screen.queryByTestId('templates-featured')).toBeNull();
    expect(screen.getAllByRole('article')).toHaveLength(3);
    await user.click(await screen.findByTestId('templates-filter-reset'));
    await waitFor(() => expect(routerState.get()['types[]']).toBeUndefined());
    await screen.findByTestId('templates-featured');
  });

  it('see all on a row filters the library to that type', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId('templates-see-all-tip'));
    await waitFor(() => expect(routerState.get()['types[]']).toEqual(['tip']));
  });

  it('a library card opens its detail in place and use template opens the composer', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId('library-featured-open-tip0'));
    const detail = await screen.findByTestId('template-detail');
    expect(within(detail).getByTestId('template-detail-title').textContent).toBe('Library tip0');
    expect(within(detail).getByTestId('template-detail-body').textContent).toBe('• tip0 body');
    expect(routerState.replace).not.toHaveBeenCalled();
    await user.click(within(detail).getByTestId('template-detail-use'));
    expect(mocks.openPostComposer).toHaveBeenCalledWith({draft: {content: '• tip0 body', media: [], scheduled_at: null, label_ids: []}});
    expect(screen.queryByTestId('template-detail')).toBeNull();
  });

  it('copy template copies the body and says so', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', {...navigator, clipboard: {writeText}});
    mount();
    await user.click(await screen.findByTestId('library-featured-open-tip0'));
    await user.click(await screen.findByTestId('template-detail-copy'));
    expect(writeText).toHaveBeenCalledWith('• tip0 body');
    expect((await screen.findByTestId('template-detail-copy')).textContent).toBe('Copied');
  });

  it('creating a personal template shows the card without a success toast', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('templates-featured');
    await user.click(screen.getByTestId('templates-new'));
    await user.type(await screen.findByTestId('template-title'), 'Launch day');
    await user.type(screen.getByTestId('template-body'), '• Hook');
    await user.click(screen.getByTestId('template-editor-save'));
    await waitFor(() => expect(writes()).toEqual([{method: 'POST', path: '/workspaces/studio/post-templates', body: {emoji: null, title: 'Launch day', description: null, body: '• Hook', visibility: 'personal'}}]));
    await waitFor(() => expect(routerState.get().view).toBe('personal'));
    expect(await screen.findByText('Launch day')).toBeTruthy();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it('the editor refuses a missing title and body before sending', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId('templates-new'));
    await user.click(await screen.findByTestId('template-editor-save'));
    expect(await screen.findByTestId('template-error-title')).toBeTruthy();
    expect(screen.getByTestId('template-error-body')).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it('duplicating a library template into the team scope adds the copy suffix', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId('library-featured-open-tip0'));
    await user.click(await screen.findByTestId('template-detail-duplicate'));
    const dialog = await screen.findByTestId('template-duplicate-dialog');
    expect(within(dialog).getByText('Duplicate “Library tip0”')).toBeTruthy();
    await user.click(within(dialog).getByTestId('template-duplicate-target'));
    await user.click(await screen.findByRole('option', {name: /My team/}));
    await user.click(within(dialog).getByTestId('template-duplicate-confirm'));
    await waitFor(() => expect(writes()).toEqual([{method: 'POST', path: '/workspaces/studio/post-templates/library/tip0/duplicate', body: {visibility: 'team', locale: 'en'}}]));
    await waitFor(() => expect(routerState.get().view).toBe('team'));
    expect(await screen.findByText('Library tip0 (copy)')).toBeTruthy();
  });

  it('deleting a template asks for confirmation without typing a keyword', async () => {
    const user = userEvent.setup();
    routerState.set({view: 'team'});
    mount();
    await screen.findByTestId('template-team-t1');
    await user.click(screen.getByTestId('template-team-menu-t1'));
    await user.click(await screen.findByTestId('template-delete-t1'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete this template?')).toBeTruthy();
    expect(within(dialog).getByText('This permanently deletes the template. Posts already created from it are not affected.')).toBeTruthy();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));
    await waitFor(() => expect(writes()).toEqual([{method: 'DELETE', path: '/workspaces/studio/post-templates/t1', body: undefined}]));
    await waitFor(() => expect(screen.queryByTestId('template-team-t1')).toBeNull());
  });

  it('editing a template from its menu updates the card and the row', async () => {
    const user = userEvent.setup();
    routerState.set({view: 'personal'});
    mount();
    await screen.findByTestId('template-personal-p1');
    await user.click(screen.getByTestId('template-personal-menu-p1'));
    await user.click(await screen.findByTestId('template-edit-p1'));
    const title = await screen.findByTestId('template-title');
    expect((title as HTMLInputElement).value).toBe('My template');
    await user.clear(title);
    await user.type(title, 'Renamed');
    await user.click(screen.getByTestId('template-editor-save'));
    await waitFor(() => expect(writes()).toEqual([{method: 'PUT', path: '/workspaces/studio/post-templates/p1', body: expect.objectContaining({title: 'Renamed', visibility: 'personal'})}]));
    expect(await screen.findByText('Renamed')).toBeTruthy();
    expect(screen.queryByText('My template')).toBeNull();
  });

  it("a picked emoji is kept among the user's recents in this browser", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId('templates-new'));
    await user.click(await screen.findByTestId('template-emoji-pick-🚀'));
    expect((screen.getByTestId('template-emoji-input') as HTMLInputElement).value).toBe('🚀');
    await user.click(screen.getByTestId('template-editor-cancel'));
    await user.click(screen.getByTestId('templates-new'));
    expect(within(await screen.findByTestId('template-emoji-recents')).getByTestId('template-emoji-recent-🚀')).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem('plunk.templates.recentEmojis')!)).toEqual(['🚀']);
  });

  it('a card opens with Enter and Space from its own button', async () => {
    const user = userEvent.setup();
    routerState.set({view: 'team'});
    mount();
    const open = await screen.findByTestId('template-team-open-t1');
    open.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByTestId('template-detail')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('template-detail')).toBeNull());
    screen.getByTestId('template-team-open-t1').focus();
    await user.keyboard(' ');
    expect(await screen.findByTestId('template-detail')).toBeTruthy();
  });

  it('only the creator can change the visibility of a team template', async () => {
    const user = userEvent.setup();
    seed({library: library(2), team: [custom('t1', 'team', {canChangeVisibility: false, author: 'bob@test.com'}), custom('t2', 'team')], personal: []});
    routerState.set({view: 'team'});
    mount();
    await screen.findByTestId('template-team-t1');
    await user.click(screen.getByTestId('template-team-menu-t1'));
    await user.click(await screen.findByTestId('template-edit-t1'));
    expect(await screen.findByTestId('template-visibility')).toHaveProperty('disabled', true);
    expect(screen.getByTestId('template-visibility-hint').textContent).toBe('Only the creator can change this.');
    await user.click(screen.getByTestId('template-editor-cancel'));
    await user.click(screen.getByTestId('template-team-menu-t2'));
    await user.click(await screen.findByTestId('template-edit-t2'));
    expect(await screen.findByTestId('template-visibility')).toHaveProperty('disabled', false);
  });

  it('dialogs put cancel before the primary action', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId('templates-new'));
    const editor = await screen.findByTestId('template-editor');
    const names = within(editor).getAllByRole('button').filter(button => ['template-editor-cancel', 'template-editor-save'].includes(button.getAttribute('data-testid') ?? '')).map(button => button.getAttribute('data-testid'));
    expect(names).toEqual(['template-editor-cancel', 'template-editor-save']);
    await user.click(screen.getByTestId('template-editor-cancel'));
    await user.click(await screen.findByTestId('library-featured-open-tip0'));
    await user.click(await screen.findByTestId('template-detail-duplicate'));
    const dialog = await screen.findByTestId('template-duplicate-dialog');
    const order = within(dialog).getAllByRole('button').map(button => button.getAttribute('data-testid'));
    expect(order.indexOf('template-duplicate-cancel')).toBeLessThan(order.indexOf('template-duplicate-confirm'));
  });

  it('a matching discover search keeps the rows until the results arrive', async () => {
    const user = userEvent.setup();
    let release!: () => void;
    mount();
    await screen.findByTestId('templates-featured');
    api.state.discoverSlow = new Promise<void>(resolve => (release = resolve));
    await user.type(screen.getByTestId('templates-search'), 'tip1');
    await waitFor(() => expect(routerState.get().search).toBe('tip1'));
    expect(screen.getByTestId('templates-featured')).toBeTruthy();
    release();
    await waitFor(() => expect(screen.queryByTestId('templates-featured')).toBeNull());
    expect(screen.getAllByRole('article').length).toBeGreaterThan(0);
  });

  it('the detail and the editor close with the close button and escape without touching the url', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId('library-featured-open-tip0'));
    await screen.findByTestId('template-detail');
    await user.click(within(screen.getByTestId('template-detail')).getByRole('button', {name: 'Close'}));
    await waitFor(() => expect(screen.queryByTestId('template-detail')).toBeNull());
    await user.click(screen.getByTestId('templates-new'));
    await screen.findByTestId('template-editor');
    fireEvent.keyDown(screen.getByTestId('template-editor'), {key: 'Escape'});
    await waitFor(() => expect(screen.queryByTestId('template-editor')).toBeNull());
    expect(routerState.replace).not.toHaveBeenCalled();
  });

  it('the visibility select shows a user icon for personal and the channels grid icon for team', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId('templates-new'));
    const select = await screen.findByTestId('template-visibility');
    expect(within(select).getByTestId('template-visibility-icon-personal')).toBeTruthy();
    await user.click(select);
    await user.click(await screen.findByRole('option', {name: /My team/}));
    expect(within(screen.getByTestId('template-visibility')).getByTestId('template-visibility-icon-team')).toBeTruthy();
  });

  it('clicking the active scope again does not duplicate its templates', async () => {
    const user = userEvent.setup();
    routerState.set({view: 'team'});
    mount();
    await screen.findByTestId('template-team-t1');
    await user.click(screen.getByTestId('templates-scope-team'));
    await user.click(screen.getByTestId('templates-scope-team'));
    expect(screen.getAllByTestId('template-team-t1')).toHaveLength(1);
    expect(routerState.replace).not.toHaveBeenCalled();
  });

  it('the team scope loads its next page by cursor', async () => {
    const user = userEvent.setup();
    seed({library: library(2), team: [custom('t1', 'team'), custom('t2', 'team'), custom('t3', 'team')], personal: []});
    routerState.set({view: 'team'});
    mount();
    await screen.findByTestId('template-team-t1');
    expect(screen.queryByTestId('template-team-t3')).toBeNull();
    await user.click(screen.getByTestId('templates-more'));
    expect(await screen.findByTestId('template-team-t3')).toBeTruthy();
    expect(api.state.requests.some(request => request.path.includes('cursor=2') && request.path.includes('counts=0'))).toBe(true);
    expect(screen.queryByTestId('templates-more')).toBeNull();
  });

  it('an empty team and an empty search say so', async () => {
    seed({library: library(2), team: [], personal: []});
    routerState.set({view: 'team'});
    mount();
    expect(await screen.findByText('Share what works with your team')).toBeTruthy();
    cleanup();
    routerState.set({view: 'personal'});
    mount();
    expect(await screen.findByText('Keep your go-to formats handy')).toBeTruthy();
    cleanup();
    routerState.set({search: 'zzz'});
    mount();
    expect(await screen.findByText('No templates match your search')).toBeTruthy();
  });
});
