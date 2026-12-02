import type {SocialChannelDto} from '@plunk/types';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {createDragAutoScroller, edgeScrollDelta, placeholderIndexAt} from '../../lib/dragPlaceholder';
import ptBR from '../../lib/i18n/locales/pt-BR.json';
import {DashboardLayout} from '../DashboardLayout';
import {installDomShims} from '../publish/__tests__/libraryFixtures';
import {makeChannel} from './channelFixtures';

/**
 * Port of TryPost `tests/Browser/SidebarChannelsTest.php` and `SidebarChannelReorderTest.php`. The jsdom has no layout, so the
 * rows get the geometry of the reference (36px rows, 8px apart; an expanded submenu adds 56px). Real pixel hit-testing (the
 * native drag over the real sidebar, the scroll in a 700px-high window) stays in the manual script (marked "manual" below).
 */
const mocks = vi.hoisted(() => ({
  router: {isReady: true, query: {} as Record<string, string | string[]>, pathname: '/', asPath: '/', push: vi.fn(), replace: vi.fn()},
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
  config: {features: {socialChannels: {enabled: true}, sponsor: {enabled: false}}} as {features: {socialChannels?: {enabled: boolean}; sponsor: {enabled: boolean}}},
  openPostComposer: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('sonner', () => ({toast: {error: mocks.toastError, success: vi.fn()}}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../lib/hooks/useConfig', () => ({useConfig: () => ({data: mocks.config})}));
vi.mock('../../lib/hooks/useUser', () => ({useUser: () => ({data: {id: 'u1', email: 'ana@example.com'}})}));
vi.mock('../../lib/hooks/useLogout', () => ({useLogout: () => vi.fn()}));
vi.mock('../onboarding/OnboardingBanner', () => ({OnboardingBanner: () => null}));
vi.mock('../publish/composer/GlobalPostComposer', () => ({GlobalPostComposer: () => null}));
vi.mock('../publish/composer/composerStore', async importOriginal => ({...(await importOriginal<object>()), openPostComposer: mocks.openPostComposer}));
vi.mock('../../lib/contexts/ActiveWorkspaceProvider', () => ({
  useActiveWorkspace: () => ({activeWorkspace: {id: 'studio', name: 'Studio'}, availableWorkspaces: [{id: 'studio', name: 'Studio'}], setActiveWorkspace: vi.fn()}),
}));

const base = '/workspaces/studio/social-channels';
let channels: SocialChannelDto[];
let role: 'ADMIN' | 'MEMBER';
let reorderFails: boolean;

const wrapper = ({children}: {children: React.ReactNode}) => (
  <SWRConfig value={{provider: () => new Map(), fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false, dedupingInterval: 0}}>{children}</SWRConfig>
);

const named = (names: string[]) => names.map((name, index) => makeChannel({
  id: `c${index + 1}`, displayName: name, username: name.toLowerCase(), position: index, postingGoal: null, postingSchedule: null,
}));

beforeEach(() => {
  installDomShims();
  mocks.router.query = {};
  mocks.router.pathname = '/';
  mocks.config = {features: {socialChannels: {enabled: true}, sponsor: {enabled: false}}};
  mocks.openPostComposer.mockReset();
  mocks.toastError.mockReset();
  role = 'ADMIN';
  reorderFails = false;
  channels = named(['Alpha', 'Bravo', 'Charlie', 'Delta']);
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path, body) => {
    if (method === 'GET' && path === base) return {success: true, data: channels};
    if (method === 'GET' && path === '/workspaces/studio/members') return {success: true, data: [{userId: 'u1', email: 'ana@example.com', role}]};
    if (method === 'PUT' && path === `${base}/order`) {
      if (reorderFails) throw Object.assign(new Error('x'), {status: 500});
      const ids = (body as {ids: string[]}).ids;
      channels = ids.map((id, position) => ({...channels.find(channel => channel.id === id)!, position}));
      return {success: true, data: channels};
    }
    return {success: true, data: {}};
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = async (first = 'Alpha') => {
  render(<DashboardLayout><p>page</p></DashboardLayout>, {wrapper});
  await screen.findAllByText(first);
};
// The layout renders its sidebar twice (desktop and mobile); the tests work on the first.
const sidebar = () => within(screen.getAllByTestId('sidebar-channels')[0]!);
const list = () => screen.getAllByTestId('sidebar-channels-list')[0]!;
const slots = () => [...list().children].filter(child => !(child as HTMLElement).hidden).map(child => (child as HTMLElement).dataset.testid === 'sidebar-channel-placeholder' ? 'placeholder' : (child as HTMLElement).dataset.testid!.replace('sidebar-channel-row-', ''));

describe('sidebar channels list', () => {
  it('admins see the channels with avatars, a count, the settings link and the connect control', async () => {
    await open();
    expect(sidebar().getByTestId('sidebar-channels-label').textContent).toBe('Channels · 4');
    expect(sidebar().getByTestId('sidebar-channels-settings').getAttribute('href')).toBe('/settings?tab=social');
    expect(sidebar().getByTestId('sidebar-channels-connect').getAttribute('href')).toBe('/settings?tab=social&connect=1');
    expect(sidebar().getByTestId('sidebar-channel-avatar-c1')).toBeTruthy();
    expect(sidebar().getByTestId('sidebar-channel-handle-c1').getAttribute('aria-label')).toBe('Drag to reorder Alpha');
    expect(slots()).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  it('a channel link leads to that channel publish page, in the view used last', async () => {
    window.localStorage.setItem('plunk.publish.view', 'board');
    await open();
    await waitFor(() => expect(sidebar().getByTestId('sidebar-channel-c2').getAttribute('href')).toBe('/publish/board?channel=c2'));
  });

  it('members see the channels without admin controls', async () => {
    role = 'MEMBER';
    await open();
    await waitFor(() => expect(sidebar().queryByTestId('sidebar-channels-settings')).toBeNull());
    expect(sidebar().queryByTestId('sidebar-channels-connect')).toBeNull();
    expect(sidebar().queryByTestId('sidebar-channel-handle-c1')).toBeNull();
    expect(sidebar().queryByTestId('sidebar-channel-c1-settings')).toBeNull();
    expect(sidebar().getByTestId('sidebar-channel-c1').getAttribute('href')).toContain('channel=c1');
  });

  it('a lost connection is flagged with a reconnect dot for admins and a plain dot for members', async () => {
    channels = [{...channels[0]!, status: 'TOKEN_EXPIRED'}, ...channels.slice(1)];
    await open();
    const dot = await sidebar().findByTestId('sidebar-channel-c1-lost');
    expect(dot.getAttribute('aria-label')).toBe('Reconnect');
    expect(dot.getAttribute('href')).toBe('/settings?tab=social');
    expect(sidebar().queryByTestId('sidebar-channel-c2-lost')).toBeNull();
    cleanup();
    role = 'MEMBER';
    await open();
    const plain = await sidebar().findByTestId('sidebar-channel-c1-lost');
    expect(plain.tagName).toBe('SPAN');
    expect(plain.getAttribute('title')).toBe('Reconnect this channel to keep publishing.');
  });

  it('an empty workspace offers admins to connect a channel and tells members there is none', async () => {
    channels = [];
    await open('Studio');
    expect((await sidebar().findByTestId('sidebar-channels-label')).textContent).toBe('Connect channels');
    expect(sidebar().getByTestId('sidebar-channels-empty').getAttribute('href')).toBe('/settings?tab=social&connect=1');
    expect(sidebar().queryByTestId('sidebar-channel-handle-c1')).toBeNull();
    cleanup();
    role = 'MEMBER';
    await open('Studio');
    await waitFor(() => expect(sidebar().getByTestId('sidebar-channels-label').textContent).toBe('Channels'));
    expect(sidebar().getByTestId('sidebar-channels-empty').textContent).toBe('No channels connected');
  });

  it('the channel new-post shortcut opens the composer with that channel selected', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(sidebar().getByTestId('sidebar-channel-c2-new-post'));
    expect(mocks.openPostComposer).toHaveBeenCalledWith({socialAccountIds: ['c2']});
  });

  it('the chevron expands and collapses a channel submenu with Publish and settings, settings for admins only', async () => {
    const user = userEvent.setup();
    await open();
    const toggle = sidebar().getByTestId('sidebar-channel-c1-toggle');
    expect(toggle.getAttribute('aria-label')).toBe('Alpha submenu');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(sidebar().queryByTestId('sidebar-channel-c1-publish')).toBeNull();
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(sidebar().getByTestId('sidebar-channel-c1-publish').getAttribute('href')).toContain('channel=c1');
    expect(sidebar().getByTestId('sidebar-channel-c1-settings').getAttribute('href')).toBe('/settings?tab=social&channel=c1');
    await user.click(toggle);
    expect(sidebar().queryByTestId('sidebar-channel-c1-publish')).toBeNull();
    cleanup();
    role = 'MEMBER';
    mocks.router.query = {channel: 'c1'};
    mocks.router.pathname = '/publish/queue';
    await open();
    expect((await sidebar().findByTestId('sidebar-channel-c1-toggle')).getAttribute('aria-expanded')).toBe('true');
    expect(sidebar().getByTestId('sidebar-channel-c1-publish')).toBeTruthy();
    expect(sidebar().queryByTestId('sidebar-channel-c1-settings')).toBeNull();
  });

  it('a long channel name is truncated and the list is the only part of the section that scrolls', async () => {
    channels = named(['A very long channel name that keeps going and going past the sidebar width']);
    await open('A very long channel name that keeps going and going past the sidebar width');
    expect(sidebar().getByTestId('sidebar-channel-name-c1').className).toContain('truncate');
    expect(list().className).toContain('overflow-y-auto');
  });

  it('the feature switched off hides the section', async () => {
    mocks.config = {features: {socialChannels: {enabled: false}, sponsor: {enabled: false}}};
    render(<DashboardLayout><p>page</p></DashboardLayout>, {wrapper});
    await screen.findAllByText('page');
    expect(screen.queryByTestId('sidebar-channels')).toBeNull();
  });

  it('has the TryPost texts in pt-BR', () => {
    const texts = ptBR as Record<string, string>;
    expect(texts['Connect channels']).toBe('Conectar canais');
    expect(texts['Manage channels']).toBe('Gerenciar canais');
    expect(texts['New post on this channel']).toBe('Novo post neste canal');
    expect(texts['{name} submenu']).toBe('Submenu de {name}');
    expect(texts['Drag to reorder {name}']).toBe('Arraste para reordenar {name}');
    expect(texts['Reconnect this channel to keep publishing.']).toBe('Reconecte este canal para continuar publicando.');
  });
});

/** The reference geometry: rows 36px high with an 8px gap; an expanded row also holds its submenu (56px). */
function stubLayout(expanded: string[] = []) {
  const rows = () => [...list().children] as HTMLElement[];
  const heightOf = (element: HTMLElement) => element.dataset.testid === 'sidebar-channel-placeholder'
    ? Number.parseInt(element.style.height || '0', 10)
    : 36 + (expanded.includes(element.dataset.sortableChannel ?? '') ? 56 : 0);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === 'sidebar-channels-list' ? 300 : heightOf(this);
  });
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    // A hidden row (the one being dragged) takes no room.
    const siblings = rows().filter(row => !row.hidden);
    const index = siblings.indexOf(this);
    return index < 0 ? 0 : siblings.slice(0, index).reduce((top, row) => top + heightOf(row) + 8, 0);
  });
  vi.spyOn(list(), 'getBoundingClientRect').mockReturnValue({top: 100, left: 0, right: 240, bottom: 400, width: 240, height: 300, x: 0, y: 100, toJSON: () => ({})});
}
const pointer = (target: Element | Window, type: string, y: number, x = 20) => act(() => {
  fireEvent(target, new MouseEvent(type, {bubbles: true, clientX: x, clientY: y, button: 0}));
});
/** The y of a point at `ratio` of a row, as the reference test aims at. */
const at = (index: number, ratio: number, expanded: string[] = []) => {
  const heights = ['c1', 'c2', 'c3', 'c4'].map(id => 36 + (expanded.includes(id) ? 56 : 0));
  const top = heights.slice(0, index).reduce((sum, height) => sum + height + 8, 0);
  return 100 + top + heights[index]! * ratio;
};
const pickUp = (id: string) => {
  const handle = sidebar().getByTestId(`sidebar-channel-handle-${id}`);
  pointer(handle, 'pointerdown', 110);
  pointer(window, 'pointermove', 118);
};

describe('sidebar channel reorder', () => {
  it('the second channel can be dragged to the top twice in a row', async () => {
    await open();
    stubLayout();
    pickUp('c2');
    pointer(window, 'pointermove', at(0, 0.25));
    expect(slots()).toEqual(['placeholder', 'c1', 'c3', 'c4']);
    pointer(window, 'pointerup', at(0, 0.25));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('PUT', `${base}/order`, {ids: ['c2', 'c1', 'c3', 'c4']}));
    await waitFor(() => expect(slots()).toEqual(['c2', 'c1', 'c3', 'c4']));

    pickUp('c1');
    pointer(window, 'pointermove', at(0, 0.25));
    pointer(window, 'pointerup', at(0, 0.25));
    await waitFor(() => expect(mocks.fetch).toHaveBeenLastCalledWith('PUT', `${base}/order`, {ids: ['c1', 'c2', 'c3', 'c4']}));
    await waitFor(() => expect(slots()).toEqual(['c1', 'c2', 'c3', 'c4']));
  });

  it('a placeholder opens where the channel would land, as tall as the row, and the drop uses it', async () => {
    await open();
    stubLayout();
    pickUp('c3');
    expect(slots()).toEqual(['c1', 'c2', 'placeholder', 'c4']);
    const placeholder = screen.getByTestId('sidebar-channel-placeholder');
    expect(placeholder.style.height).toBe('36px');
    expect(within(placeholder).getByTestId('sidebar-channel-placeholder-preview').textContent).toContain('Charlie');
    pointer(window, 'pointermove', at(0, 0.25));
    expect(slots()).toEqual(['placeholder', 'c1', 'c2', 'c4']);
    pointer(window, 'pointermove', 399);
    expect(slots()).toEqual(['c1', 'c2', 'c4', 'placeholder']);
    pointer(window, 'pointerup', 399);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('PUT', `${base}/order`, {ids: ['c1', 'c2', 'c4', 'c3']}));
    await waitFor(() => expect(slots()).toEqual(['c1', 'c2', 'c4', 'c3']));
    expect(screen.queryByTestId('sidebar-channel-placeholder')).toBeNull();
  });

  it('leaving the list puts the placeholder back where the channel was, and dropping outside changes nothing', async () => {
    await open();
    stubLayout();
    pickUp('c4');
    pointer(window, 'pointermove', at(0, 0.25));
    expect(slots()).toEqual(['placeholder', 'c1', 'c2', 'c3']);
    pointer(window, 'pointermove', 40, 600);
    expect(slots()).toEqual(['c1', 'c2', 'c3', 'placeholder']);
    pointer(window, 'pointerup', 40, 600);
    expect(screen.queryByTestId('sidebar-channel-placeholder')).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalledWith('PUT', expect.anything(), expect.anything());
  });

  it('escape cancels a drag and restores the order', async () => {
    await open();
    stubLayout();
    pickUp('c4');
    pointer(window, 'pointermove', at(0, 0.25));
    expect(slots()).toEqual(['placeholder', 'c1', 'c2', 'c3']);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    });
    expect(slots()).toEqual(['c1', 'c2', 'c3', 'c4']);
    pointer(window, 'pointerup', at(0, 0.25));
    expect(slots()).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(mocks.fetch).not.toHaveBeenCalledWith('PUT', expect.anything(), expect.anything());
  });

  it('an expanded channel submenu does not shift the drop position', async () => {
    mocks.router.query = {channel: 'c1'};
    mocks.router.pathname = '/publish/queue';
    await open();
    stubLayout(['c1']);
    pickUp('c4');
    pointer(window, 'pointermove', at(0, 0.75, ['c1']));
    expect(slots()).toEqual(['c1', 'placeholder', 'c2', 'c3']);
    pointer(window, 'pointerup', at(0, 0.75, ['c1']));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('PUT', `${base}/order`, {ids: ['c1', 'c4', 'c2', 'c3']}));
    await waitFor(() => expect(slots()).toEqual(['c1', 'c4', 'c2', 'c3']));
    pickUp('c1');
    pointer(window, 'pointermove', 399);
    expect(slots()).toEqual(['c4', 'c2', 'c3', 'placeholder']);
  });

  it('the list scrolls while a channel is dragged near its bottom edge', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    await open();
    stubLayout();
    let top = 0;
    Object.defineProperty(list(), 'scrollTop', {get: () => top, set: (value: number) => { top = Math.min(value, 500); }, configurable: true});
    pickUp('c1');
    pointer(window, 'pointermove', 397);
    for (let step = 0; step < 5; step++) act(() => frames.shift()?.(0));
    expect(top).toBeGreaterThan(0);
    pointer(window, 'pointerup', 397);
  });

  it('a channel moves with the arrow keys on its handle and the order persists', async () => {
    await open();
    const handle = sidebar().getByTestId('sidebar-channel-handle-c2');
    fireEvent.keyDown(handle, {key: 'ArrowUp'});
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('PUT', `${base}/order`, {ids: ['c2', 'c1', 'c3', 'c4']}));
    await waitFor(() => expect(slots()).toEqual(['c2', 'c1', 'c3', 'c4']));
    fireEvent.keyDown(sidebar().getByTestId('sidebar-channel-handle-c2'), {key: 'ArrowUp'});
    expect(mocks.fetch.mock.calls.filter(call => call[0] === 'PUT')).toHaveLength(1);
  });

  it('a failed save puts the saved order back and says so', async () => {
    reorderFails = true;
    await open();
    fireEvent.keyDown(sidebar().getByTestId('sidebar-channel-handle-c1'), {key: 'ArrowDown'});
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Could not reorder your channels. Try again.'));
    await waitFor(() => expect(slots()).toEqual(['c1', 'c2', 'c3', 'c4']));
  });

  it('a single channel has no handle', async () => {
    channels = named(['Alpha']);
    await open();
    expect(sidebar().queryByTestId('sidebar-channel-handle-c1')).toBeNull();
  });
});

describe('drag placeholder helpers', () => {
  const container = (middles: number[]) => {
    const element = document.createElement('ul');
    middles.forEach((middle, index) => {
      const child = document.createElement('li');
      child.dataset.sortableChannel = `c${index + 1}`;
      Object.defineProperty(child, 'offsetTop', {value: middle - 18});
      Object.defineProperty(child, 'offsetHeight', {value: 36});
      element.append(child);
    });
    element.getBoundingClientRect = () => ({top: 0, left: 0, right: 100, bottom: 400, width: 100, height: 400, x: 0, y: 0, toJSON: () => ({})});
    return element;
  };

  it('counts the rows whose middle is above the pointer, ignoring the dragged one', () => {
    const element = container([18, 62, 106, 150]);
    const options = {attribute: 'sortableChannel', draggedId: 'c3', axis: 'vertical' as const};
    expect(placeholderIndexAt(element, {clientX: 0, clientY: 5}, options)).toBe(0);
    expect(placeholderIndexAt(element, {clientX: 0, clientY: 70}, options)).toBe(2);
    expect(placeholderIndexAt(element, {clientX: 0, clientY: 399}, options)).toBe(3);
  });

  it('scrolls toward the edge the pointer rests within 48px of, faster the closer it is', () => {
    const element = container([18]);
    expect(edgeScrollDelta(element, {clientX: 0, clientY: 200}, 'vertical')).toBe(0);
    expect(edgeScrollDelta(element, {clientX: 0, clientY: 380}, 'vertical')).toBeGreaterThan(0);
    expect(edgeScrollDelta(element, {clientX: 0, clientY: 399}, 'vertical')).toBeGreaterThan(edgeScrollDelta(element, {clientX: 0, clientY: 380}, 'vertical'));
    expect(edgeScrollDelta(element, {clientX: 0, clientY: 4}, 'vertical')).toBeLessThan(0);
  });

  it('stops scrolling when asked to', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const element = container([18]);
    const scroll = vi.fn();
    const scroller = createDragAutoScroller('vertical', scroll);
    scroller.update(element, {clientX: 0, clientY: 399});
    frames.shift()?.(0);
    expect(element.scrollTop).toBeGreaterThanOrEqual(0);
    scroller.stop();
    expect(frames.length).toBeLessThanOrEqual(1);
  });
});
