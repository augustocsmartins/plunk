import {act, screen, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {resetUploadSlots} from '../../../lib/media/uploadClient';
import {composerSlots} from '../composer/composerSlots';
import {ig1, renderComposer, setupDom} from './composerFixtures';
import {broadcast, done, installBroadcastChannel, SOURCES, stored, stubPopup} from './mediaSourcesHarness';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(), toastError: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../lib/mediaSources/useMediaSources', async () => {
  const {SOURCES: sources} = await import('./mediaSourcesHarness');
  return {useMediaSources: () => [sources.google_photos]};
});
vi.mock('sonner', () => ({toast: {error: mocks.toastError, success: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const slots = composerSlots();
const SESSION = '/workspaces/studio/media/google-photos/sessions/sess-1';
let session: {picked: boolean; polling: {interval_ms: number; timeout_ms: number}};
const requests = () => mocks.fetch.mock.calls.map(([method, path, body]) => ({method, path, body}));

beforeEach(() => {
  resetUploadSlots();
  installBroadcastChannel();
  mocks.toastError.mockReset();
  session = {picked: true, polling: {interval_ms: 20, timeout_ms: 5000}};
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path) => {
    if (method === 'POST' && path.includes('/media/google/returns/')) return {success: true, data: {source: 'google_photos', session_id: 'sess-1', polling: session.polling}};
    if (method === 'GET' && path === SESSION) return {success: true, data: {session_id: 'sess-1', media_items_set: session.picked, polling: session.polling}};
    if (method === 'DELETE' && path === SESSION) return undefined;
    if (method === 'POST' && path === '/workspaces/studio/media/imports') return {success: true, data: {import_id: 'i1', import_ids: ['i1', 'i2', 'i3']}};
    const match = /\/media\/imports\/(i\d)$/.exec(path);
    if (method === 'GET' && match) return done(stored(`photo-${match[1]}`, {originalFilename: `${match[1]}.jpg`}));
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
});

const setup = async () => {
  const view = renderComposer({slots, socialAccounts: [ig1]});
  await view.user.click(screen.getByTestId('composer-add-account'));
  await view.user.click(screen.getByTestId('composer-account-option-ig1'));
  await view.user.keyboard('{Escape}');
  return view;
};
const start = async (user: Awaited<ReturnType<typeof setup>>['user']) => {
  await user.click(screen.getByTestId('composer-ig1-media-source-menu'));
  await user.click(await screen.findByTestId('media-source-google_photos'));
};
const tileNames = () => screen.queryAllByTestId(/^composer-ig1-media-item-\d+$/).map(node => node.querySelector('[data-testid$="-media-item-tile"] > button')?.getAttribute('aria-label'));
const signedIn = (popup: ReturnType<typeof stubPopup>) => act(() => broadcast({source: 'google_photos', nonce: popup.nonce(), success: true}));

// Ported from TryPost: tests/Browser/ComposerGooglePhotosTest.php.
describe('Google Photos in the composer', () => {
  it('the real sign-in popup opens the picker and every picked photo becomes its own tile, in order', async () => {
    const popup = stubPopup();
    const {user} = await setup();
    await start(user);
    expect(popup.url().pathname).toBe('/workspaces/studio/media/google/start');
    expect(popup.url().searchParams.get('source')).toBe('google_photos');
    signedIn(popup);
    await waitFor(() => expect(tileNames()).toEqual(['i1.jpg', 'i2.jpg', 'i3.jpg']));
    expect(requests().find(request => request.path === '/workspaces/studio/media/imports')!.body).toEqual({source: 'google_photos', session_id: 'sess-1'});
    expect(popup.popup.close).toHaveBeenCalled();
    expect(requests().some(request => request.method === 'DELETE')).toBe(false);
  });

  it('the picker window reading closed once it reaches google keeps the session until the user picks', async () => {
    session.picked = false;
    const popup = stubPopup();
    const {user} = await setup();
    await start(user);
    signedIn(popup);
    await waitFor(() => expect(requests().filter(request => request.method === 'GET' && request.path === SESSION).length).toBeGreaterThanOrEqual(1));
    // Google's picker severs the window, so it reads closed while the user is still picking: nothing is deleted.
    popup.popup.closed = true;
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(requests().some(request => request.method === 'DELETE')).toBe(false);
    session.picked = true;
    await waitFor(() => expect(tileNames()).toEqual(['i1.jpg', 'i2.jpg', 'i3.jpg']));
  });

  it('a google photos session nobody picks in time adds nothing and is discarded', async () => {
    session = {picked: false, polling: {interval_ms: 20, timeout_ms: 80}};
    const popup = stubPopup();
    const {user} = await setup();
    await start(user);
    signedIn(popup);
    await waitFor(() => expect(requests().some(request => request.method === 'DELETE' && request.path === SESSION)).toBe(true));
    expect(requests().some(request => request.path === '/workspaces/studio/media/imports')).toBe(false);
    expect(tileNames()).toEqual([]);
    expect(popup.popup.close).toHaveBeenCalled();
  });

  it('a refused google photos sign-in opens no picker and says why', async () => {
    const popup = stubPopup();
    const {user} = await setup();
    await start(user);
    act(() => broadcast({source: 'google_photos', nonce: popup.nonce(), success: false, message: 'scope_not_granted'}));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Plunk needs access to the file you pick. Try again and allow it.'));
    expect(requests().filter(request => request.path === SESSION)).toHaveLength(0);
    expect(requests().some(request => request.path.includes('/google/returns/'))).toBe(false);
    expect(tileNames()).toEqual([]);
  });

  it('a blocked google photos popup says so and asks the server for nothing', async () => {
    stubPopup({blocked: true});
    const {user} = await setup();
    await start(user);
    expect(mocks.toastError).toHaveBeenCalledWith('Your browser blocked the window. Allow pop-ups for Plunk and try again.');
    expect(requests()).toHaveLength(0);
  });
});

void SOURCES;
