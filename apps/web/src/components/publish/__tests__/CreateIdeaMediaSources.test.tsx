import {act, cleanup, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {resetUploadSlots} from '../../../lib/media/uploadClient';
import {IdeasPage} from '../../create/ideas/IdeasPage';
import {idea, ideasServer, renderWithSwr, routerState, stage} from './ideasHarness';
import {installDomShims} from './libraryFixtures';
import {broadcast, done, installBroadcastChannel, installIntersectionObserver, SOURCES, stored, stubPopup} from './mediaSourcesHarness';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(), toastError: vi.fn(), sources: [] as unknown[]}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../lib/mediaSources/useMediaSources', () => ({useMediaSources: () => mocks.sources}));
vi.mock('sonner', () => ({toast: {error: mocks.toastError, success: vi.fn()}}));
vi.mock('next/router', async () => {
  const {routerState: state} = await import('./ideasHarness');
  return {useRouter: () => state.use()};
});

const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const S1 = uid(1);
let server: ReturnType<typeof ideasServer>;

function seed(init: Parameters<typeof ideasServer>[0] = {}) {
  server = ideasServer({stages: [stage(S1, 'To Do')], ...init});
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path, body) => {
    if (method === 'GET' && path === '/workspaces/studio/media/giphy/trending?page=1') {
      return {success: true, data: {results: [{id: 'g1', title: 'Gif', url_preview: 'https://g.test/g1.gif', url: 'https://media1.giphy.test/g1.gif', width: 2, height: 1, giphy_url: null}], has_more: false}};
    }
    if (method === 'POST' && path === '/workspaces/studio/media/imports') return {success: true, data: {import_id: 'imp1', import_ids: ['imp1']}};
    if (method === 'GET' && path === '/workspaces/studio/media/imports/imp1') return done(stored(uid(500), {originalFilename: 'giphy-g1.gif', mimeType: 'image/gif'}));
    if (method === 'GET' && path === '/workspaces/studio/media/imports/imp2') return done(stored(uid(502), {originalFilename: 'canva-D1-v2.png', meta: {source: 'canva', source_meta: {design_id: 'D1'}}}), uid(501));
    return server.handler(method, path, body);
  });
}
const mount = () => renderWithSwr(<IdeasPage workspaceId="studio" aiEnabled={false} />, path => mocks.fetch('GET', path));
const writes = () => server.state.requests.filter(request => request.method !== 'GET' && !request.path.endsWith('/labels'));
const tiles = () => screen.queryAllByTestId(/^idea-editor-media-item-\d+$/).map(node => node.querySelector('[data-testid$="-media-item-tile"] > button')?.getAttribute('aria-label'));

beforeEach(() => {
  installDomShims();
  installIntersectionObserver();
  installBroadcastChannel();
  resetUploadSlots();
  mocks.sources = [SOURCES.giphy!, SOURCES.canva!];
  mocks.toastError.mockClear();
  routerState.set({idea: 'new'});
  seed();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Ported from TryPost: tests/Browser/ComposerMediaSourcesTest.php (idea editor) and ComposerEditInCanvaTest.php (idea editor).
describe('media sources in the idea editor', () => {
  it('a gif picked in the idea editor joins the idea', async () => {
    const user = userEvent.setup();
    mount();
    await user.type(await screen.findByTestId('idea-editor-title'), 'With a gif');
    await user.click(screen.getByTestId('idea-editor-media-source-menu'));
    await user.click(await screen.findByTestId('media-source-giphy'));
    await user.click(await screen.findByTestId('giphy-gif-g1'));
    await waitFor(() => expect(tiles()).toEqual(['giphy-g1.gif']));
    await user.click(screen.getByTestId('idea-editor-save'));
    await waitFor(() => expect(writes()[0]!.body).toMatchObject({title: 'With a gif', media_ids: [uid(500)]}));
  });

  it('the idea editor replaces a Canva tile in place and the save releases the replaced row', async () => {
    const user = userEvent.setup();
    const popup = stubPopup();
    const canva = {id: uid(501), url: 'https://m.test/c1.png', path: 'plunk/studio/c1.png', type: 'image', mime_type: 'image/png', original_filename: 'canva-D1.png', size: 1, upload_token: null, created_at: '2030-01-01T00:00:00.000Z', meta: {source: 'canva', source_meta: {design_id: 'D1'}}};
    const plain = {...canva, id: uid(503), original_filename: 'plain.png', meta: {}};
    seed({ideas: [idea('a', {title: 'Has canva', body: 'x', ideaStageId: S1, media: [plain, canva] as never})]});
    routerState.set({idea: 'a'});
    mount();
    await screen.findByDisplayValue('Has canva');
    await waitFor(() => expect(tiles()).toEqual(['plain.png', 'canva-D1.png']));
    expect(screen.queryByTestId('idea-editor-canva-0')).toBeNull();
    await user.click(screen.getByTestId('idea-editor-canva-1'));
    expect(popup.url().searchParams.get('media')).toBe(uid(501));
    act(() => broadcast({source: 'canva', nonce: popup.nonce(), success: true, import_id: 'imp2', replaces: uid(501)}));
    await waitFor(() => expect(tiles()).toEqual(['plain.png', 'canva-D1-v2.png']));
    await user.click(screen.getByTestId('idea-editor-save'));
    // The replaced row is not in the saved list: the server releases it with the idea's other changes.
    await waitFor(() => expect(writes()[0]!.body).toMatchObject({media_ids: [uid(503), uid(502)]}));
  });
});
