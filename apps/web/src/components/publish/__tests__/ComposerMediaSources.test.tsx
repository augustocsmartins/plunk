import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {isGooglePickerOpen, resetGoogleDriveSdk, shieldPickerFocus} from '../../../lib/mediaSources/googleDrive';
import {resetLoadedScripts} from '../../../lib/mediaSources/loadScript';
import {resetUploadSlots} from '../../../lib/media/uploadClient';
import {composerSlots} from '../composer/composerSlots';
import {image, ig1, renderComposer, setupDom} from './composerFixtures';
import {
  ALL_SOURCES,
  broadcast,
  done,
  failed,
  installBroadcastChannel,
  installGooglePicker,
  installIntersectionObserver,
  pending,
  removeGooglePicker,
  SOURCES,
  stored,
  stubPopup,
} from './mediaSourcesHarness';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(), sources: [] as unknown[], toastError: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../lib/mediaSources/useMediaSources', () => ({useMediaSources: () => mocks.sources}));
vi.mock('sonner', () => ({toast: {error: mocks.toastError, success: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const slots = composerSlots();
type Handler = (method: string, path: string, body?: unknown) => unknown;
let handlers: Handler[] = [];
const requests = () => mocks.fetch.mock.calls.map(([method, path, body]) => ({method, path, body}));
const imports = () => requests().filter(request => request.method === 'POST' && request.path === '/workspaces/studio/media/imports');

beforeEach(() => {
  resetUploadSlots();
  resetLoadedScripts();
  resetGoogleDriveSdk();
  removeGooglePicker();
  installBroadcastChannel();
  mocks.sources = ALL_SOURCES;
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
afterEach(() => {
  document.head.querySelectorAll('script').forEach(script => script.remove());
});

const setup = async () => {
  const view = renderComposer({slots, socialAccounts: [ig1]});
  await view.user.click(screen.getByTestId('composer-add-account'));
  await view.user.click(screen.getByTestId('composer-account-option-ig1'));
  await view.user.keyboard('{Escape}');
  return view;
};
const openMenu = async (user: Awaited<ReturnType<typeof setup>>['user']) => user.click(screen.getByTestId('composer-ig1-media-source-menu'));
const tileNames = () => screen.queryAllByTestId(/^composer-ig1-media-item-\d+$/).map(node => node.querySelector('[data-testid$="-media-item-tile"] > button')?.getAttribute('aria-label'));
const gifPage = (ids: string[], hasMore = false) => ({success: true, data: {results: ids.map(id => ({id, title: `Gif ${id}`, url_preview: `https://g.test/${id}.gif`, url: `https://media1.giphy.test/${id}.gif`, width: 200, height: 100, giphy_url: `https://giphy.test/gifs/${id}`})), has_more: hasMore}});
const photo = (id: string) => ({id, url_small: `https://u.test/${id}-s.jpg`, url_regular: `https://u.test/${id}.jpg`, download_location: `https://api.unsplash.test/photos/${id}/download`, description: `Photo ${id}`, width: 400, height: 300, author: {name: 'Ada Lens', url: 'https://unsplash.test/@ada?utm_source=plunk'}, unsplash_url: 'https://unsplash.test/?utm_source=plunk'});
const photoPage = (ids: string[]) => ({success: true, data: {results: ids.map(photo), total_pages: 5}});
const startsImport = (ids: string[]): Handler => (method, path) => (method === 'POST' && path === '/workspaces/studio/media/imports' ? {success: true, data: {import_id: ids[0], import_ids: ids}} : undefined);
const importStatus = (id: string, ...answers: unknown[]): Handler => {
  let reads = 0;
  return (method, path) => (method === 'GET' && path === `/workspaces/studio/media/imports/${id}` ? (answers[Math.min(reads++, answers.length - 1)] as object) : undefined);
};

// Ported from TryPost: tests/Browser/ComposerMediaSourcesTest.php.
describe('the media sources menu', () => {
  it('the toolbar has one media button whose menu lists the upload first, then the sources', async () => {
    const {user} = await setup();
    expect(screen.getAllByTestId('composer-ig1-media-source-menu')).toHaveLength(1);
    await openMenu(user);
    const list = await screen.findByTestId('composer-ig1-media-source-list');
    const entries = within(list).getAllByRole('menuitem').map(item => item.textContent);
    expect(entries).toEqual(['Upload from computer', 'Canva', 'GIPHY', 'Google Drive', 'Google Photos', 'Unsplash']);
  });

  it('shows only the sources the server offers', async () => {
    mocks.sources = [SOURCES.giphy!];
    const {user} = await setup();
    await openMenu(user);
    const list = await screen.findByTestId('composer-ig1-media-source-list');
    expect(within(list).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Upload from computer', 'GIPHY']);
  });

  it('upload from computer in the media menu opens the file picker', async () => {
    const {user} = await setup();
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
    await openMenu(user);
    await user.click(await screen.findByTestId('media-source-upload'));
    expect(click).toHaveBeenCalledTimes(1);
    expect(click.mock.instances[0]).toBe(screen.getByTestId('composer-ig1-file-input'));
  });

  it('opening the media sources menu preloads the picker sdk only', async () => {
    const popup = stubPopup();
    const {user} = await setup();
    await openMenu(user);
    await screen.findByTestId('composer-ig1-media-source-list');
    const scripts = [...document.head.querySelectorAll('script')].map(script => script.src);
    expect(scripts).toEqual(['https://apis.google.test/api.js']);
    expect(popup.open).not.toHaveBeenCalled();
    expect(imports()).toHaveLength(0);
    expect(requests().filter(request => request.method === 'GET')).toHaveLength(0);
  });
});

describe('the Unsplash picker', () => {
  const openUnsplash = async (user: Awaited<ReturnType<typeof setup>>['user']) => {
    await openMenu(user);
    await user.click(await screen.findByTestId('media-source-unsplash'));
    return screen.findByTestId('unsplash-dialog');
  };

  it('picking an unsplash photo from the menu adds a tile and credits the photographer', async () => {
    handlers.push((method, path) => (method === 'GET' && path === '/workspaces/studio/media/unsplash/trending?page=1' ? photoPage(['p1', 'p2']) : undefined), startsImport(['imp1']), importStatus('imp1', done(stored('p1', {originalFilename: 'unsplash-p1.jpg', meta: {width: 400, height: 300, source: 'unsplash', source_meta: {photo_id: 'p1'}}}))));
    const {user} = await setup();
    const dialog = await openUnsplash(user);
    const credit = await within(dialog).findByTestId('unsplash-credit-p1');
    expect(credit.textContent).toBe('Photo by Ada Lens on Unsplash');
    expect(within(credit).getByText('Ada Lens').getAttribute('href')).toBe('https://unsplash.test/@ada?utm_source=plunk');
    expect(within(credit).getByText('Unsplash').getAttribute('href')).toBe('https://unsplash.test/?utm_source=plunk');
    await user.click(within(dialog).getByTestId('unsplash-photo-p1'));
    expect(imports()[0]!.body).toEqual({source: 'unsplash', url: 'https://u.test/p1.jpg', filename: 'unsplash-p1.jpg', download_location: 'https://api.unsplash.test/photos/p1/download', photo_id: 'p1', author_name: 'Ada Lens', author_url: 'https://unsplash.test/@ada?utm_source=plunk'});
    await waitFor(() => expect(screen.queryByTestId('unsplash-dialog')).toBeNull());
    await waitFor(() => expect(tileNames()).toEqual(['unsplash-p1.jpg']));
  });

  it('the unsplash dialog keeps loading pages as the grid scrolls and has no footer', async () => {
    const observer = installIntersectionObserver();
    handlers.push((method, path) => {
      if (method !== 'GET') return undefined;
      if (path.endsWith('/unsplash/trending?page=1')) return photoPage(['a', 'b']);
      if (path.endsWith('/unsplash/trending?page=2')) return photoPage(['b', 'c']);
      return undefined;
    });
    const {user} = await setup();
    const dialog = await openUnsplash(user);
    await within(dialog).findByTestId('unsplash-photo-a');
    await act(async () => observer.reachEnd());
    await within(dialog).findByTestId('unsplash-photo-c');
    // A photo the provider repeats is shown once.
    expect(within(dialog).getAllByTestId(/^unsplash-photo-/)).toHaveLength(3);
    expect(within(dialog).queryByText(/load more/i)).toBeNull();
    expect(within(dialog).queryByTestId('unsplash-footer')).toBeNull();
  });

  it('an unsplash outage shows an error instead of an empty result', async () => {
    handlers.push((method, path) => {
      if (method === 'GET' && path.includes('/unsplash/')) throw Object.assign(new Error('down'), {status: 503});
      return undefined;
    });
    const {user} = await setup();
    const dialog = await openUnsplash(user);
    expect((await within(dialog).findByTestId('unsplash-error')).textContent).toMatch(/Unsplash isn't available/);
    expect(within(dialog).queryByTestId('unsplash-empty')).toBeNull();
  });
});

describe('the GIPHY picker', () => {
  const openGiphy = async (user: Awaited<ReturnType<typeof setup>>['user']) => {
    await openMenu(user);
    await user.click(await screen.findByTestId('media-source-giphy'));
    return screen.findByTestId('giphy-dialog');
  };
  const trending = (pages: Record<number, unknown>): Handler => (method, path) => {
    const match = method === 'GET' ? /\/giphy\/trending\?page=(\d+)$/.exec(path) : null;
    return match ? pages[Number(match[1])] : undefined;
  };

  it('picking a gif from giphy adds a tile and keeps where it came from', async () => {
    const media = stored('g1', {originalFilename: 'giphy-g1.gif', mimeType: 'image/gif', meta: {source: 'giphy', source_meta: {gif_id: 'g1', giphy_url: 'https://giphy.test/gifs/g1'}}});
    handlers.push(trending({1: gifPage(['g1'])}), startsImport(['imp1']), importStatus('imp1', done(media)));
    const {user} = await setup();
    const dialog = await openGiphy(user);
    await user.click(await within(dialog).findByTestId('giphy-gif-g1'));
    expect(imports()[0]!.body).toEqual({source: 'giphy', url: 'https://media1.giphy.test/g1.gif', gif_id: 'g1', giphy_url: 'https://giphy.test/gifs/g1'});
    await waitFor(() => expect(tileNames()).toEqual(['giphy-g1.gif']));
  });

  it('a picked gif loads on the post until the import settles, read again with a growing wait', async () => {
    handlers.push(trending({1: gifPage(['g1'])}), startsImport(['imp1']), importStatus('imp1', pending, done(stored('g1', {originalFilename: 'giphy-g1.gif'}))));
    const {user} = await setup();
    await user.click(await (async () => (await openGiphy(user), await screen.findByTestId('giphy-gif-g1')))());
    await screen.findByTestId('composer-ig1-import-item');
    expect(screen.getByText('Importing…')).toBeTruthy();
    expect(tileNames()).toEqual([]);
    await waitFor(() => expect(tileNames()).toEqual(['giphy-g1.gif']), {timeout: 4000});
    expect(screen.queryByTestId('composer-ig1-import-item')).toBeNull();
    expect(requests().filter(request => request.path.endsWith('/imports/imp1'))).toHaveLength(2);
  });

  it('an import that settled before the tile was first read lands at once', async () => {
    handlers.push(trending({1: gifPage(['g1'])}), startsImport(['imp1']), importStatus('imp1', done(stored('g1', {originalFilename: 'giphy-g1.gif'}))));
    const {user} = await setup();
    const dialog = await openGiphy(user);
    await user.click(await within(dialog).findByTestId('giphy-gif-g1'));
    await waitFor(() => expect(tileNames()).toEqual(['giphy-g1.gif']));
    expect(requests().filter(request => request.path.endsWith('/imports/imp1'))).toHaveLength(1);
  });

  it('a failed import turns its tile into an error and says why', async () => {
    handlers.push(trending({1: gifPage(['g1'])}), startsImport(['imp1']), importStatus('imp1', failed('too_large')));
    const {user} = await setup();
    const dialog = await openGiphy(user);
    await user.click(await within(dialog).findByTestId('giphy-gif-g1'));
    await screen.findByTestId('composer-ig1-import-error');
    expect(mocks.toastError).toHaveBeenCalledWith('This file is too large.');
  });

  it('a gif whose import cannot start says why and keeps the dialog open', async () => {
    handlers.push(trending({1: gifPage(['g1'])}), (method, path) => {
      if (method === 'POST' && path.endsWith('/media/imports')) throw Object.assign(new Error('GIPHY imports are off'), {status: 422});
      return undefined;
    });
    const {user} = await setup();
    const dialog = await openGiphy(user);
    await user.click(await within(dialog).findByTestId('giphy-gif-g1'));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('GIPHY imports are off'));
    expect(screen.getByTestId('giphy-dialog')).toBeTruthy();
    expect(screen.queryByTestId('composer-ig1-import-item')).toBeNull();
  });

  it('the giphy dialog loads the next page and searches as the user types', async () => {
    const observer = installIntersectionObserver();
    handlers.push(
      trending({1: gifPage(['t1'], true), 2: gifPage(['t2'])}),
      (method, path) => (method === 'GET' && path === '/workspaces/studio/media/giphy/search?query=cat&page=1' ? gifPage(['c1']) : undefined),
    );
    const {user} = await setup();
    const dialog = await openGiphy(user);
    await within(dialog).findByTestId('giphy-gif-t1');
    await act(async () => observer.reachEnd());
    await within(dialog).findByTestId('giphy-gif-t2');
    fireEvent.change(within(dialog).getByTestId('giphy-search'), {target: {value: 'cat'}});
    await within(dialog).findByTestId('giphy-gif-c1');
    expect(within(dialog).queryByTestId('giphy-gif-t1')).toBeNull();
    expect(requests().filter(request => request.path.includes('search'))).toHaveLength(1);
  });

  it('a giphy outage shows an error instead of an empty result', async () => {
    handlers.push((method, path) => {
      if (method === 'GET' && path.includes('/giphy/')) throw Object.assign(new Error('down'), {status: 503});
      return undefined;
    });
    const {user} = await setup();
    const dialog = await openGiphy(user);
    expect((await within(dialog).findByTestId('giphy-error')).textContent).toMatch(/GIPHY isn't available/);
    expect(within(dialog).queryByTestId('giphy-empty')).toBeNull();
  });
});

describe('Google Drive in the composer', () => {
  const claimDrive = (): Handler => (method, path) => (method === 'POST' && /\/media\/google\/returns\//.test(path) ? {success: true, data: {source: 'google_drive', access_token: 'ya29.drive-token', expires_in: 3500}} : undefined);
  const pickDrive = async (user: Awaited<ReturnType<typeof setup>>['user']) => {
    await openMenu(user);
    await user.click(await screen.findByTestId('media-source-google_drive'));
  };

  it('picking a google drive file in a single channel adds a tile to that channel tray', async () => {
    const built = installGooglePicker({id: 'file_1', name: 'holiday.png'});
    const popup = stubPopup();
    handlers.push(claimDrive(), startsImport(['imp1']), importStatus('imp1', done(stored('d1', {originalFilename: 'holiday.png', meta: {source: 'google_drive', source_meta: {file_id: 'file_1'}}}))));
    const {user} = await setup();
    await pickDrive(user);
    const url = popup.url();
    expect(url.pathname).toBe('/workspaces/studio/media/google/start');
    expect(url.searchParams.get('source')).toBe('google_drive');
    expect(url.searchParams.get('nonce')).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    // The sign-in popup reports back on the broadcast channel (its opener is severed), and the composer claims the token.
    act(() => broadcast({source: 'google_drive', nonce: popup.nonce(), success: true}));
    await waitFor(() => expect(imports()).toHaveLength(1));
    expect(requests().find(request => request.path.includes('/google/returns/'))!.path).toBe(`/workspaces/studio/media/google/returns/${popup.nonce()}`);
    expect(built[0]).toMatchObject({appId: 'app', key: 'key', token: 'ya29.drive-token'});
    expect(imports()[0]!.body).toEqual({source: 'google_drive', access_token: 'ya29.drive-token', file: {id: 'file_1', name: 'holiday.png'}});
    await waitFor(() => expect(tileNames()).toEqual(['holiday.png']));
  });

  it('the drive picker can be clicked, focused and typed in over the composer dialog', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    const reached: string[] = [];
    const spy = (event: Event) => reached.push((event.target as HTMLElement).id);
    document.addEventListener('focusin', spy);
    const picker = document.createElement('div');
    picker.className = 'picker-dialog';
    picker.innerHTML = '<input id="picker-search" />';
    document.body.append(picker);
    const unshield = shieldPickerFocus();
    expect(isGooglePickerOpen()).toBe(true);
    outside.id = 'outside';
    const focusIn = (node: Element) => node.dispatchEvent(new FocusEvent('focusin', {bubbles: true}));
    focusIn(picker.querySelector('input')!);
    focusIn(outside);
    // The dialog's focus trap listens on the document: it never sees focus move into the Picker, only what happens elsewhere.
    expect(reached).toEqual(['outside']);
    unshield();
    expect(isGooglePickerOpen()).toBe(false);
    document.removeEventListener('focusin', spy);
    picker.remove();
    outside.remove();
  });

  it('a failed google drive sign-in opens no picker and shows the popup message', async () => {
    const built = installGooglePicker({id: 'x', name: 'x'});
    const popup = stubPopup();
    handlers.push(claimDrive());
    const {user} = await setup();
    await pickDrive(user);
    act(() => broadcast({source: 'google_drive', nonce: popup.nonce(), success: false, message: 'scope_not_granted'}));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Plunk needs access to the file you pick. Try again and allow it.'));
    expect(built).toHaveLength(0);
    expect(imports()).toHaveLength(0);
    expect(requests().some(request => request.path.includes('/google/returns/'))).toBe(false);
  });

  it('a result for another nonce or source is ignored', async () => {
    installGooglePicker({id: 'x', name: 'x'});
    const popup = stubPopup();
    handlers.push(claimDrive());
    const {user} = await setup();
    await pickDrive(user);
    act(() => broadcast({source: 'google_drive', nonce: 'someone-elses-nonce-1234', success: false, message: 'google_connect_failed'}));
    act(() => broadcast({source: 'canva', nonce: popup.nonce(), success: false, message: 'canva_connect_failed'}));
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('the picker the user cancels imports nothing', async () => {
    installGooglePicker(null);
    const popup = stubPopup();
    handlers.push(claimDrive());
    const {user} = await setup();
    await pickDrive(user);
    act(() => broadcast({source: 'google_drive', nonce: popup.nonce(), success: true}));
    await waitFor(() => expect(requests().some(request => request.path.includes('/google/returns/'))).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(imports()).toHaveLength(0);
  });

  it('a blocked popup says so and asks the server for nothing', async () => {
    installGooglePicker(null);
    stubPopup({blocked: true});
    const {user} = await setup();
    await pickDrive(user);
    expect(mocks.toastError).toHaveBeenCalledWith('Your browser blocked the window. Allow pop-ups for Plunk and try again.');
    expect(requests()).toHaveLength(0);
  });
});

void image;
