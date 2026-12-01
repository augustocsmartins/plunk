import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {resetUploadSlots, type UploadedMedia} from '../../../lib/media/uploadClient';
import {composerSlots} from '../composer/composerSlots';
import {image, ig1, renderComposer, setupDom} from './composerFixtures';

const mocks = vi.hoisted(() => ({directUpload: vi.fn(), fetch: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../lib/media/uploadClient', async importOriginal => ({...(await importOriginal<typeof import('../../../lib/media/uploadClient')>()), directUpload: mocks.directUpload}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const slots = composerSlots();
const png = (name: string) => new File(['x'], name, {type: 'image/png'});
const uploaded = (file: File, n: number): UploadedMedia => ({id: `m${n}`, path: `plunk/studio/${file.name}`, url: `https://m.test/${file.name}`, type: 'image', mime_type: file.type, original_filename: file.name, size: 1, upload_token: `tok${n}`, created_at: '2030-01-01T00:00:00Z', meta: {width: 1080, height: 1350}});

/** An upload the test finishes by hand, in any order. */
function controlled() {
  mocks.directUpload.mockReset();
  const pending: Array<{file: File; signal: AbortSignal; resolve: () => void; reject: (error: unknown) => void}> = [];
  let count = 0;
  mocks.directUpload.mockImplementation(({file, signal}: {file: File; signal: AbortSignal}) => new Promise<UploadedMedia>((resolve, reject) => {
    const n = (count += 1);
    pending.push({file, signal, resolve: () => resolve(uploaded(file, n)), reject});
  }));
  return pending;
}

const setup = async (overrides: Parameters<typeof renderComposer>[0] = {}) => {
  resetUploadSlots();
  const view = renderComposer({slots, socialAccounts: [ig1], ...overrides});
  if (overrides.initialPost) return view;
  await view.user.click(screen.getByTestId('composer-add-account'));
  await view.user.click(screen.getByTestId('composer-account-option-ig1'));
  await view.user.keyboard('{Escape}');
  return view;
};
const input = () => screen.getByTestId('composer-ig1-file-input') as HTMLInputElement;
const tiles = () => screen.queryAllByTestId(/^composer-ig1-media-item-\d+$/).map(node => node.querySelector('[data-testid$="-media-item-tile"] > button')?.getAttribute('aria-label'));
const blocked = () => screen.getByTestId('composer-submit').getAttribute('aria-disabled') === 'true' || (screen.getByTestId('composer-submit') as HTMLButtonElement).disabled;

// Ported from TryPost: tests/Browser/ComposerMediaTrayTest.php.
describe('the media tray', () => {
  it('gives each file an uploading tile and a ready tile in the order it was added', async () => {
    const pending = controlled();
    const {user} = await setup();
    await user.upload(input(), [png('a.png'), png('b.png'), png('c.png')]);
    expect(screen.getAllByTestId('composer-ig1-upload-item')).toHaveLength(3);
    // The last one finishes first: it still lands after the others.
    await act(async () => pending[2]!.resolve());
    expect(tiles()).toEqual([]);
    await act(async () => pending[0]!.resolve());
    await waitFor(() => expect(tiles()).toEqual(['a.png']));
    await act(async () => pending[1]!.resolve());
    await waitFor(() => expect(tiles()).toEqual(['a.png', 'b.png', 'c.png']));
    expect(screen.queryAllByTestId('composer-ig1-upload-item')).toHaveLength(0);
  });

  it('runs no more than three uploads at once', async () => {
    const pending = controlled();
    const {user} = await setup();
    await user.upload(input(), ['1', '2', '3', '4', '5'].map(n => png(`${n}.png`)));
    expect(mocks.directUpload).toHaveBeenCalledTimes(3);
    await act(async () => pending[0]!.resolve());
    await waitFor(() => expect(mocks.directUpload).toHaveBeenCalledTimes(4));
  });

  it('turns an unsupported type into an error tile and never sends it', async () => {
    controlled();
    const {user} = await setup();
    fireEvent.change(input(), {target: {files: [new File(['x'], 'notes.xyz', {type: 'application/x-unknown'})]}});
    expect(await screen.findByTestId('composer-ig1-upload-error')).toBeTruthy();
    expect(screen.getByTestId('composer-ig1-upload-error').getAttribute('data-reason')).toBe('unsupported_type');
    expect(mocks.directUpload).not.toHaveBeenCalled();
    expect(screen.queryByTestId('composer-ig1-upload-retry-0')).toBeNull();
    await user.click(screen.getByTestId('composer-ig1-upload-remove-0'));
    expect(screen.queryByTestId('composer-ig1-upload-error')).toBeNull();
  });

  it('blocks saving while an upload is in flight and adopts the finished upload on save', async () => {
    const pending = controlled();
    const {user, onSubmit} = await setup();
    await user.upload(input(), [png('a.png')]);
    fireEvent.change(screen.getByTestId('composer-caption-ig1'), {target: {value: 'With a picture'}});
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => pending[0]!.resolve());
    await waitFor(() => expect(tiles()).toEqual(['a.png']));
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]!.media![0]!).toMatchObject({upload_token: 'tok1', original_filename: 'a.png'});
  });

  it('cancel removes an uploading tile and retry recovers a network failure', async () => {
    const pending = controlled();
    const {user} = await setup();
    await user.upload(input(), [png('a.png'), png('b.png')]);
    await user.click(screen.getByTestId('composer-ig1-upload-cancel-0'));
    expect(screen.getAllByTestId('composer-ig1-upload-item')).toHaveLength(1);
    expect(pending[0]!.signal.aborted).toBe(true);
    await act(async () => pending[1]!.reject(new TypeError('Failed to fetch')));
    const retry = await screen.findByTestId('composer-ig1-upload-retry-0');
    expect(blocked()).toBe(true);
    await user.click(retry);
    await waitFor(() => expect(mocks.directUpload).toHaveBeenCalledTimes(3));
    await act(async () => pending[2]!.resolve());
    await waitFor(() => expect(tiles()).toEqual(['b.png']));
  });

  it('shows the server message of a rejected upload, with no Retry', async () => {
    const pending = controlled();
    const {user} = await setup();
    await user.upload(input(), [png('a.png')]);
    const {UploadError} = await import('../../../lib/media/uploadClient');
    await act(async () => pending[0]!.reject(new UploadError('rejected', 'This file is not allowed.')));
    expect((await screen.findByTestId('composer-ig1-upload-error-message-0')).textContent).toBe('This file is not allowed.');
    expect(screen.queryByTestId('composer-ig1-upload-retry-0')).toBeNull();
  });

  it('aborts uploads still in flight when the composer closes', async () => {
    const pending = controlled();
    const {user, unmount} = await setup();
    await user.upload(input(), [png('a.png')]);
    unmount();
    expect(pending[0]!.signal.aborted).toBe(true);
  });

  it('pasting an image into the caption adds an upload there and leaves text paste alone', async () => {
    controlled();
    await setup();
    const box = screen.getByTestId('composer-caption-ig1');
    fireEvent.paste(box, {clipboardData: {files: [], getData: () => 'plain text'}});
    expect(mocks.directUpload).not.toHaveBeenCalled();
    fireEvent.paste(box, {clipboardData: {files: [png('pasted.png')]}});
    await waitFor(() => expect(mocks.directUpload).toHaveBeenCalledTimes(1));
    expect(mocks.directUpload.mock.calls[0]![0].file.name).toBe('pasted.png');
  });

  it('deselecting a channel aborts its uploads and unblocks saving', async () => {
    const pending = controlled();
    const {user} = await setup();
    await user.upload(input(), [png('a.png')]);
    expect(blocked()).toBe(true);
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-ig1'));
    await user.keyboard('{Escape}');
    expect(pending[0]!.signal.aborted).toBe(true);
    await waitFor(() => expect(screen.queryByTestId('composer-upload-blocked')).toBeNull());
  });

  it('offers back the media removed a moment ago, and dismissing hides the panel until the next removal', async () => {
    const {user, onSubmit} = await setup({initialPost: {id: 'p1', content: 'x', media: [image('one'), image('two')], scheduled_at: null, status: 'draft', social_account_id: 'ig1', content_type: 'instagram_feed', meta: {}, label_ids: []}, postId: 'p1'});
    await user.click(screen.getByTestId('composer-ig1-remove-0'));
    expect(screen.getByTestId('composer-ig1-suggested-media')).toBeTruthy();
    await user.click(screen.getByTestId('composer-ig1-suggested-dismiss'));
    expect(screen.queryByTestId('composer-ig1-suggested-media')).toBeNull();
    await user.click(screen.getByTestId('composer-ig1-remove-0'));
    await user.click(screen.getByTestId('composer-ig1-suggested-0'));
    expect(tiles()).toEqual(['two.jpg']);
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]!.media!.map(item => item.id)).toEqual(['two']);
  });

  it('names the blocked primary button after the first issue and the channel', async () => {
    const {user} = await setup();
    await user.click(screen.getByTestId('composer-submit'));
    expect(screen.getByTestId('composer-submit').getAttribute('title')).toMatch(/\(.+\)$/);
  });

  it('every action on a media tile shows its name', async () => {
    await setup({initialPost: {id: 'p1', content: 'x', media: [image('one'), image('two')], scheduled_at: null, status: 'draft', social_account_id: 'ig1', content_type: 'instagram_feed', meta: {}, label_ids: []}, postId: 'p1'});
    expect(screen.getByTestId('composer-ig1-edit-0').getAttribute('title')).toBe('Edit');
    expect(screen.getByTestId('composer-ig1-alt-0').getAttribute('title')).toBe('Alt text');
    expect(screen.getByTestId('composer-ig1-tag-0').getAttribute('title')).toBe('Tag people');
    expect(screen.getByTestId('composer-ig1-remove-0').getAttribute('title')).toBe('Remove');
    expect(screen.getByTestId('composer-ig1-drag-handle-0').getAttribute('title')).toBe('Drag to reorder');
  });

  it('reorders with the keyboard and announces the move', async () => {
    const {user, onSubmit} = await setup({initialPost: {id: 'p1', content: 'x', media: [image('one'), image('two'), image('three')], scheduled_at: null, status: 'draft', social_account_id: 'ig1', content_type: 'instagram_feed', meta: {}, label_ids: []}, postId: 'p1'});
    screen.getByTestId('composer-ig1-drag-handle-0').focus();
    await user.keyboard('{ArrowRight}');
    expect(tiles()).toEqual(['two.jpg', 'one.jpg', 'three.jpg']);
    expect(screen.getByTestId('composer-ig1-media-moved').textContent).toBe('Moved one.jpg to position 2 of 3');
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]!.media!.map(item => item.id)).toEqual(['two', 'one', 'three']);
  });

  it('shows an error under the item a server media error belongs to', async () => {
    await setup({initialPost: {id: 'p1', content: 'x', media: [image('one'), image('two')], scheduled_at: '2030-06-05T12:00:00.000Z', status: 'scheduled', schedule_mode: 'custom', social_account_id: 'ig1', content_type: 'instagram_feed', meta: {}, label_ids: []}, postId: 'p1'});
    // A rule that names an item (`media.<n>.path`) puts its message under that item's tile.
    expect(screen.getByTestId('composer-ig1-media-error-1').textContent).toBe('This field is required.');
  });
});
