import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {LabelsPage} from '../LabelsPage';
import {PublishPage} from '../PublishPage';
import {installDomShims, label, libraryServer, swrWrapper} from './libraryFixtures';

const mocks = vi.hoisted(() => ({
  router: {isReady: true, query: {} as Record<string, string>, pathname: '/publish/queue', asPath: '/publish/queue', push: vi.fn(), replace: vi.fn()},
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
}));

vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: 'studio', name: 'Studio'}})}));

let server: ReturnType<typeof libraryServer>;
const wrapper = () => swrWrapper(path => mocks.fetch('GET', path));
const rowOf = (id: string) => screen.getByTestId(`label-row-${id}`);

function seed(rows = [label('l1', 'Campaign')]) {
  server = libraryServer('labels', rows);
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(server.handler);
}

beforeEach(() => {
  installDomShims();
  mocks.router.query = {};
  seed();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Ported from TryPost: tests/Browser/LabelRowMenuTest.php. jsdom has no layout, so "centered", "never cut off" and "scrolls" are checked
// through the structure that produces them (a flex-1 centered block with min height, no centered wrapper on a list); the pixel checks stay manual.
describe('labels page', () => {
  it('label row menu opens posts filtered by the label in a new tab', async () => {
    const user = userEvent.setup();
    render(<LabelsPage workspaceId="studio" />, {wrapper: wrapper()});
    await user.click(await screen.findByTestId('label-menu-l1'));
    const link = (await screen.findByTestId('label-view-posts-l1')) as HTMLAnchorElement;
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noopener');
    expect(decodeURIComponent(link.getAttribute('href')!)).toBe('/publish/queue?labels[]=l1');
  });

  it('the filtered posts page lands with the label selected', async () => {
    const user = userEvent.setup();
    mocks.router.query = {'labels[]': 'l1'};
    mocks.fetch.mockImplementation(async (_method, path) => {
      expect(decodeURIComponent(path)).toContain('/workspaces/studio/publish/list?labels[]=l1');
      return {success: true, data: {scope: 'all', tab: 'queue', labels: [{id: 'l1', name: 'Campaign', color: '#112233'}], filters: {labels: ['l1'], untagged: false, channels: []}, counts: {queue: 0, drafts: 0, sent: 0}}};
    });
    render(<PublishPage kind="queue" />, {wrapper: wrapper()});
    await user.click(await screen.findByTestId('posts-label-filter'));
    const checkbox = await screen.findByTestId('posts-label-checkbox-l1');
    expect(checkbox.getAttribute('data-state')).toBe('checked');
    expect(screen.getByTestId('posts-label-count').textContent).toBe('1');
  });

  it('the labels page without labels shows a centered illustration and a create button that is never cut off', async () => {
    const user = userEvent.setup();
    seed([]);
    render(<LabelsPage workspaceId="studio" />, {wrapper: wrapper()});
    const empty = await screen.findByTestId('labels-empty');
    expect(screen.getByTestId('labels-empty-illustration')).toBeTruthy();
    expect(screen.queryByTestId('header-title')).toBeNull();
    expect(screen.queryByTestId('create-label-button')).toBeNull();
    expect(screen.queryByTestId('header-search-input')).toBeNull();
    expect(empty.textContent).toContain('No labels yet');
    expect(empty.className).toMatch(/justify-center/);
    expect(empty.className).toMatch(/min-h-\[24rem\]/);
    expect(within(empty).getByTestId('labels-empty-create')).toBeTruthy();
    await user.click(screen.getByTestId('labels-empty-create'));
    expect(await screen.findByTestId('create-label-sheet')).toBeTruthy();
  });

  it('a search without results keeps the header and search, and clearing it never flashes the no labels state', async () => {
    const user = userEvent.setup();
    render(<LabelsPage workspaceId="studio" />, {wrapper: wrapper()});
    await screen.findByTestId('label-row-l1');
    await user.type(screen.getByTestId('header-search-input'), 'nothing-matches');
    const emptyState = await screen.findByTestId('empty-state');
    expect(emptyState.textContent).toContain('No labels match your search');
    expect(screen.getByTestId('header-title')).toBeTruthy();
    expect(screen.getByTestId('create-label-button')).toBeTruthy();
    expect(screen.getByTestId('header-search-input')).toBeTruthy();
    expect(screen.queryByTestId('labels-empty')).toBeNull();
    expect(screen.queryByTestId('settings-centered')).toBeNull();
    expect(screen.getByTestId('labels-empty-illustration')).toBeTruthy();

    let flashed = false;
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-testid="labels-empty"]')) flashed = true;
    });
    observer.observe(document.body, {childList: true, subtree: true});
    fireEvent.change(screen.getByTestId('header-search-input'), {target: {value: ''}});
    await screen.findByTestId('label-row-l1');
    observer.disconnect();
    expect(flashed).toBe(false);
  });

  it('a long labels list starts at the top and scrolls normally', async () => {
    const user = userEvent.setup();
    seed(Array.from({length: 31}, (_, n) => label(`l${n}`, `Label ${n}`)));
    const {container} = render(<LabelsPage workspaceId="studio" />, {wrapper: wrapper()});
    await screen.findByTestId('label-row-l0');
    expect(screen.queryByTestId('settings-centered')).toBeNull();
    expect(container.querySelector('[data-testid="header-title"]')!.compareDocumentPosition(container.querySelector('#labels-body')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByTestId(/^label-row-/)).toHaveLength(25);
    await user.click(screen.getByTestId('load-more'));
    await waitFor(() => expect(screen.getAllByTestId(/^label-row-/)).toHaveLength(31));
    expect(screen.queryByTestId('load-more')).toBeNull();
  });

  it('a label row shows its color, how many posts use it and its actions in one menu', async () => {
    const user = userEvent.setup();
    seed([label('l1', 'Campaign', '#16a34a', 1)]);
    render(<LabelsPage workspaceId="studio" />, {wrapper: wrapper()});
    await screen.findByTestId('label-row-l1');
    expect(screen.getByTestId('label-posts-count-l1').textContent).toBe('1 post');
    expect(getComputedStyle(screen.getByTestId('label-swatch-l1')).backgroundColor).toBe('rgb(22, 163, 74)');
    await user.click(screen.getByTestId('label-menu-l1'));
    await screen.findByTestId('delete-label-l1');
    expect(screen.getByTestId('label-view-posts-l1')).toBeTruthy();
    expect(screen.getByTestId('label-view-insights-l1')).toBeTruthy();
    expect(screen.queryByTestId('edit-label-l1')).toBeNull();
  });

  it('only the cog on a label row opens its edit dialog, not the rest of the row, and the cog and menu say Settings and More actions', async () => {
    const user = userEvent.setup();
    render(<LabelsPage workspaceId="studio" />, {wrapper: wrapper()});
    await screen.findByTestId('label-row-l1');
    await user.click(screen.getByTestId('label-posts-count-l1'));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(screen.queryByTestId('edit-label-dialog')).toBeNull();
    act(() => screen.getByTestId('label-settings-l1').focus());
    expect((await screen.findByTestId('label-settings-tooltip-l1', undefined, {timeout: 3000})).textContent).toContain('Settings');
    act(() => (document.activeElement as HTMLElement).blur());
    act(() => screen.getByTestId('label-menu-l1').focus());
    expect((await screen.findByTestId('label-menu-tooltip-l1', undefined, {timeout: 3000})).textContent).toContain('More actions');
    await user.click(screen.getByTestId('label-settings-l1'));
    expect(await screen.findByTestId('edit-label-dialog')).toBeTruthy();
    expect((screen.getByTestId('edit-label-name') as HTMLInputElement).value).toBe('Campaign');
  });

  it('a label without posts says so and a label with thousands of posts shows its exact count', async () => {
    seed([label('l1', 'Campaign', '#112233', 1200), label('l2', 'Empty', '#112233', 0)]);
    render(<LabelsPage workspaceId="studio" />, {wrapper: wrapper()});
    await screen.findByTestId('label-row-l1');
    expect(screen.getByTestId('label-posts-count-l1').textContent).toBe('1200 posts');
    expect(screen.getByTestId('label-posts-count-l2').textContent).toBe('No posts');
    expect(rowOf('l2')).toBeTruthy();
  });
});
