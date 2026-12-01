import {cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {TeamSettings} from '../TeamSettings';

const fetch = vi.hoisted(() => vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>());
vi.mock('../../lib/network', () => ({network: {fetch}}));

const firstPage = '/workspaces/studio/invitations?limit=20';
const secondPage = `${firstPage}&cursor=first`;
const invitationPath = '/workspaces/studio/invitations';
const createdLink = 'http://dashboard.example/auth/signup#invite=guestInvite_1234567890';
const first = {
  id: 'first',
  email: 'first@example.com',
  role: 'MEMBER',
  status: 'PENDING',
  expiresAt: '2026-12-14T00:00:00.000Z',
  createdAt: '2026-11-30T00:00:00.000Z',
  inviteUrl: 'http://dashboard.example/auth/signup#invite=firstInvite_1234567890',
};
const second = {
  ...first,
  id: 'second',
  email: 'second@example.com',
  inviteUrl: 'http://dashboard.example/auth/signup#invite=secondInvite_1234567890',
};

function page(invitations: (typeof first)[], cursor: string | null = null) {
  return {success: true, data: {invitations, cursor, hasMore: Boolean(cursor)}};
}

function renderTeam(role: 'ADMIN' | 'MEMBER' = 'ADMIN') {
  return render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        fetcher: (path: string) => fetch('GET', path),
        shouldRetryOnError: false,
      }}
    >
      <TeamSettings workspaceId="studio" currentUserId="admin" currentUserRole={role} />
    </SWRConfig>,
  );
}

const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
let list: (typeof first)[];

beforeEach(() => {
  list = [first, second];
  fetch.mockReset();
  fetch.mockImplementation(async (method, path) => {
    if (method === 'GET') {
      if (path === '/workspaces/studio/members') return {success: true, data: []};
      if (path === firstPage) return page(list.slice(0, 1), list.length > 1 ? first.id : null);
      if (path === secondPage) return page(list.slice(1));
    }
    if (method === 'POST' && path === invitationPath) {
      const created = {...first, id: 'new', email: 'guest@example.com', inviteUrl: createdLink};
      list = [created];
      return {success: true, data: created};
    }
    if (method === 'DELETE' && path === `${invitationPath}/${second.id}`) {
      list = [first];
      return {success: true, data: {message: 'Invitation revoked'}};
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
});

afterEach(() => {
  cleanup();
  if (clipboard) {
    Object.defineProperty(navigator, 'clipboard', clipboard);
  } else {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

describe('workspace invitations', () => {
  it('shows a newly created link and selects it for manual copying on plain HTTP', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: undefined});
    renderTeam();

    await screen.findByText(first.email);
    await user.type(screen.getByRole('textbox', {name: 'Email address'}), 'guest@example.com');
    await user.click(screen.getByRole('button', {name: 'Create invitation link'}));

    const input = (await screen.findByRole('textbox', {name: 'Invitation link'})) as HTMLInputElement;
    expect(input.value).toBe(createdLink);
    expect(fetch).toHaveBeenCalledWith('POST', invitationPath, {email: 'guest@example.com', role: 'MEMBER'});
    await user.click(within(input.parentElement as HTMLElement).getByRole('button', {name: 'Copy link'}));

    expect(await screen.findByText('Copy the selected link manually.')).toBeTruthy();
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
  });

  it('loads the next cursor, copies a pending link and refreshes the list after revoking it', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText}});
    renderTeam();

    await user.click(await screen.findByRole('button', {name: 'Load more'}));
    const row = await screen.findByRole('row', {name: /second@example.com/});
    expect(fetch).toHaveBeenCalledWith('GET', secondPage);
    expect(screen.getByText(first.email)).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Load more'})).toBeNull();

    await user.click(within(row).getByRole('button', {name: 'Copy link'}));
    expect(writeText).toHaveBeenCalledWith(second.inviteUrl);
    await user.click(within(row).getByRole('button', {name: 'Revoke'}));
    await user.click(await screen.findByRole('button', {name: 'Revoke invitation'}));

    await waitFor(() => expect(screen.queryByText(second.email)).toBeNull());
    expect(fetch).toHaveBeenCalledWith('DELETE', `${invitationPath}/${second.id}`);
    expect(screen.getByText(first.email)).toBeTruthy();
  });

  it('does not load or show invitation management for a member', async () => {
    renderTeam('MEMBER');

    await screen.findByText('No members found');
    expect(screen.queryByText('Invite by link')).toBeNull();
    expect(fetch).not.toHaveBeenCalledWith('GET', firstPage);
  });
});
