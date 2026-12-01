import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import Login from '../../pages/auth/login';
import Signup from '../../pages/auth/signup';

const mocks = vi.hoisted(() => ({
  router: {
    isReady: true,
    query: {} as Record<string, string | undefined>,
    events: {on: vi.fn(), off: vi.fn()},
    push: vi.fn(),
    replace: vi.fn(),
  },
  account: null as {email: string} | null,
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
  refreshUser: vi.fn(),
  refreshWorkspaces: vi.fn(),
  setActiveWorkspace: vi.fn(),
}));

vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('next-seo', () => ({NextSeo: () => null}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../lib/hooks/useUser', () => ({
  useUser: () => ({data: mocks.account, mutate: mocks.refreshUser, isLoading: false}),
}));
vi.mock('../../lib/hooks/useWorkspace', () => ({
  useWorkspaces: () => ({mutate: mocks.refreshWorkspaces}),
}));
vi.mock('../../lib/hooks/useConfig', () => ({
  useConfig: () => ({
    data: {features: {signup: {signupsDisabled: true}, authProviders: {google: true, github: true}}},
  }),
}));
vi.mock('../../lib/contexts/ActiveWorkspaceProvider', () => ({
  useActiveWorkspace: () => ({setActiveWorkspace: mocks.setActiveWorkspace}),
}));

const token = 'meetingInvite_1234567890';
const email = 'guest@example.com';
const lookupPath = '/invitations/lookup';
const signupHref = `/auth/signup#invite=${token}`;
const loginHref = `/auth/login#invite=${token}`;

function renderPage(page = <Signup />) {
  return render(
    <SWRConfig
      value={{provider: () => new Map(), shouldRetryOnError: false}}
    >
      {page}
    </SWRConfig>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.account = null;
  mocks.router.isReady = true;
  mocks.router.query = {};
  window.location.hash = `#invite=${token}`;
  mocks.fetch.mockImplementation(async (method, path, body) => {
    if (method === 'POST' && path === lookupPath && (body as {token?: string})?.token === token) {
      return {success: true, data: {email, workspaceName: 'Studio', role: 'MEMBER'}};
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
});

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('invitation signup and acceptance', () => {
  it('looks the invitation up with the token in a POST body, never in the URL', async () => {
    renderPage();

    expect(await screen.findByText('Create an account to join Studio.')).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledWith('POST', lookupPath, {token});
    for (const call of mocks.fetch.mock.calls) {
      expect(String(call[1])).not.toContain(token);
    }
  });

  it('ignores the token when it is sent as a query parameter', () => {
    window.location.hash = '';
    mocks.router.query = {invite: token};
    renderPage();

    expect(screen.getByRole('heading', {name: 'Signups are disabled'})).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('locks the invited email, shows the workspace, and submits the invite despite closed signups', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('Create an account to join Studio.')).toBeTruthy();
    expect(screen.queryByText('Signups are disabled')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Continue with Google'})).toBeNull();
    const emailInput = screen.getByRole('textbox', {name: 'Email'}) as HTMLInputElement;
    expect(emailInput.value).toBe(email);
    expect(emailInput.readOnly).toBe(true);
    expect(screen.getByRole('link', {name: 'Log in'}).getAttribute('href')).toBe(loginHref);
    
    mocks.fetch.mockResolvedValueOnce({success: true, data: {id: 'guest', email}});
    await user.type(screen.getByLabelText('Password'), 'password123');
    await user.click(screen.getByRole('button', {name: 'Create account'}));

    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/'));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/auth/signup', {email, password: 'password123', inviteToken: token});
  });

  it('shows the disabled notice when there is no invitation', () => {
    window.location.hash = '';
    renderPage();

    expect(screen.getByRole('heading', {name: 'Signups are disabled'})).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('rejects a repeated fragment parameter without a lookup', () => {
    window.location.hash = `#invite=${token}&invite=${token}`;
    renderPage();

    expect(screen.getByRole('heading', {name: 'This invitation is invalid or has expired'})).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Create account'})).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('shows the generic error if the invitation is no longer usable', async () => {
    mocks.fetch.mockRejectedValueOnce(new Error('This invitation is invalid or has expired'));
    renderPage();

    expect(await screen.findByRole('heading', {name: 'This invitation is invalid or has expired'})).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Create account'})).toBeNull();
  });

  it('posts acceptance for a signed-in account and selects the joined workspace', async () => {
    const user = userEvent.setup();
    const workspace = {id: 'studio', name: 'Studio'};
    mocks.account = {email: 'Guest@Example.com'};
    mocks.refreshWorkspaces.mockResolvedValue([workspace]);
    renderPage();

    expect(await screen.findByRole('heading', {name: 'Join Studio'})).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalledWith('POST', '/invitations/accept', expect.anything());
    mocks.fetch.mockResolvedValueOnce({
      success: true,
      data: {workspaceId: workspace.id, workspaceName: 'Studio', role: 'MEMBER'},
    });
    await user.click(screen.getByRole('button', {name: 'Accept invitation'}));

    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/invitations/accept', {token});
    await waitFor(() => expect(mocks.setActiveWorkspace).toHaveBeenCalledWith(workspace));
    expect(mocks.router.replace).toHaveBeenCalledWith('/');
  });

  it('asks the recipient to switch accounts when the session email differs', async () => {
    mocks.account = {email: 'someone-else@example.com'};
    renderPage();

    expect(
      await screen.findByText(`This invitation was sent to ${email}. Log in with that email to accept it.`),
    ).toBeTruthy();
    expect(screen.getByRole('button', {name: 'Log out and switch accounts'})).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Accept invitation'})).toBeNull();
  });

  it('keeps the invitation when signing in with an existing password account', async () => {
    const user = userEvent.setup();
    mocks.fetch.mockResolvedValueOnce({success: true, data: {id: 'guest', email}});
    renderPage(<Login />);

    expect(screen.getByRole('link', {name: 'Sign up'}).getAttribute('href')).toBe(signupHref);
    await user.type(screen.getByRole('textbox', {name: 'Email'}), email);
    await user.type(screen.getByLabelText('Password'), 'password123');
    await user.click(screen.getByRole('button', {name: 'Log in'}));

    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/auth/login', {email, password: 'password123'});
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith(signupHref));
    expect(mocks.router.push).not.toHaveBeenCalled();
  });
});
