import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {NotificationSettings} from '../NotificationSettings';

const mocks = vi.hoisted(() => ({fetch: vi.fn(), toast: {error: vi.fn()}}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('sonner', () => ({toast: mocks.toast}));

const prefs = {post_published: true, post_failed: true, account_disconnected: true, post_note_added: true, collaboration: true};
const mount = (data = prefs) => render(<SWRConfig value={{provider: () => new Map(), fetcher: async () => ({success: true, data})}}><NotificationSettings /></SWRConfig>);

beforeEach(() => {
  mocks.fetch.mockReset();
  mocks.fetch.mockResolvedValue({success: true});
  mocks.toast.error.mockReset();
});
afterEach(cleanup);

// Ported from TryPost: tests/Browser/NotificationPreferencesTest.php (the three switches of this stage).
describe('the e-mail notification switches', () => {
  it('shows each switch as the server has it', async () => {
    mount({...prefs, post_failed: false});
    await waitFor(() => expect(screen.getByTestId('notification-post_published').getAttribute('data-state')).toBe('checked'));
    expect(screen.getByTestId('notification-post_failed').getAttribute('data-state')).toBe('unchecked');
    expect(screen.getByText('Receive an email when your post fails to publish')).toBeTruthy();
  });

  it('saves a switch at once, sending only that field', async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId('notification-post_published').hasAttribute('disabled')).toBe(false));
    await userEvent.click(screen.getByTestId('notification-post_published'));
    expect(mocks.fetch).toHaveBeenCalledWith('PATCH', '/users/@me/notification-preferences', {post_published: false});
    await waitFor(() => expect(screen.getByTestId('notification-post_published').getAttribute('data-state')).toBe('unchecked'));
  });

  it('puts the switch back and says why when the server refuses', async () => {
    mocks.fetch.mockRejectedValueOnce(new Error('This must be true or false.'));
    mount();
    await waitFor(() => expect(screen.getByTestId('notification-account_disconnected').hasAttribute('disabled')).toBe(false));
    await userEvent.click(screen.getByTestId('notification-account_disconnected'));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('This must be true or false.'));
    await waitFor(() => expect(screen.getByTestId('notification-account_disconnected').getAttribute('data-state')).toBe('checked'));
  });
});
