import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {render} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {MediaSourcePopup} from '../../integrations/MediaSourcePopup';
import {resetUploadSlots} from '../../../lib/media/uploadClient';
import {composerSlots} from '../composer/composerSlots';
import {ig1, renderComposer, setupDom} from './composerFixtures';
import {broadcast, done, installBroadcastChannel, SOURCES, stored, stubPopup} from './mediaSourcesHarness';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(), sources: [] as unknown[], toastError: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../lib/mediaSources/useMediaSources', () => ({useMediaSources: () => mocks.sources}));
vi.mock('sonner', () => ({toast: {error: mocks.toastError, success: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const slots = composerSlots();
let handlers: Array<(method: string, path: string, body?: unknown) => unknown> = [];

beforeEach(() => {
  resetUploadSlots();
  installBroadcastChannel();
  mocks.sources = [SOURCES.canva!];
  mocks.toastError.mockReset();
  handlers = [];
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path, body) => {
    for (const handler of handlers) {
      const answer = handler(method, path, body);
      if (answer !== undefined) return answer;
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
});
afterEach(() => vi.useRealTimers());

const setup = async () => {
  const view = renderComposer({slots, socialAccounts: [ig1]});
  await view.user.click(screen.getByTestId('composer-add-account'));
  await view.user.click(screen.getByTestId('composer-account-option-ig1'));
  await view.user.keyboard('{Escape}');
  return view;
};
const openCanvaMenu = async (user: Awaited<ReturnType<typeof setup>>['user']) => {
  await user.click(screen.getByTestId('composer-ig1-media-source-menu'));
  const trigger = await screen.findByTestId('media-source-canva');
  await user.click(trigger);
  return trigger;
};
const choosePreset = async (preset: string) => fireEvent.click(await screen.findByTestId(`canva-preset-${preset}`));
const tileNames = () => screen.queryAllByTestId(/^composer-ig1-media-item-\d+$/).map(node => node.querySelector('[data-testid$="-media-item-tile"] > button')?.getAttribute('aria-label'));
const importRoutes = (media = stored('c1', {originalFilename: 'canva-D1.png', meta: {source: 'canva', source_meta: {design_id: 'D1'}}})) => {
  handlers.push((method, path) => (method === 'GET' && path === '/workspaces/studio/media/imports/imp9' ? done(media) : undefined));
};

// Ported from TryPost: tests/Browser/ComposerCanvaMenuTest.php.
describe('the Canva menu', () => {
  it('the Canva submenu lists the five presets with their sizes, Square first and default', async () => {
    const {user} = await setup();
    await openCanvaMenu(user);
    const items = await screen.findAllByTestId(/^canva-preset-[a-z_0-9]+$/);
    expect(items.map(item => item.textContent)).toEqual(['Square 1:1(1200×1200) · Default', 'Portrait 4:5(1080×1350)', 'Portrait 3:4(1080×1440)', 'Landscape 1.91:1(1200×627)', 'Story 9:16(1080×1920)']);
    expect(screen.getByTestId('canva-preset-square-default').textContent).toBe('Default');
    expect(screen.queryByTestId('canva-preset-story-default')).toBeNull();
  });

  it('the Canva entry shows the canva mark', async () => {
    const {user} = await setup();
    await user.click(screen.getByTestId('composer-ig1-media-source-menu'));
    const entry = await screen.findByTestId('media-source-canva');
    expect(within(entry).getByTestId('media-source-canva-logo')).toBeTruthy();
    expect(entry.textContent).toBe('Canva');
  });

  it('a preset opens the Canva popup and a message carrying its nonce becomes a tile', async () => {
    const popup = stubPopup();
    importRoutes();
    const {user} = await setup();
    await openCanvaMenu(user);
    await choosePreset('story');
    const url = popup.url();
    expect(url.pathname).toBe('/workspaces/studio/media/canva/designs/create');
    expect(url.searchParams.get('preset')).toBe('story');
    // A message for another nonce is not ours.
    act(() => window.dispatchEvent(new MessageEvent('message', {origin: window.location.origin, data: {type: 'media-source-popup', source: 'canva', nonce: 'other-nonce-1234567890', success: true, import_id: 'imp-x'}})));
    expect(screen.queryByTestId('composer-ig1-import-item')).toBeNull();
    act(() => window.dispatchEvent(new MessageEvent('message', {origin: window.location.origin, data: {type: 'media-source-popup', source: 'canva', nonce: popup.nonce(), success: true, import_id: 'imp9', replaces: null}})));
    await waitFor(() => expect(tileNames()).toEqual(['canva-D1.png']));
  });

  it('with the opener severed, the real return page reaches the composer through the broadcast', async () => {
    const popup = stubPopup();
    importRoutes();
    const {user} = await setup();
    await openCanvaMenu(user);
    await choosePreset('square');
    // The page the API redirects the popup to, with `window.opener` gone: it reports on the channel.
    Object.defineProperty(window, 'opener', {value: null, configurable: true});
    vi.spyOn(window, 'close').mockImplementation(() => undefined);
    act(() => {
      render(<MediaSourcePopup source="canva" nonce={popup.nonce()} success importId="imp9" replaces={null} message={null} pickerUri={null} />);
    });
    await waitFor(() => expect(tileNames()).toEqual(['canva-D1.png']));
    expect(screen.getByTestId('media-source-popup').getAttribute('data-success')).toBe('true');
  });

  it('with every transport lost, the composer finds the return on the server', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const popup = stubPopup();
    importRoutes();
    handlers.push((method, path) => (method === 'GET' && path === `/workspaces/studio/media/canva/returns/${popup.nonce()}` ? {success: true, data: {import_id: 'imp9', replaces: null}} : undefined));
    const {user} = await setup();
    await openCanvaMenu(user);
    await choosePreset('square');
    // Nothing arrives and the popup looks closed: the composer asks the server for the return on its own.
    popup.popup.closed = true;
    await act(async () => void (await vi.advanceTimersByTimeAsync(5100)));
    await waitFor(() => expect(tileNames()).toEqual(['canva-D1.png']));
  });

  it('a failed canva sign-in shows the popup message and adds nothing', async () => {
    const popup = stubPopup();
    const {user} = await setup();
    await openCanvaMenu(user);
    await choosePreset('square');
    act(() => broadcast({source: 'canva', nonce: popup.nonce(), success: false, message: 'canva_connect_failed'}));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Could not connect to Canva. Please try again.'));
    expect(tileNames()).toEqual([]);
  });
});
