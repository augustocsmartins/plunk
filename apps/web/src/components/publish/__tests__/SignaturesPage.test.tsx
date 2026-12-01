import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {SignaturesPage} from '../SignaturesPage';
import {installDomShims, libraryServer, signature, swrWrapper} from './libraryFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));

const wrapper = () => swrWrapper(path => mocks.fetch('GET', path));
let server: ReturnType<typeof libraryServer>;

function seed(rows = [signature('s1', 'Marketing')]) {
  server = libraryServer('signatures', rows);
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(server.handler);
}

beforeEach(() => {
  installDomShims();
  seed();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Ported from TryPost: tests/Browser/SignaturesPageTest.php (geometry checks are made through structure: jsdom has no layout).
describe('signatures page', () => {
  it('the signatures page without signatures shows only the centered illustration and a create button', async () => {
    const user = userEvent.setup();
    seed([]);
    render(<SignaturesPage workspaceId="studio" />, {wrapper: wrapper()});
    const empty = await screen.findByTestId('signatures-empty');
    expect(screen.getByTestId('signatures-empty-illustration')).toBeTruthy();
    expect(screen.queryByTestId('header-title')).toBeNull();
    expect(screen.queryByTestId('create-signature-button')).toBeNull();
    expect(screen.queryByTestId('header-search-input')).toBeNull();
    expect(empty.textContent).toContain('No signatures yet');
    expect(empty.className).toMatch(/justify-center/);
    await user.click(screen.getByTestId('signatures-empty-create'));
    expect(await screen.findByTestId('create-signature-sheet')).toBeTruthy();
  });

  it('a signature search without results keeps the header and search and shows the illustration', async () => {
    const user = userEvent.setup();
    render(<SignaturesPage workspaceId="studio" />, {wrapper: wrapper()});
    await screen.findByTestId('signature-row-s1');
    await user.type(screen.getByTestId('header-search-input'), 'nothing-matches');
    const emptyState = await screen.findByTestId('empty-state');
    expect(screen.getByTestId('header-title')).toBeTruthy();
    expect(screen.getByTestId('create-signature-button')).toBeTruthy();
    expect(screen.getByTestId('header-search-input')).toBeTruthy();
    expect(screen.getByTestId('signatures-empty-illustration')).toBeTruthy();
    expect(emptyState.textContent).toContain('No signatures match your search');
    expect(screen.queryByTestId('signatures-empty')).toBeNull();
    expect(screen.queryByTestId('settings-centered')).toBeNull();
  });

  it('clearing a signature search never flashes the no signatures state', async () => {
    const user = userEvent.setup();
    render(<SignaturesPage workspaceId="studio" />, {wrapper: wrapper()});
    await screen.findByTestId('signature-row-s1');
    await user.type(screen.getByTestId('header-search-input'), 'nothing-matches');
    await screen.findByTestId('empty-state');
    let flashed = false;
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-testid="signatures-empty"]')) flashed = true;
    });
    observer.observe(document.body, {childList: true, subtree: true});
    fireEvent.change(screen.getByTestId('header-search-input'), {target: {value: ''}});
    await waitFor(() => expect(screen.getByTestId('signature-row-s1')).toBeTruthy());
    observer.disconnect();
    expect(flashed).toBe(false);
  });

  it('the signatures empty state is never cut off on a short screen', async () => {
    seed([]);
    render(<SignaturesPage workspaceId="studio" />, {wrapper: wrapper()});
    const empty = await screen.findByTestId('signatures-empty');
    // On a 375x480 screen the page scrolls: the block has a minimum height instead of a fixed one, and the illustration and button sit inside it.
    expect(empty.className).toMatch(/min-h-\[24rem\]/);
    expect(empty.className).not.toMatch(/(^|\s)h-\[|\boverflow-hidden\b/);
    expect(empty.contains(screen.getByTestId('signatures-empty-illustration'))).toBe(true);
    expect(empty.contains(screen.getByTestId('signatures-empty-create'))).toBe(true);
  });

  it('a signature row opens the edit sheet and the delete confirmation only from its cog and trash, each with a short tooltip', async () => {
    const user = userEvent.setup();
    render(<SignaturesPage workspaceId="studio" />, {wrapper: wrapper()});
    await screen.findByTestId('signature-settings-s1');
    expect(screen.getByTestId('signature-delete-s1')).toBeTruthy();
    expect(screen.queryByTestId('signature-menu-s1')).toBeNull();
    await user.click(screen.getByTestId('signature-row-s1'));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(screen.queryByTestId('edit-signature-sheet')).toBeNull();
    act(() => screen.getByTestId('signature-settings-s1').focus());
    expect((await screen.findByTestId('signature-settings-tooltip-s1', undefined, {timeout: 3000})).textContent).toContain('Settings');
    act(() => (document.activeElement as HTMLElement).blur());
    act(() => screen.getByTestId('signature-delete-s1').focus());
    expect((await screen.findByTestId('signature-delete-tooltip-s1', undefined, {timeout: 3000})).textContent).toContain('Delete');
    await user.click(screen.getByTestId('signature-settings-s1'));
    expect(await screen.findByTestId('edit-signature-sheet')).toBeTruthy();
    await user.click(screen.getByTestId('cancel-edit-signature'));
    await waitFor(() => expect(screen.queryByTestId('edit-signature-sheet')).toBeNull());
    await user.click(screen.getByTestId('signature-delete-s1'));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.queryByTestId('edit-signature-sheet')).toBeNull();
  });
});
