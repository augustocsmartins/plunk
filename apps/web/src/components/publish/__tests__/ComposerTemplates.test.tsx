import type {LibraryTemplateDto, PostTemplateDto, TemplatePickerDto} from '@plunk/types';
import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {composerSlots} from '../composer/composerSlots';
import {ig1, renderComposer, setupDom} from './composerFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const library = (key: string, overrides: Partial<LibraryTemplateDto> = {}): LibraryTemplateDto => ({key, emoji: '💡', type: 'tip', audiences: ['business'], format: 'single', goal: 'education', featured: false, title: `Library ${key}`, description: `About ${key}`, body: `• ${key} body`, ...overrides});
const custom = (id: string, visibility: 'team' | 'personal', overrides: Partial<PostTemplateDto> = {}): PostTemplateDto => ({id, emoji: null, title: `Title ${id}`, description: null, body: `Body ${id}`, visibility, author: 'alice@test.com', canEdit: true, canChangeVisibility: true, createdAt: '2030-01-01T00:00:00.000Z', ...overrides});

/** A tiny server: the picker filters its lists by the search, delete drops the row. */
function server(initial: {library: LibraryTemplateDto[]; team: PostTemplateDto[]; personal: PostTemplateDto[]}) {
  const state = {...initial, failPicker: false, pickerCalls: [] as string[], deleted: [] as string[], deleteFails: false};
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method: string, path: string) => {
    if (method === 'GET' && path.includes('/post-templates/picker')) {
      state.pickerCalls.push(path);
      if (state.failPicker) throw new Error('boom');
      const term = (new URL(`http://x${path}`).searchParams.get('search') ?? '').toLowerCase();
      const match = (row: {title: string; description?: string | null}) => !term || row.title.toLowerCase().includes(term) || (row.description ?? '').toLowerCase().includes(term);
      const data: TemplatePickerDto = {library: state.library.filter(match), team: state.team.filter(match), personal: state.personal.filter(match), hasMore: {team: false, personal: false}};
      return {success: true, data};
    }
    if (method === 'DELETE') {
      if (state.deleteFails) throw new Error('nope');
      const id = path.split('/').pop()!;
      state.deleted.push(id);
      state.team = state.team.filter(row => row.id !== id);
      state.personal = state.personal.filter(row => row.id !== id);
      return {};
    }
    return {success: true, data: {}};
  });
  return state;
}

const caption = () => screen.getByTestId('composer-caption-ig1') as HTMLTextAreaElement;
const open = async (content = '', aiEnabled = false) => {
  const view = renderComposer({slots: composerSlots(), socialAccounts: [ig1], aiEnabled});
  await view.user.click(screen.getByTestId('composer-add-account'));
  await view.user.click(screen.getByTestId('composer-account-option-ig1'));
  await view.user.keyboard('{Escape}');
  if (content) fireEvent.change(caption(), {target: {value: content}});
  await view.user.click(screen.getByTestId('composer-templates-toggle'));
  return view;
};

beforeEach(() => void window.localStorage.clear());

// Ported from TryPost: tests/Browser/ComposerTemplatesTest.php (the panel; create, edit and duplicate are D10's dialogs).
describe('the composer templates panel', () => {
  it('a library card appends its body after the draft', async () => {
    server({library: [library('quick_win')], team: [], personal: []});
    const {user} = await open('Hello');
    await user.click(await screen.findByTestId('composer-template-quick_win'));
    expect(caption().value).toBe('Hello\n\n• quick_win body');
    expect(screen.getByTestId('composer-templates-panel')).toBeTruthy();
  });

  it('a template inserted into an empty card is the whole text, without a leading gap', async () => {
    server({library: [library('quick_win')], team: [], personal: []});
    const {user} = await open();
    await user.click(await screen.findByTestId('composer-template-open-quick_win'));
    expect(caption().value).toBe('• quick_win body');
  });

  it('the scopes are underline tabs, not pills', async () => {
    server({library: [library('quick_win')], team: [], personal: []});
    await open();
    await screen.findByTestId('composer-template-quick_win');
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map(tab => tab.textContent)).toEqual(['Discover', 'Team', 'Personal']);
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
    expect(tabs[0]!.className).toContain('after:opacity-100');
    expect(tabs[1]!.className).toContain('after:opacity-0');
    for (const tab of tabs) expect(tab.className).not.toMatch(/(^|\s)(rounded|bg-)/);
  });

  it('the tabs move with the arrow keys and wrap around', async () => {
    server({library: [], team: [], personal: []});
    const {user} = await open();
    const discover = await screen.findByTestId('composer-templates-tab-discover');
    discover.focus();
    await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(screen.getByTestId('composer-templates-tab-personal').getAttribute('aria-selected')).toBe('true'));
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(screen.getByTestId('composer-templates-tab-discover').getAttribute('aria-selected')).toBe('true'));
  });

  it('a template goes to the text of the open card only', async () => {
    // One network exists in this stage; with several (stage 5) the same insert writes to the expanded network's override.
    server({library: [], team: [custom('t1', 'team', {body: 'Team body'})], personal: []});
    const {user} = await open('Hello world');
    await user.click(screen.getByTestId('composer-templates-tab-team'));
    await user.click(await screen.findByTestId('composer-template-t1'));
    expect(caption().value).toBe('Hello world\n\nTeam body');
  });

  it('the personal tab lists only the actor templates with their badge and search narrows it', async () => {
    const state = server({library: [], team: [custom('t1', 'team')], personal: [custom('mine', 'personal', {title: 'Monday recap'}), custom('other', 'personal', {title: 'Friday wins'})]});
    const {user} = await open();
    await user.click(screen.getByTestId('composer-templates-tab-personal'));
    await screen.findByTestId('composer-template-mine');
    expect(screen.getByTestId('composer-template-other')).toBeTruthy();
    expect(screen.queryByTestId('composer-template-t1')).toBeNull();
    expect(screen.getByTestId('composer-template-visibility-mine').textContent).toBe('Only me');
    await user.type(screen.getByTestId('composer-templates-search'), 'Monday');
    await waitFor(() => expect(screen.queryByTestId('composer-template-other')).toBeNull());
    expect(screen.getByTestId('composer-template-mine')).toBeTruthy();
    expect(state.pickerCalls.at(-1)).toContain('search=Monday');
  });

  it('the team badge says "My team" and search matches the description too', async () => {
    server({library: [], team: [custom('t1', 'team', {title: 'Launch', description: 'Checklist for launch day'})], personal: []});
    const {user} = await open();
    await user.click(screen.getByTestId('composer-templates-tab-team'));
    await screen.findByTestId('composer-template-t1');
    expect(screen.getByTestId('composer-template-visibility-t1').textContent).toBe('My team');
    await user.type(screen.getByTestId('composer-templates-search'), 'checklist');
    await waitFor(() => expect(mocks.fetch.mock.calls.at(-1)![1]).toContain('search=checklist'));
    expect(screen.getByTestId('composer-template-t1')).toBeTruthy();
  });

  it('an older answer never replaces a newer one', async () => {
    const resolvers: Array<() => void> = [];
    server({library: [], team: [], personal: []});
    mocks.fetch.mockImplementation((_method: string, path: string) => new Promise(resolve => {
      const stale = !path.includes('search=');
      resolvers.push(() => resolve({success: true, data: {library: [stale ? library('old') : library('new')], team: [], personal: [], hasMore: {team: false, personal: false}}}));
    }));
    const {user} = await open();
    await user.type(screen.getByTestId('composer-templates-search'), 'n');
    await waitFor(() => expect(resolvers.length).toBe(2));
    resolvers[1]!();
    await screen.findByTestId('composer-template-new');
    resolvers[0]!();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(screen.queryByTestId('composer-template-old')).toBeNull();
    expect(screen.getByTestId('composer-template-new')).toBeTruthy();
  });

  it('the filter narrows Discover with AND across facets and offers only what the library has', async () => {
    server({library: [library('a', {type: 'tip', goal: 'education'}), library('b', {type: 'story', goal: 'connection'}), library('c', {type: 'tip', goal: 'connection'})], team: [], personal: []});
    const {user} = await open();
    await screen.findByTestId('composer-template-a');
    await user.click(screen.getByTestId('composer-templates-filter'));
    expect(screen.queryByTestId('composer-templates-filter-type-opinion')).toBeNull();
    await user.click(screen.getByTestId('composer-templates-filter-type-tip'));
    await user.click(screen.getByTestId('composer-templates-filter-goal-connection'));
    expect(screen.queryByTestId('composer-template-a')).toBeNull();
    expect(screen.queryByTestId('composer-template-b')).toBeNull();
    expect(screen.getByTestId('composer-template-c')).toBeTruthy();
    await user.click(screen.getByTestId('composer-templates-filter-reset'));
    expect(screen.getAllByTestId(/^composer-template-[abc]$/)).toHaveLength(3);
  });

  it('the filter is only on Discover and an empty result says nothing matches', async () => {
    server({library: [library('a')], team: [], personal: []});
    const {user} = await open();
    await screen.findByTestId('composer-template-a');
    await user.click(screen.getByTestId('composer-templates-tab-team'));
    expect(screen.queryByTestId('composer-templates-filter')).toBeNull();
    expect(await screen.findByTestId('composer-templates-empty')).toHaveProperty('textContent', 'No templates here yet.');
    await user.type(screen.getByTestId('composer-templates-search'), 'zzz');
    await waitFor(() => expect(screen.getByTestId('composer-templates-empty').textContent).toBe('No templates match your search'));
  });

  it('the AI assistant and preview modes still work and only one toggle is pressed', async () => {
    server({library: [library('a')], team: [], personal: []});
    const {user} = await open('', true);
    const pressed = () => document.querySelectorAll('[data-testid="composer-templates-toggle"][aria-pressed="true"], [data-testid="composer-ai-assistant"][aria-pressed="true"], [data-testid="composer-preview-toggle"][aria-pressed="true"]').length;
    expect(screen.getByTestId('composer-templates-toggle').getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByTestId('composer-ai-assistant'));
    expect(screen.getByTestId('composer-assistant-panel')).toBeTruthy();
    expect(screen.queryByTestId('composer-templates-panel')).toBeNull();
    expect(screen.getByTestId('composer-ai-assistant').getAttribute('aria-pressed')).toBe('true');
    expect(pressed()).toBe(1);
    await user.click(screen.getByTestId('composer-preview-toggle'));
    expect(screen.getByTestId('composer-previews-scroll')).toBeTruthy();
    expect(screen.queryByTestId('composer-assistant-panel')).toBeNull();
    expect(screen.getByTestId('composer-preview-toggle').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('composer-templates-toggle').getAttribute('aria-pressed')).toBe('false');
    expect(pressed()).toBe(1);
  });

  it('deleting from the panel asks without a keyword, removes only that template and never touches the draft', async () => {
    const state = server({library: [], team: [], personal: [custom('p1', 'personal', {title: 'Old title'}), custom('p2', 'personal', {title: 'Keep me'})]});
    const {user} = await open('Hello');
    await user.click(screen.getByTestId('composer-templates-tab-personal'));
    await screen.findByTestId('composer-template-p1');
    await user.click(screen.getByTestId('composer-template-menu-p1'));
    await user.click(await screen.findByTestId('template-delete-p1'));
    const dialog = await screen.findByRole('dialog', {name: 'Delete this template?'});
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    const [cancel, confirm] = within(dialog).getAllByRole('button').filter(button => ['Cancel', 'Delete'].includes(button.textContent ?? ''));
    expect(cancel!.textContent).toBe('Cancel');
    await user.click(confirm!);
    await waitFor(() => expect(screen.queryByTestId('composer-template-p1')).toBeNull());
    expect(state.deleted).toEqual(['p1']);
    expect(screen.getByTestId('composer-template-p2')).toBeTruthy();
    expect(caption().value).toBe('Hello');
  });

  it('a library template has no actions menu and a template the reader cannot edit neither', async () => {
    server({library: [library('a')], team: [custom('t1', 'team', {canEdit: false})], personal: []});
    const {user} = await open();
    await screen.findByTestId('composer-template-a');
    expect(screen.queryByTestId('composer-template-menu-a')).toBeNull();
    await user.click(screen.getByTestId('composer-templates-tab-team'));
    await screen.findByTestId('composer-template-t1');
    expect(screen.queryByTestId('composer-template-menu-t1')).toBeNull();
  });

  it('a failed delete says so and keeps the template listed', async () => {
    const state = server({library: [], team: [], personal: [custom('p1', 'personal')]});
    state.deleteFails = true;
    const {user} = await open();
    await user.click(screen.getByTestId('composer-templates-tab-personal'));
    await screen.findByTestId('composer-template-p1');
    await user.click(screen.getByTestId('composer-template-menu-p1'));
    await user.click(await screen.findByTestId('template-delete-p1'));
    const dialog = await screen.findByRole('dialog', {name: 'Delete this template?'});
    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));
    await waitFor(() => expect(screen.queryByRole('dialog', {name: 'Delete this template?'})).toBeNull());
    expect(screen.getByTestId('composer-template-p1')).toBeTruthy();
  });

  it('a long list says it shows the first results only', async () => {
    server({library: [], team: [custom('t1', 'team')], personal: []});
    const base = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (method: string, path: string) => {
      const result = (await base(method, path)) as {data?: TemplatePickerDto};
      if (result.data) result.data.hasMore = {team: true, personal: false};
      return result;
    });
    const {user} = await open();
    await user.click(screen.getByTestId('composer-templates-tab-team'));
    expect((await screen.findByTestId('composer-templates-refine')).textContent).toBe('Showing the first results. Refine your search to see more.');
  });

  it('every side panel toggle works on a phone and none overflows its header', async () => {
    // jsdom has no layout: the pixel check of the 390px header is in the manual script; here the toggles keep their compact form and each one opens its panel.
    server({library: [library('a')], team: [], personal: []});
    const {user} = await open('', true);
    for (const id of ['composer-templates-toggle', 'composer-ai-assistant']) expect(screen.getByTestId(id).className).toContain('max-lg:w-8');
    expect(screen.getByTestId('composer-preview-toggle').className).toContain('max-lg:hidden');
    await user.click(screen.getByTestId('composer-ai-assistant'));
    expect(screen.getByTestId('composer-assistant-panel')).toBeTruthy();
    expect(screen.getByTestId('composer-preview-panel').className).not.toContain('max-lg:hidden');
    await user.click(screen.getByTestId('composer-templates-toggle'));
    expect(await screen.findByTestId('composer-templates-panel')).toBeTruthy();
    expect(screen.getByTestId('composer-preview-panel').className).not.toContain('max-lg:hidden');
  });

  it('a failed template load shows an inline error and retry recovers', async () => {
    const state = server({library: [library('a')], team: [], personal: []});
    state.failPicker = true;
    const {user} = await open();
    expect((await screen.findByTestId('composer-templates-error')).getAttribute('role')).toBe('alert');
    state.failPicker = false;
    await user.click(screen.getByTestId('composer-templates-retry'));
    await screen.findByTestId('composer-template-a');
    expect(screen.queryByTestId('composer-templates-error')).toBeNull();
  });
});
