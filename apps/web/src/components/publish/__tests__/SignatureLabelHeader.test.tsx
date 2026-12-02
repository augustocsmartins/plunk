import {cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {LabelsPage} from '../LabelsPage';
import {SignaturesPage} from '../SignaturesPage';
import {installDomShims, label, libraryServer, signature, swrWrapper} from './libraryFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));

const wrapper = () => swrWrapper(path => mocks.fetch('GET', path));
let labels: ReturnType<typeof libraryServer>;
let signatures: ReturnType<typeof libraryServer>;

beforeEach(() => {
  installDomShims();
  labels = libraryServer('labels', [label('l1', 'Keyword label')]);
  signatures = libraryServer('signatures', [signature('s1', 'Original signature', '#original')]);
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation((method, path, body) => (path.includes('/signatures') ? signatures.handler(method, path, body) : labels.handler(method, path, body)));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Ported from TryPost: tests/Browser/SignatureLabelHeaderTest.php (the viewport resize and animation geometry stay manual: jsdom has no layout).
describe('signature and label settings pages', () => {
  it.each([
    ['signatures', 'Signatures', 'Search signatures...', 'create-signature-button', 'create-signature-sheet', 'cancel-create-signature'],
    ['labels', 'Labels', 'Search labels...', 'create-label-button', 'create-label-sheet', 'cancel-create-label'],
  ])('signature and label pages keep the title and create action in the settings column header (%s)', async (kind, title, placeholder, createButton, sheet, cancel) => {
    const user = userEvent.setup();
    render(kind === 'labels' ? <LabelsPage workspaceId="studio" /> : <SignaturesPage workspaceId="studio" />, {wrapper: wrapper()});
    const header = (await screen.findByTestId('settings-page')).querySelector('header')!;
    expect(within(header).getByTestId('header-title').textContent).toBe(title);
    expect(within(header).getByTestId(createButton)).toBeTruthy();
    expect(screen.getByTestId('header-search-input')).toBeTruthy();
    expect(screen.getByPlaceholderText(placeholder)).toBeTruthy();
    await user.click(screen.getByTestId(createButton));
    expect(await screen.findByTestId(sheet)).toBeTruthy();
    await user.click(screen.getByTestId(cancel));
    await waitFor(() => expect(screen.queryByTestId(sheet)).toBeNull());
    // On a phone the button keeps its accessible name while its text is hidden.
    expect(screen.getByTestId(createButton).getAttribute('aria-label')).toBeTruthy();
    expect(screen.getByTestId('header-search-input')).toBeTruthy();
  });

  it('signature edit uses a centered dialog and resets canceled changes', async () => {
    const user = userEvent.setup();
    render(<SignaturesPage workspaceId="studio" />, {wrapper: wrapper()});
    await user.click(await screen.findByTestId('signature-settings-s1'));
    const sheet = await screen.findByTestId('edit-signature-sheet');
    expect(sheet.getAttribute('role')).toBe('dialog');
    await user.clear(screen.getByTestId('edit-signature-name'));
    await user.type(screen.getByTestId('edit-signature-name'), 'Unsaved name');
    await user.click(screen.getByTestId('cancel-edit-signature'));
    await waitFor(() => expect(screen.queryByTestId('edit-signature-sheet')).toBeNull());
    await user.click(screen.getByTestId('signature-settings-s1'));
    expect((await screen.findByTestId('edit-signature-name') as HTMLInputElement).value).toBe('Original signature');
    const cancel = screen.getByTestId('cancel-edit-signature');
    const save = screen.getByTestId('submit-edit-signature');
    expect(cancel.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.clear(screen.getByTestId('edit-signature-name'));
    await user.type(screen.getByTestId('edit-signature-name'), 'Updated signature');
    await user.clear(screen.getByTestId('edit-signature-content'));
    await user.type(screen.getByTestId('edit-signature-content'), '#updated');
    await user.click(save);
    await waitFor(() => expect(signatures.state.rows[0]).toMatchObject({name: 'Updated signature', content: '#updated'}));
    await waitFor(() => expect(screen.queryByTestId('edit-signature-sheet')).toBeNull());
  });

  it('label and signature deletion use a plain confirmation without typing', async () => {
    const user = userEvent.setup();
    const {unmount} = render(<LabelsPage workspaceId="studio" />, {wrapper: wrapper()});
    await user.click(await screen.findByTestId('label-menu-l1'));
    await user.click(await screen.findByTestId('delete-label-l1'));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(labels.state.rows).toHaveLength(0);
    unmount();

    render(<SignaturesPage workspaceId="studio" />, {wrapper: wrapper()});
    await user.click(await screen.findByTestId('signature-delete-s1'));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(signatures.state.rows).toHaveLength(0);
  });
});
