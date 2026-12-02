import {act, screen, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {replacedEdit, replacementFor} from '../../../lib/composer/mediaEdits';
import {resetUploadSlots} from '../../../lib/media/uploadClient';
import {composerSlots} from '../composer/composerSlots';
import {image, renderComposer, ig1, setupDom} from './composerFixtures';
import {broadcast, done, installBroadcastChannel, stored, stubPopup} from './mediaSourcesHarness';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(), toastError: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../lib/mediaSources/useMediaSources', () => ({useMediaSources: () => []}));
vi.mock('sonner', () => ({toast: {error: mocks.toastError, success: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const slots = composerSlots();
const canvaTile = (id: string, extra = {}) => image(id, {meta: {source: 'canva', source_meta: {design_id: 'D1'}} as never, ...extra});

beforeEach(() => {
  resetUploadSlots();
  installBroadcastChannel();
  mocks.toastError.mockReset();
  mocks.fetch.mockReset();
});

const tiles = () => screen.queryAllByTestId(/^composer-ig1-media-item-\d+$/).map(node => node.querySelector('[data-testid$="-media-item-tile"] > button')?.getAttribute('aria-label'));

// Ported from TryPost: tests/Browser/ComposerEditInCanvaTest.php.
describe('Edit in Canva', () => {
  it('the Canva button shows only on Canva-made tiles and replaces the tile in place in the right tray', async () => {
    const popup = stubPopup();
    mocks.fetch.mockImplementation(async (method, path) => {
      if (method === 'GET' && path === '/workspaces/studio/media/imports/imp9') return done(stored('c2', {originalFilename: 'canva-D1-v2.png', meta: {source: 'canva', source_meta: {design_id: 'D1'}}}), 'c1');
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    const {user, onSubmit} = await (async () => {
      const view = renderComposer({slots, socialAccounts: [ig1], postId: 'p1', initialPost: {id: 'p1', content: 'x', media: [image('plain'), canvaTile('c1'), image('last')], scheduled_at: null, status: 'draft', social_account_id: 'ig1', content_type: 'instagram_feed', meta: {}, label_ids: []}});
      return view;
    })();
    expect(screen.queryByTestId('composer-ig1-canva-0')).toBeNull();
    expect(screen.getByTestId('composer-ig1-canva-1')).toBeTruthy();
    expect(screen.queryByTestId('composer-ig1-canva-2')).toBeNull();

    await user.click(screen.getByTestId('composer-ig1-canva-1'));
    const url = popup.url();
    expect(url.pathname).toBe('/workspaces/studio/media/canva/designs/edit');
    expect(url.searchParams.get('media')).toBe('c1');
    act(() => broadcast({source: 'canva', nonce: popup.nonce(), success: true, import_id: 'imp9', replaces: 'c1'}));
    await waitFor(() => expect(tiles()).toEqual(['plain.jpg', 'canva-D1-v2.png', 'last.jpg']));
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]!.media!.map(item => item.id)).toEqual(['plain', 'c2', 'last']);
  });

  it('a Canva edit of an item edited for one network keeps the edit with that network', () => {
    // The edit one network made of a shared item (`original` is the item as it was added) stays that network's edit when Canva's file replaces the item.
    const original = canvaTile('c1', {meta: {source: 'canva', source_meta: {design_id: 'D1'}, alt_text: 'old alt'} as never});
    const edit = image('c1-edit', {original, meta: {alt_text: 'Edited alt', user_tags: [{username: 'ada', x: 0.5, y: 0.5}]}});
    const fromCanva = image('c2', {meta: {source: 'canva', source_meta: {design_id: 'D1'}} as never});
    const replaced = replacedEdit(edit, 'c1', fromCanva);
    expect(replaced.original?.id).toBe('c2');
    expect(replaced.meta?.alt_text).toBe('Edited alt');
    expect(replaced.meta?.user_tags).toEqual([{username: 'ada', x: 0.5, y: 0.5}]);
    // An edit of another item is untouched, and a plain item takes the new file keeping its alt text.
    expect(replacedEdit(edit, 'other', fromCanva)).toBe(edit);
    expect(replacementFor(image('c1', {meta: {alt_text: 'Kept'}}), fromCanva).meta?.alt_text).toBe('Kept');
  });
});
