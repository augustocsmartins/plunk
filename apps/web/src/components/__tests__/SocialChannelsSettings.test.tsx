import type {SocialChannelDto} from '@plunk/types';
import {act, cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import ptBR from '../../lib/i18n/locales/pt-BR.json';
import Settings from '../../pages/settings';
import {InstagramConnectionFinish} from '../InstagramConnectionFinish';
import {SocialChannelsSettings as StaticSettings} from '../SocialChannelsSettings';

const mocks = vi.hoisted(() => ({
  enabled: true,
  workspaceId: 'studio' as 'studio' | 'other',
  workspaces: {studio: {id: 'studio', name: 'Studio'}, other: {id: 'other', name: 'Other'}},
  role: 'ADMIN' as 'OWNER' | 'ADMIN' | 'MEMBER',
  router: {
    isReady: true,
    query: {} as Record<string, string | string[] | undefined>,
    push: vi.fn(),
    replace: vi.fn(),
  },
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
}));

vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('next-seo', () => ({NextSeo: () => null}));
vi.mock('../DashboardLayout', () => ({DashboardLayout: ({children}: {children: ReactNode}) => children}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../lib/contexts/ActiveWorkspaceProvider', () => ({
  useActiveWorkspace: () => ({activeWorkspace: mocks.workspaces[mocks.workspaceId]}),
}));
vi.mock('../../lib/hooks/useUser', () => ({useUser: () => ({data: {id: 'user'}})}));
vi.mock('../../lib/hooks/useWorkspace', () => ({useWorkspaces: () => ({mutate: vi.fn()})}));
vi.mock('../../lib/hooks/useWorkspaceSecurity', () => ({useWorkspaceSecurity: () => ({})}));
vi.mock('../../lib/hooks/useConfig', () => ({
  useConfig: () => ({
    data: {features: {billing: {enabled: false}, smtp: {enabled: false}, email: {}, socialChannels: {enabled: mocks.enabled}}},
  }),
}));

const studioPath = '/workspaces/studio/social-channels';
const otherPath = '/workspaces/other/social-channels';
const posting = {timezone: 'UTC', postingGoal: null, postingSchedule: null, position: 0, missingPermissions: {}} satisfies Pick<SocialChannelDto, 'timezone' | 'postingGoal' | 'postingSchedule' | 'position' | 'missingPermissions'>;
const channel: SocialChannelDto = {
  ...posting,
  id: 'local-instagram-id',
  platform: 'INSTAGRAM',
  platformUserId: '17841400000000001',
  username: 'studio_ig',
  displayName: 'Studio Instagram',
  avatarUrl: 'https://example.com/studio-avatar.jpg',
  status: 'CONNECTED',
  connectedAt: '2026-10-30T12:00:00Z',
  tokenExpiresAt: '2026-12-29T12:00:00Z',
  lastVerifiedAt: '2026-11-29T12:00:00Z',
  webhookSubscribed: false,
  capabilities: {refresh: true, webhooks: true, publish: false, insights: false},
  automation: {mode: 'OFF', available: false, draining: false, activatedAt: null},
};

let channels: SocialChannelDto[];

function swrWrapper({children}: {children: ReactNode}) {
  return (
    <SWRConfig value={{provider: () => new Map(), fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false}}>
      {children}
    </SWRConfig>
  );
}

beforeEach(() => {
  mocks.enabled = true;
  mocks.workspaceId = 'studio';
  mocks.role = 'ADMIN';
  mocks.router.query = {tab: 'social'};
  mocks.router.replace.mockReset();
  mocks.router.replace.mockResolvedValue(true);
  channels = [channel];
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path) => {
    if (method === 'GET' && path.endsWith('/members')) return {success: true, data: [{userId: 'user', role: mocks.role}]};
    if (method === 'GET' && path === studioPath) return {success: true, data: channels};
    if (method === 'GET' && path === otherPath) return {success: true, data: []};
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('social channels settings', () => {
  it('shows an expired connection and lets the user restart', async () => {
    const retry = vi.fn();
    render(<InstagramConnectionFinish method="UNIFIED" loading={false} result="select" expired pending={false}
      onClose={vi.fn()} onRetry={retry} onFinish={vi.fn()} />);
    expect(screen.getByText('This connection expired')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', {name: 'Start again'}));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('shows account switching instructions and returns to the same selection', async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    render(<InstagramConnectionFinish method="UNIFIED" loading={false} result="select" expired={false} pending={false}
      offer={{method: 'UNIFIED', accountId: null, identities: [
        {id: 'page-1', username: 'bakery', displayName: 'Bakery Downtown', avatarUrl: null, locked: false},
      ]}} onClose={vi.fn()} onRetry={retry} onFinish={vi.fn()} />);

    expect(screen.getByText('Bakery Downtown')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Switch account'}));
    expect(screen.getByText(/Go to Facebook and switch to the account/)).toBeTruthy();
    expect(screen.queryByText('Bakery Downtown')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Finish connection'})).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Back'}));
    expect(screen.getByText('Bakery Downtown')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Switch account'}));
    await user.click(screen.getByRole('button', {name: 'Connect to Instagram'}));
    expect(retry).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('lays the connect dialog networks out in two columns, as the TryPost platform grid does', async () => {
    render(<Settings />, {wrapper: swrWrapper});
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', {name: 'Connect channel'}));
    const grid = screen.getByTestId('channel-platform-grid');
    expect(grid.className).toContain('grid-cols-2');
    expect(grid.className).not.toContain('grid-cols-1');
    expect(within(grid).getByRole('button', {name: /Facebook/})).toBeTruthy();
    expect(within(grid).getByRole('button', {name: /Instagram Business, Creator or Personal/})).toBeTruthy();
  });

  it('opens the connect dialog when the sidebar sends an admin here with connect=1, and clears the parameter', async () => {
    mocks.router.query = {tab: 'social', connect: '1'};
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByRole('dialog', {name: 'Connect a new channel'})).toBeTruthy();
    expect(mocks.router.replace).toHaveBeenCalledWith('/settings?tab=social', undefined, {shallow: true});
  });

  it('opens the settings of the channel the sidebar names with channel=<id>, for admins only', async () => {
    mocks.router.query = {tab: 'social', channel: channel.id};
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByRole('dialog', {name: 'Channel settings'})).toBeTruthy();
    expect(mocks.router.replace).toHaveBeenCalledWith('/settings?tab=social', undefined, {shallow: true});
    cleanup();
    mocks.role = 'MEMBER';
    mocks.router.replace.mockClear();
    render(<Settings />, {wrapper: swrWrapper});
    await screen.findByText('Studio Instagram');
    expect(screen.queryByRole('dialog', {name: 'Channel settings'})).toBeNull();
  });

  it('keeps the tab and Instagram connection choices when credentials are missing', async () => {
    mocks.enabled = false;
    render(<Settings />, {wrapper: swrWrapper});

    const user = userEvent.setup();
    expect(screen.getByRole('tab', {name: 'Social channels'})).toBeTruthy();
    await user.click(await screen.findByRole('button', {name: 'Connect channel'}));
    await user.click(screen.getByRole('button', {name: /Instagram Business, Creator or Personal/}));
    const dialog = screen.getByRole('dialog', {name: 'How would you like to connect your Instagram account?'});
    expect(within(dialog).getByRole('button', {name: 'Connect to Instagram'})).toBeTruthy();
    expect(within(dialog).getByRole('button', {name: 'Connect through Facebook'})).toBeTruthy();
    expect(within(dialog).getByText('Music on reels')).toBeTruthy();
    expect(within(dialog).getAllByRole('button', {name: 'Requirements', expanded: true})).toHaveLength(2);
    await user.click(within(dialog).getByRole('button', {name: 'Help'}));
    expect(screen.getByRole('menuitem', {name: 'Finding your Instagram account type'}).getAttribute('href'))
      .toBe('https://help.instagram.com/138925576505882');
  });

  it('lets members inspect connection health without management actions', async () => {
    mocks.role = 'MEMBER';
    const {container} = render(<Settings />, {wrapper: swrWrapper});

    expect(screen.getByRole('tab', {name: 'Social channels'})).toBeTruthy();
    expect(await screen.findByText('@studio_ig')).toBeTruthy();
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.getByText('Webhook pending')).toBeTruthy();
    expect(screen.getByText('Token expiry')).toBeTruthy();
    expect(screen.getByText('Last verified')).toBeTruthy();
    expect(container.querySelector(`time[datetime="${channel.tokenExpiresAt}"]`)).toBeTruthy();
    expect(container.querySelector(`time[datetime="${channel.lastVerifiedAt}"]`)).toBeTruthy();
    expect(container.querySelector('img')?.getAttribute('src')).toBe(channel.avatarUrl);
    expect(screen.queryByRole('button', {name: /connect|reconnect|disconnect/i})).toBeNull();
  });

  it('shows loading before the empty state and starts consent for an owner', async () => {
    mocks.role = 'OWNER';
    const user = userEvent.setup();
    let finish!: (value: unknown) => void;
    const listing = new Promise(resolve => {finish = resolve;});
    mocks.fetch.mockImplementation(async (method, path) => {
      if (path.endsWith('/members')) return {success: true, data: [{userId: 'user', role: 'OWNER'}]};
      if (method === 'GET' && path === studioPath) return listing;
      if (method === 'POST' && path === `${studioPath}/instagram/connect`) {
        // A fragment lets jsdom observe the navigation without loading an external page.
        return {success: true, data: {url: new URL('#instagram-consent', window.location.href).href}};
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    render(<Settings />, {wrapper: swrWrapper});

    expect(screen.getByRole('status', {name: 'Loading social channels…'})).toBeTruthy();
    expect(screen.queryByText('No channels connected')).toBeNull();
    finish({success: true, data: []});
    expect(await screen.findByText('No channels connected')).toBeTruthy();
    await user.click((await screen.findAllByRole('button', {name: 'Connect channel'}))[0]!);
    await user.click(screen.getByRole('button', {name: /Instagram Business, Creator or Personal/}));
    await user.click(screen.getByRole('button', {name: 'Connect to Instagram'}));

    expect(mocks.fetch).toHaveBeenCalledWith('POST', `${studioPath}/instagram/connect`, {method: 'INSTAGRAM'});
    await waitFor(() => expect(window.location.hash).toBe('#instagram-consent'));
  });

  it('finishes a Facebook connection using only explicitly selected eligible identities', async () => {
    const user = userEvent.setup();
    const endpoint = `${studioPath}/instagram/connections/connection-ticket`;
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'select', socialMethod: 'UNIFIED', socialConnection: 'connection-ticket'};
    const request = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (method, path, body) => {
      if (path === endpoint && method === 'GET') return {success: true, data: {method: 'UNIFIED', accountId: null, identities: [
        {id: '1', displayName: 'Store One', username: 'one', avatarUrl: null, locked: true},
        {id: '2', displayName: 'Store Two', username: 'two', avatarUrl: null, locked: false},
        {id: '3', displayName: 'Store Three', username: 'three', avatarUrl: null, locked: false},
      ]}};
      if (path === endpoint && method === 'POST') return {success: true};
      return request(method, path, body);
    });
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Select accounts'}));
    const finish = dialog.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement;
    expect(finish.disabled).toBe(true);
    expect(dialog.queryByRole('checkbox', {name: /Store One/})).toBeNull();
    await user.click(dialog.getByRole('checkbox', {name: 'Select all accounts'}));
    await user.click(dialog.getByRole('checkbox', {name: /Store Two/}));
    await user.click(finish);
    expect(mocks.fetch).toHaveBeenCalledWith('POST', endpoint, {identities: ['3']});
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/settings?tab=social', undefined, {shallow: true}));
  });

  it('passes the local ID when an admin reconnects an expired account', async () => {
    const user = userEvent.setup();
    channels = [{...channel, status: 'TOKEN_EXPIRED'}];
    const request = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation((method, path, body) => method === 'POST'
      ? Promise.resolve({success: true, data: {url: new URL('#instagram-reconnect', window.location.href).href}})
      : request(method, path, body));
    render(<Settings />, {wrapper: swrWrapper});

    const reconnect = await screen.findByRole('button', {name: 'Reconnect'});
    expect(screen.getByText('Token expired')).toBeTruthy();
    await user.click(reconnect);

    expect(mocks.fetch).toHaveBeenCalledWith('POST', `${studioPath}/instagram/connect`, {accountId: channel.id});
    await waitFor(() => expect(window.location.hash).toBe('#instagram-reconnect'));
  });

  it('requires confirmation before deleting the link and refreshes the account state', async () => {
    const user = userEvent.setup();
    const request = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (method, path, body) => {
      if (method !== 'DELETE') return request(method, path, body);
      channels = [{...channel, status: 'DISCONNECTED', tokenExpiresAt: null}];
      return {};
    });
    render(<Settings />, {wrapper: swrWrapper});

    await user.click(await screen.findByRole('button', {name: 'Disconnect'}));
    const dialog = await screen.findByRole('dialog', {name: 'Disconnect Instagram?'});
    expect(mocks.fetch).not.toHaveBeenCalledWith('DELETE', `${studioPath}/${channel.id}`);
    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));
    expect(mocks.fetch).not.toHaveBeenCalledWith('DELETE', `${studioPath}/${channel.id}`);
    await user.click(screen.getByRole('button', {name: 'Disconnect'}));
    const confirm = within(await screen.findByRole('dialog'));
    // As in TryPost, the button waits for the typed keyword (exact match after trim).
    expect(confirm.getByRole('button', {name: 'Disconnect'}).hasAttribute('disabled')).toBe(true);
    await user.type(confirm.getByRole('textbox'), 'disconnec');
    expect(confirm.getByRole('button', {name: 'Disconnect'}).hasAttribute('disabled')).toBe(true);
    await user.type(confirm.getByRole('textbox'), 't ');
    expect(confirm.getByRole('button', {name: 'Disconnect'}).hasAttribute('disabled')).toBe(false);
    await user.click(confirm.getByRole('button', {name: 'Disconnect'}));

    expect(mocks.fetch).toHaveBeenCalledWith('DELETE', `${studioPath}/${channel.id}`);
    expect(await screen.findByText('Not connected')).toBeTruthy();
    expect(screen.getByText('Webhook inactive')).toBeTruthy();
  });

  it('shows the disconnect keyword with a copy button, and the pt-BR keyword is the TryPost one', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {value: {writeText}, configurable: true});
    render(<Settings />, {wrapper: swrWrapper});

    await user.click(await screen.findByRole('button', {name: 'Disconnect'}));
    const dialog = await screen.findByRole('dialog', {name: 'Disconnect Instagram?'});
    expect(within(dialog).getByText('disconnect')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', {name: 'Copy to clipboard'}));
    expect(writeText).toHaveBeenCalledWith('disconnect');
    expect(await within(dialog).findByRole('button', {name: 'Copied'})).toBeTruthy();
    expect((ptBR as Record<string, string>)['disconnect']).toBe('desconectar');
    expect((ptBR as Record<string, string>)['Copy to clipboard']).toBe('Copiar para a área de transferência');
  });

  it('shows and consumes an OAuth result only in the workspace identified by the callback', async () => {
    mocks.workspaceId = 'other';
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'connected'};
    const {rerender} = render(<Settings />, {wrapper: swrWrapper});

    await screen.findByText('No channels connected');
    expect(screen.queryByText('Instagram connected.')).toBeNull();
    expect(mocks.router.replace).not.toHaveBeenCalled();

    mocks.workspaceId = 'studio';
    rerender(<Settings />);
    expect(await screen.findByText('Instagram connected.')).toBeTruthy();
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledExactlyOnceWith('/settings?tab=social', undefined, {shallow: true}));
    await screen.findByText('@studio_ig');

    mocks.router.query = {tab: 'social'};
    mocks.workspaceId = 'other';
    rerender(<Settings />);
    expect(screen.queryByText('Instagram connected.')).toBeNull();
    expect(screen.queryByText('@studio_ig')).toBeNull();
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('GET', otherPath));
  });

  it.each([
    ['cancelled', 'Instagram connection cancelled.'],
    ['error', 'Could not connect Instagram. Try again.'],
  ])('shows a fixed notice for the %s callback', async (socialResult, message) => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult};
    render(<Settings />, {wrapper: swrWrapper});

    expect(await screen.findByText(message)).toBeTruthy();
    expect(mocks.router.replace).toHaveBeenCalledWith('/settings?tab=social', undefined, {shallow: true});
  });

  it('does not navigate or show the previous workspace after a late connect response', async () => {
    const user = userEvent.setup();
    let finish!: (value: unknown) => void;
    const response = new Promise(resolve => {finish = resolve;});
    const request = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation((method, path, body) => method === 'POST' ? response : request(method, path, body));
    const {rerender} = render(<Settings />, {wrapper: swrWrapper});
    await screen.findByText('@studio_ig');
    await user.click((await screen.findAllByRole('button', {name: 'Connect channel'}))[0]!);
    await user.click(screen.getByRole('button', {name: /Instagram Business, Creator or Personal/}));
    await user.click(screen.getByRole('button', {name: 'Connect to Instagram'}));

    mocks.workspaceId = 'other';
    rerender(<Settings />);
    expect(await screen.findByText('No channels connected')).toBeTruthy();
    await act(async () => finish({success: true, data: {url: new URL('#old', window.location.href).href}}));

    expect(window.location.hash).toBe('');
    expect(screen.queryByText('@studio_ig')).toBeNull();
  });

  it('renders Brazilian Portuguese labels, health and actions', async () => {
    vi.stubEnv('VITEST', '');
    localStorage.setItem('plunk.locale', 'pt-BR');
    vi.resetModules();
    try {
      const {SocialChannelsSettings} = await import('../SocialChannelsSettings');
      render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper: swrWrapper});

      expect(ptBR['Social channels']).toBe('Canais sociais');
      expect(screen.getByRole('button', {name: 'Conectar canal'})).toBeTruthy();
      const user = userEvent.setup();
      expect(await screen.findByText('Webhook pendente')).toBeTruthy();
      await user.click(screen.getByRole('button', {name: 'Conectar canal'}));
      await user.click(screen.getByRole('button', {name: /Instagram Business, Creator ou Pessoal/}));
      const dialog = within(screen.getByRole('dialog', {name: 'Como você quer conectar sua conta do Instagram?'}));
      expect(dialog.getByRole('button', {name: 'Conectar ao Instagram'})).toBeTruthy();
      expect(dialog.getByRole('button', {name: 'Conectar pelo Facebook'})).toBeTruthy();
      expect(dialog.getByText('(Empresa e Criador de conteúdo)')).toBeTruthy();
      expect(screen.getByText('Última verificação')).toBeTruthy();
    } finally {
      localStorage.removeItem('plunk.locale');
      vi.unstubAllEnvs();
    }
  });
});

it('offers Facebook Pages in the channel grid and starts their connection', async () => {
  mocks.fetch.mockImplementation(async (method, path) => {
    if (method === 'GET' && path.endsWith('/members')) return {success: true, data: [{userId: 'user', role: 'ADMIN'}]};
    if (method === 'GET' && path === studioPath) return {success: true, data: []};
    if (method === 'POST' && path === studioPath + '/facebook/connect') return {success: true, data: {url: new URL('#facebook-consent', window.location.href).href}};
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  render(<Settings />, {wrapper: swrWrapper});
  const user = userEvent.setup();
  await user.click((await screen.findAllByRole('button', {name: 'Connect channel'}))[0]!);
  await user.click(screen.getByRole('button', {name: /Facebook Page/}));
  expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/facebook/connect', {});
});

it('shows the Facebook Page selection and confirms through the Facebook endpoint', async () => {
  mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'select', socialPlatform: 'FACEBOOK', socialConnection: 'facebook-ticket'};
  const original = mocks.fetch.getMockImplementation()!;
  const endpoint = studioPath + '/facebook/connections/facebook-ticket';
  mocks.fetch.mockImplementation(async (method, path, body) => {
    if (path === endpoint && method === 'GET') return {success: true, data: {accountId: null, identities: [
      {id: 'page-1', displayName: 'Bakery Page', username: null, avatarUrl: null, locked: false},
    ]}};
    if (path === endpoint && method === 'POST') return {success: true};
    return original(method, path, body);
  });
  render(<Settings />, {wrapper: swrWrapper});
  const dialog = within(await screen.findByRole('dialog', {name: 'Connect your account'}));
  expect(dialog.getByText('Choose the Facebook Pages Plunk will publish to.')).toBeTruthy();
  expect(dialog.getByText('Bakery Page')).toBeTruthy();
  expect((dialog.getByRole('checkbox', {name: /Bakery Page/}) as HTMLInputElement).checked).toBe(true);
  await userEvent.setup().click(dialog.getByRole('button', {name: 'Finish connection'}));
  expect(mocks.fetch).toHaveBeenCalledWith('POST', endpoint, {identities: ['page-1']});
  expect(await screen.findByText('Facebook connected.')).toBeTruthy();
});

it('lets a Facebook user switch accounts and return to the same selection', async () => {
  const user = userEvent.setup();
  const retry = vi.fn();
  render(<InstagramConnectionFinish facebook method="UNIFIED" loading={false} result="select" expired={false} pending={false}
    offer={{method: 'UNIFIED', accountId: null, identities: [
      {id: 'page-1', username: null, displayName: 'Bakery Page', avatarUrl: null, locked: false},
    ]}} onClose={vi.fn()} onRetry={retry} onFinish={vi.fn()} />);
  await user.click(screen.getByRole('button', {name: 'Switch account'}));
  expect(screen.getByText(/Go to Facebook and switch to the account/)).toBeTruthy();
  await user.click(screen.getByRole('button', {name: 'Back'}));
  expect(screen.getByText('Bakery Page')).toBeTruthy();
  await user.click(screen.getByRole('button', {name: 'Switch account'}));
  await user.click(screen.getByRole('button', {name: 'Connect to Facebook'}));
  expect(retry).toHaveBeenCalledExactlyOnceWith(true);
});

it.each([
  ['cancelled', undefined, 'Connection cancelled'],
  ['error', 'no_pages', 'No Facebook Pages found.'],
  ['error', 'page_not_found', 'The Facebook Page you are reconnecting was not found.'],
] as const)('explains Facebook %s and allows retry: %s', async (result, failure, message) => {
  const retry = vi.fn();
  const close = vi.fn();
  render(<InstagramConnectionFinish facebook method="UNIFIED" loading={false} result={result} failure={failure}
    expired={false} pending={false} onClose={close} onRetry={retry} onFinish={vi.fn()} />);
  expect(screen.getByText(message)).toBeTruthy();
  await userEvent.setup().click(screen.getByRole('button', {name: 'Try again'}));
  expect(retry).toHaveBeenCalledOnce();
  await userEvent.setup().click(screen.getByRole('button', {name: 'Back'}));
  expect(close).toHaveBeenCalledOnce();
});

it('retries a failed Facebook reconnect for the original channel', async () => {
  mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'error', socialPlatform: 'FACEBOOK',
    socialAccount: 'facebook-page', socialFailure: 'page_not_found'};
  const original = mocks.fetch.getMockImplementation()!;
  mocks.fetch.mockImplementation(async (method, path, body) => {
    if (method === 'POST' && path === studioPath + '/facebook/connect') return {success: true, data: {url: new URL('#facebook-consent', window.location.href).href}};
    return original(method, path, body);
  });
  render(<Settings />, {wrapper: swrWrapper});
  const dialog = within(await screen.findByRole('dialog', {name: 'Could not connect'}));
  expect(dialog.getByText('The Facebook Page you are reconnecting was not found.')).toBeTruthy();
  await userEvent.setup().click(dialog.getByRole('button', {name: 'Try again'}));
  expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/facebook/connect', {accountId: 'facebook-page'});
});

it('identifies Facebook when confirming and completing a disconnection', async () => {
  channels = [{...channel, id: 'facebook-page', platform: 'FACEBOOK'}];
  const original = mocks.fetch.getMockImplementation()!;
  mocks.fetch.mockImplementation(async (method, path, body) => {
    if (method === 'DELETE' && path === `${studioPath}/facebook-page`) return {};
    return original(method, path, body);
  });
  render(<Settings />, {wrapper: swrWrapper});
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', {name: 'Disconnect'}));
  const dialog = await screen.findByRole('dialog', {name: 'Disconnect Facebook?'});
  await user.type(within(dialog).getByRole('textbox'), 'disconnect');
    await user.click(within(dialog).getByRole('button', {name: 'Disconnect'}));
  expect(await screen.findByText('Facebook disconnected.')).toBeTruthy();
});

describe('Facebook Page confirmation', () => {
  const pages = [
    {id: 'page-1', username: null, displayName: 'Bakery Page', avatarUrl: null, locked: false},
    {id: 'page-2', username: null, displayName: 'Cafe Page', avatarUrl: null, locked: false},
    {id: 'page-3', username: null, displayName: 'Florist Page', avatarUrl: null, locked: true},
  ];
  const renderFinish = (identities = pages, overrides: Partial<Parameters<typeof InstagramConnectionFinish>[0]> = {}) => {
    const props = {onClose: vi.fn(), onRetry: vi.fn(), onFinish: vi.fn()};
    render(<InstagramConnectionFinish facebook method="UNIFIED" loading={false} result="select" expired={false} pending={false}
      offer={{method: 'UNIFIED', accountId: null, identities}} {...props} {...overrides} />);
    return props;
  };

  it('lets the user pick some Pages, select all eligible ones, and finish with the picked ids', async () => {
    const user = userEvent.setup();
    const props = renderFinish();
    expect((screen.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole('checkbox', {name: /Cafe Page/}));
    expect(screen.getByText('1 selected')).toBeTruthy();
    await user.click(screen.getByRole('checkbox', {name: 'Select all accounts'}));
    expect(screen.getByText('2 selected')).toBeTruthy();
    await user.click(screen.getByRole('checkbox', {name: 'Select all accounts'}));
    expect(screen.getByText('0 selected')).toBeTruthy();
    await user.click(screen.getByRole('checkbox', {name: /Bakery Page/}));
    await user.click(screen.getByRole('button', {name: 'Finish connection'}));
    expect(props.onFinish).toHaveBeenCalledExactlyOnceWith(['page-1']);
  });

  it('keeps already connected Pages locked, uncounted and skipped by select all', async () => {
    const user = userEvent.setup();
    const props = renderFinish();
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.getByText('Florist Page')).toBeTruthy();
    expect(screen.queryByRole('checkbox', {name: /Florist Page/})).toBeNull();
    await user.click(screen.getByRole('checkbox', {name: 'Select all accounts'}));
    await user.click(screen.getByRole('button', {name: 'Finish connection'}));
    expect(props.onFinish).toHaveBeenCalledExactlyOnceWith(['page-1', 'page-2']);
  });

  it('locks the list and says so when every Page is already connected', () => {
    renderFinish(pages.map(page => ({...page, locked: true})));
    expect(screen.getByText('All your Facebook Pages are already connected.')).toBeTruthy();
    expect(screen.getAllByText('Connected')).toHaveLength(3);
    expect((screen.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('checkbox', {name: 'Select all accounts'}) as HTMLInputElement).disabled).toBe(true);
  });

  it('leaves without connecting when the dialog is closed', async () => {
    const props = renderFinish();
    await userEvent.setup().keyboard('{Escape}');
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onFinish).not.toHaveBeenCalled();
  });

  it('keeps finishing disabled and the dialog open while the connection is saved', async () => {
    const props = renderFinish([pages[0]!], {pending: true});
    expect((screen.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.setup().keyboard('{Escape}');
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('offers help with the guide, the docs and what to do when a Page is missing', async () => {
    renderFinish();
    await userEvent.setup().click(screen.getByRole('button', {name: /Need help/}));
    expect(screen.getByText(/Missing an account\?/)).toBeTruthy();
    expect(screen.getByText('Connecting your Instagram account').closest('a')?.getAttribute('href')).toBeTruthy();
    expect(screen.getByText('TryPost documentation').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it');
  });
});

describe('Threads profile channel', () => {
  const threadsChannel: SocialChannelDto = {
  ...posting,
    ...channel, id: 'threads-profile', platform: 'THREADS', platformUserId: '123456789', username: 'brand', displayName: 'Brand',
    avatarUrl: null, capabilities: {refresh: true, webhooks: false, publish: true, insights: true},
  };
  const consentUrl = () => new URL('#threads-consent', window.location.href).href;
  const mockThreads = (extra: (method: string, path: string, body?: unknown) => unknown = () => undefined) => {
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (method, path, body) => {
      const handled = extra(method, path, body);
      if (handled !== undefined) return handled;
      if (method === 'POST' && path === studioPath + '/threads/connect') return {success: true, data: {url: consentUrl()}};
      return original(method, path, body);
    });
  };
  const openGrid = async () => {
    const user = userEvent.setup();
    await user.click((await screen.findAllByRole('button', {name: 'Connect channel'}))[0]!);
    return user;
  };

  it('offers a Threads profile in the channel grid and starts its connection', async () => {
    channels = [];
    mockThreads();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: /Threads Profile/}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/threads/connect', {});
    await waitFor(() => expect(window.location.hash).toBe('#threads-consent'));
  });

  it('does not offer Threads when the install switched it off', async () => {
    channels = [];
    render(<StaticSettings workspaceId="studio" canManage threadsEnabled={false} />, {wrapper: swrWrapper});
    await openGrid();
    expect(screen.queryByRole('button', {name: /Threads/})).toBeNull();
    expect(screen.getByRole('button', {name: /Facebook Page/})).toBeTruthy();
  });

  it('the info button opens the Threads details and back returns to the grid', async () => {
    channels = [];
    mockThreads();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about Threads'}));
    expect(screen.getByText('Why Threads')).toBeTruthy();
    for (const reason of ['Reach a fast-growing community of more than 150 million people.', 'Build a community through real, two-way conversations.', 'Jump into news and trends as they happen.']) {
      expect(screen.getByText(reason)).toBeTruthy();
    }
    expect(screen.getByText(/your Instagram followers who are already there/)).toBeTruthy();
    expect(screen.getByText('Supported features')).toBeTruthy();
    for (const feature of ['Text', 'Images', 'Videos', 'Analytics']) expect(screen.getByText(feature)).toBeTruthy();
    expect(screen.getByText('Threads works well with')).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalledWith('POST', expect.stringContaining('/threads/connect'), expect.anything());
    await user.click(screen.getByRole('button', {name: 'Back'}));
    expect(screen.getByRole('button', {name: /Threads Profile/})).toBeTruthy();
  });

  it('connecting from the Threads details starts the same flow as the card and links its help', async () => {
    channels = [];
    mockThreads();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about Threads'}));
    await user.click(screen.getByRole('button', {name: /Help/}));
    expect(screen.getByText('Connecting your Threads account').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it/platforms/threads');
    expect(screen.getByText('TryPost documentation').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', {name: 'Connect Threads'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/threads/connect', {});
  });

  it('closing the network list from the Threads details does not ask for confirmation', async () => {
    channels = [];
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about Threads'}));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Instagram Connection in Progress')).toBeNull();
  });

  it('shows the Threads profile selection and confirms through the Threads endpoint', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'select', socialPlatform: 'THREADS', socialConnection: 'threads-ticket'};
    const endpoint = studioPath + '/threads/connections/threads-ticket';
    mockThreads((method, path) => {
      if (path === endpoint && method === 'GET') return {success: true, data: {accountId: null, identities: [
        {id: '123456789', displayName: 'Brand', username: 'brand', avatarUrl: null, locked: false},
      ]}};
      if (path === endpoint && method === 'POST') return {success: true};
      return undefined;
    });
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Connect your account'}));
    expect(dialog.getByText('Choose the Threads profile Plunk will publish to.')).toBeTruthy();
    expect(dialog.getByText('Profile')).toBeTruthy();
    expect(dialog.getByText('@brand')).toBeTruthy();
    expect((dialog.getByRole('checkbox', {name: /Brand/}) as HTMLInputElement).checked).toBe(true);
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Finish connection'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', endpoint, {identities: ['123456789']});
    expect(await screen.findByText('Threads connected.')).toBeTruthy();
    expect(mocks.router.replace).toHaveBeenCalledWith('/settings?tab=social', undefined, {shallow: true});
  });

  it('refreshes the selection when the Threads offer expired while finishing', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'select', socialPlatform: 'THREADS', socialConnection: 'threads-ticket'};
    const endpoint = studioPath + '/threads/connections/threads-ticket';
    let expired = false;
    mockThreads((method, path) => {
      if (path === endpoint && method === 'GET') {
        if (expired) throw Object.assign(new Error('gone'), {status: 404});
        return {success: true, data: {accountId: null, identities: [{id: '1', displayName: 'Brand', username: null, avatarUrl: null, locked: false}]}};
      }
      if (path === endpoint && method === 'POST') {
        expired = true;
        throw Object.assign(new Error('gone'), {status: 404});
      }
      return undefined;
    });
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Connect your account'}));
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Finish connection'}));
    expect(await screen.findByRole('dialog', {name: 'This connection expired'})).toBeTruthy();
  });

  it('lets a Threads user switch accounts and return to the same selection', async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    render(<InstagramConnectionFinish threads method="UNIFIED" loading={false} result="select" expired={false} pending={false}
      offer={{method: 'UNIFIED', accountId: null, identities: [{id: '1', username: 'brand', displayName: 'Brand', avatarUrl: null, locked: false}]}}
      onClose={vi.fn()} onRetry={retry} onFinish={vi.fn()} />);
    await user.click(screen.getByRole('button', {name: 'Switch account'}));
    expect(screen.getByText(/Go to Threads and switch to the account/)).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Back'}));
    expect(screen.getByText('Brand')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Switch account'}));
    await user.click(screen.getByRole('button', {name: 'Connect to Threads'}));
    expect(retry).toHaveBeenCalledExactlyOnceWith(true);
  });

  it.each([
    ['cancelled', undefined, 'Connection cancelled', 'Try again'],
    ['error', 'publish_permission_missing', 'Permission to publish on Threads is required. Connect again and allow it.', 'Try again'],
    ['error', 'wrong_account', 'That is a different account. Authorize the one you are reconnecting.', 'Try again'],
    ['error', 'error_connecting', 'Error connecting account. Please try again.', 'Try again'],
    ['error', undefined, 'Error connecting account. Please try again.', 'Try again'],
  ] as const)('explains Threads %s (%s) with a way back and a retry', async (result, failure, message, retryLabel) => {
    const retry = vi.fn();
    const close = vi.fn();
    render(<InstagramConnectionFinish threads method="UNIFIED" loading={false} result={result} failure={failure}
      expired={false} pending={false} onClose={close} onRetry={retry} onFinish={vi.fn()} />);
    expect(screen.getByText(message)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', {name: retryLabel}));
    expect(retry).toHaveBeenCalledOnce();
    await userEvent.setup().click(screen.getByRole('button', {name: 'Back'}));
    expect(close).toHaveBeenCalledOnce();
  });

  it('shows an expired Threads connection and lets the user start again', async () => {
    const retry = vi.fn();
    render(<InstagramConnectionFinish threads method="UNIFIED" loading={false} result="select" expired pending={false}
      onClose={vi.fn()} onRetry={retry} onFinish={vi.fn()} />);
    expect(screen.getByText('This connection expired')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', {name: 'Start again'}));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('retries a failed Threads reconnect for the original channel', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'error', socialPlatform: 'THREADS',
      socialAccount: 'threads-profile', socialFailure: 'wrong_account'};
    mockThreads();
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Could not connect'}));
    expect(dialog.getByText('That is a different account. Authorize the one you are reconnecting.')).toBeTruthy();
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Try again'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/threads/connect', {accountId: 'threads-profile'});
  });

  it('shows a cancelled Threads consent without connecting anything', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'cancelled', socialPlatform: 'THREADS'};
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByRole('dialog', {name: 'Connection cancelled'})).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalledWith('POST', expect.anything(), expect.anything());
  });

  it('lists a Threads profile with its health, profile link and a reconnect that keeps the card', async () => {
    channels = [{...threadsChannel, status: 'TOKEN_EXPIRED'}];
    mockThreads();
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByText('Brand')).toBeTruthy();
    expect(screen.getByText('Token expired')).toBeTruthy();
    expect(screen.getByText('Webhooks unavailable')).toBeTruthy();
    expect(screen.queryByText('Instagram automation')).toBeNull();
    expect(screen.getByRole('link', {name: 'View profile'}).getAttribute('href')).toBe('https://www.threads.net/@brand');
    await userEvent.setup().click(screen.getByRole('button', {name: 'Reconnect'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/threads/connect', {accountId: 'threads-profile'});
  });

  it('offers to refresh a connected Threads profile and finds it by network name', async () => {
    channels = [threadsChannel, channel];
    render(<Settings />, {wrapper: swrWrapper});
    await screen.findByText('Brand');
    expect(screen.getAllByRole('button', {name: 'Refresh connection'})).toHaveLength(2);
    await userEvent.setup().type(screen.getByRole('textbox', {name: 'Search by name, @username or network'}), 'threads');
    expect(screen.queryByText('Studio Instagram')).toBeNull();
    expect(screen.getByText('Brand')).toBeTruthy();
  });

  it('identifies Threads when confirming and completing a disconnection', async () => {
    channels = [threadsChannel];
    mockThreads((method, path) => method === 'DELETE' && path === `${studioPath}/threads-profile` ? {} : undefined);
    render(<Settings />, {wrapper: swrWrapper});
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', {name: 'Disconnect'}));
    const dialog = await screen.findByRole('dialog', {name: 'Disconnect Threads?'});
    expect(within(dialog).getByText('This workspace will no longer be connected to this Threads profile.')).toBeTruthy();
    await user.type(within(dialog).getByRole('textbox'), 'disconnect');
    await user.click(within(dialog).getByRole('button', {name: 'Disconnect'}));
    expect(await screen.findByText('Threads disconnected.')).toBeTruthy();
  });

  it('shows Threads in Brazilian Portuguese', async () => {
    vi.stubEnv('VITEST', '');
    localStorage.setItem('plunk.locale', 'pt-BR');
    vi.resetModules();
    try {
      channels = [];
      const {SocialChannelsSettings} = await import('../SocialChannelsSettings');
      render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper: swrWrapper});
      const user = userEvent.setup();
      await user.click((await screen.findAllByRole('button', {name: 'Conectar canal'}))[0]!);
      expect(screen.getByRole('button', {name: /Threads Perfil/})).toBeTruthy();
      await user.click(screen.getByRole('button', {name: 'Mais detalhes sobre o Threads'}));
      expect(screen.getByText('Por que o Threads')).toBeTruthy();
      expect(screen.getByText('Threads funciona bem com')).toBeTruthy();
      expect(screen.getByRole('button', {name: 'Conectar o Threads'})).toBeTruthy();
      for (const key of ['Threads connected.', 'Threads disconnected.', 'Disconnect Threads?', 'Could not connect Threads. Try again.',
        'Permission to publish on Threads is required. Connect again and allow it.', 'Choose the Threads profile Plunk will publish to.']) {
        expect(ptBR[key as keyof typeof ptBR], key).toBeTruthy();
      }
    } finally {
      localStorage.removeItem('plunk.locale');
      vi.unstubAllEnvs();
    }
  });
});

describe('Threads profile confirmation', () => {
  const profile = {id: '1', username: 'brand', displayName: 'Brand', avatarUrl: null, locked: false};
  const renderFinish = (identities = [profile], overrides: Partial<Parameters<typeof InstagramConnectionFinish>[0]> = {}) => {
    const props = {onClose: vi.fn(), onRetry: vi.fn(), onFinish: vi.fn()};
    render(<InstagramConnectionFinish threads method="UNIFIED" loading={false} result="select" expired={false} pending={false}
      offer={{method: 'UNIFIED', accountId: null, identities}} {...props} {...overrides} />);
    return props;
  };

  it('pre-checks the single profile and finishes with its id', async () => {
    const props = renderFinish();
    expect(screen.queryByRole('checkbox', {name: 'Select all accounts'})).toBeNull();
    expect((screen.getByRole('checkbox', {name: /Brand/}) as HTMLInputElement).checked).toBe(true);
    await userEvent.setup().click(screen.getByRole('button', {name: 'Finish connection'}));
    expect(props.onFinish).toHaveBeenCalledExactlyOnceWith(['1']);
  });

  it('locks an already connected profile and says so', () => {
    renderFinish([{...profile, locked: true}]);
    expect(screen.getByText('This Threads profile is already connected.')).toBeTruthy();
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.queryByRole('checkbox', {name: /Brand/})).toBeNull();
    expect((screen.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a reconnect offers only the card being reconnected, with no switch account', () => {
    renderFinish([profile], {offer: {method: 'UNIFIED', accountId: 'threads-profile', identities: [profile]}});
    expect(screen.queryByRole('button', {name: 'Switch account'})).toBeNull();
    expect(screen.getByText('Brand')).toBeTruthy();
  });

  it('leaves without connecting when the dialog is closed, and stays open while saving', async () => {
    const props = renderFinish();
    await userEvent.setup().keyboard('{Escape}');
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onFinish).not.toHaveBeenCalled();
    cleanup();
    const saving = renderFinish([profile], {pending: true});
    expect((screen.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.setup().keyboard('{Escape}');
    expect(saving.onClose).not.toHaveBeenCalled();
  });

  it('offers help with the Threads guide, the docs and what to do when the account is missing', async () => {
    renderFinish();
    await userEvent.setup().click(screen.getByRole('button', {name: /Need help/}));
    expect(screen.getByText(/Missing an account\?/)).toBeTruthy();
    expect(screen.getByText('Connecting your Threads account').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it/platforms/threads');
    expect(screen.getByText('TryPost documentation').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it');
  });
});

describe('TikTok account channel', () => {
  const tiktokChannel: SocialChannelDto = {
  ...posting,
    ...channel, id: 'tiktok-profile', platform: 'TIKTOK', platformUserId: '123456789', username: 'brand', displayName: 'Brand',
    avatarUrl: null, capabilities: {refresh: true, webhooks: false, publish: true, insights: true},
  };
  const consentUrl = () => new URL('#tiktok-consent', window.location.href).href;
  const mockTikTok = (extra: (method: string, path: string, body?: unknown) => unknown = () => undefined) => {
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (method, path, body) => {
      const handled = extra(method, path, body);
      if (handled !== undefined) return handled;
      if (method === 'POST' && path === studioPath + '/tiktok/connect') return {success: true, data: {url: consentUrl()}};
      return original(method, path, body);
    });
  };
  const openGrid = async () => {
    const user = userEvent.setup();
    await user.click((await screen.findAllByRole('button', {name: 'Connect channel'}))[0]!);
    return user;
  };

  it('offers a TikTok account in the channel grid and starts its connection', async () => {
    channels = [];
    mockTikTok();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: /TikTok Business or Personal/}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/tiktok/connect', {});
    await waitFor(() => expect(window.location.hash).toBe('#tiktok-consent'));
  });

  it('lists the networks alphabetically with TikTok after Threads', async () => {
    channels = [];
    mockTikTok();
    render(<Settings />, {wrapper: swrWrapper});
    await openGrid();
    const names = ['Facebook', 'Instagram', 'Threads', 'TikTok'].map(name =>
      screen.getByRole('button', {name: new RegExp(`^${name} `)}));
    for (const [index, button] of names.entries()) {
      if (index > 0) expect(names[index - 1]!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('does not offer TikTok when the install switched it off', async () => {
    channels = [];
    render(<StaticSettings workspaceId="studio" canManage tiktokEnabled={false} />, {wrapper: swrWrapper});
    await openGrid();
    expect(screen.queryByRole('button', {name: /TikTok/})).toBeNull();
    expect(screen.getByRole('button', {name: /Facebook Page/})).toBeTruthy();
  });

  it('the info button opens the TikTok details and back returns to the grid', async () => {
    channels = [];
    mockTikTok();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about TikTok'}));
    expect(screen.getByText('Why TikTok')).toBeTruthy();
    for (const reason of ['Get in front of 1 billion active users.', 'Ride an average engagement rate of 6.92%.', 'Create for an audience that spends about 52 minutes a day in the app.']) {
      expect(screen.getByText(reason)).toBeTruthy();
    }
    expect(screen.getByText(/most downloaded app in the world in 2020/)).toBeTruthy();
    expect(screen.getByText('Supported features')).toBeTruthy();
    for (const feature of ['Images', 'Videos', 'Analytics']) expect(screen.getByText(feature)).toBeTruthy();
    expect(screen.getByText('TikTok works well with')).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalledWith('POST', expect.stringContaining('/tiktok/connect'), expect.anything());
    await user.click(screen.getByRole('button', {name: 'Back'}));
    expect(screen.getByRole('button', {name: /TikTok Business or Personal/})).toBeTruthy();
  });

  it('connecting from the TikTok details starts the same flow as the card and links its help', async () => {
    channels = [];
    mockTikTok();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about TikTok'}));
    await user.click(screen.getByRole('button', {name: /Help/}));
    expect(screen.getByText('Connecting your TikTok account').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it/platforms/tiktok');
    expect(screen.getByText('TryPost documentation').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', {name: 'Connect TikTok'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/tiktok/connect', {});
  });

  it('closing the network list from the TikTok details does not ask for confirmation', async () => {
    channels = [];
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about TikTok'}));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Instagram Connection in Progress')).toBeNull();
  });

  it('shows the TikTok account selection and confirms through the TikTok endpoint', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'select', socialPlatform: 'TIKTOK', socialConnection: 'tiktok-ticket'};
    const endpoint = studioPath + '/tiktok/connections/tiktok-ticket';
    mockTikTok((method, path) => {
      if (path === endpoint && method === 'GET') return {success: true, data: {accountId: null, identities: [
        {id: '123456789', displayName: 'Brand', username: 'brand', avatarUrl: null, locked: false},
      ]}};
      if (path === endpoint && method === 'POST') return {success: true};
      return undefined;
    });
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Connect your account'}));
    expect(dialog.getByText('Choose the TikTok account Plunk will publish to.')).toBeTruthy();
    expect(dialog.getByText('Profile')).toBeTruthy();
    expect(dialog.getByText('@brand')).toBeTruthy();
    expect((dialog.getByRole('checkbox', {name: /Brand/}) as HTMLInputElement).checked).toBe(true);
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Finish connection'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', endpoint, {identities: ['123456789']});
    expect(await screen.findByText('TikTok connected.')).toBeTruthy();
    expect(mocks.router.replace).toHaveBeenCalledWith('/settings?tab=social', undefined, {shallow: true});
  });

  it('refreshes the selection when the TikTok offer expired while finishing', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'select', socialPlatform: 'TIKTOK', socialConnection: 'tiktok-ticket'};
    const endpoint = studioPath + '/tiktok/connections/tiktok-ticket';
    let expired = false;
    mockTikTok((method, path) => {
      if (path === endpoint && method === 'GET') {
        if (expired) throw Object.assign(new Error('gone'), {status: 404});
        return {success: true, data: {accountId: null, identities: [{id: '1', displayName: 'Brand', username: null, avatarUrl: null, locked: false}]}};
      }
      if (path === endpoint && method === 'POST') {
        expired = true;
        throw Object.assign(new Error('gone'), {status: 404});
      }
      return undefined;
    });
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Connect your account'}));
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Finish connection'}));
    expect(await screen.findByRole('dialog', {name: 'This connection expired'})).toBeTruthy();
  });

  it('lets a TikTok user switch accounts and return to the same selection', async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    render(<InstagramConnectionFinish tiktok method="UNIFIED" loading={false} result="select" expired={false} pending={false}
      offer={{method: 'UNIFIED', accountId: null, identities: [{id: '1', username: 'brand', displayName: 'Brand', avatarUrl: null, locked: false}]}}
      onClose={vi.fn()} onRetry={retry} onFinish={vi.fn()} />);
    await user.click(screen.getByRole('button', {name: 'Switch account'}));
    expect(screen.getByText(/Go to TikTok and switch to the account/)).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Back'}));
    expect(screen.getByText('Brand')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Switch account'}));
    await user.click(screen.getByRole('button', {name: 'Connect to TikTok'}));
    expect(retry).toHaveBeenCalledExactlyOnceWith(true);
  });

  it.each([
    ['cancelled', undefined, 'Connection cancelled', 'Try again'],
    ['error', 'publish_permission_missing', 'Permission to publish on TikTok is required. Connect again and allow it.', 'Try again'],
    ['error', 'wrong_account', 'That is a different account. Authorize the one you are reconnecting.', 'Try again'],
    ['error', 'error_connecting', 'Error connecting account. Please try again.', 'Try again'],
    ['error', undefined, 'Error connecting account. Please try again.', 'Try again'],
  ] as const)('explains TikTok %s (%s) with a way back and a retry', async (result, failure, message, retryLabel) => {
    const retry = vi.fn();
    const close = vi.fn();
    render(<InstagramConnectionFinish tiktok method="UNIFIED" loading={false} result={result} failure={failure}
      expired={false} pending={false} onClose={close} onRetry={retry} onFinish={vi.fn()} />);
    expect(screen.getByText(message)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', {name: retryLabel}));
    expect(retry).toHaveBeenCalledOnce();
    await userEvent.setup().click(screen.getByRole('button', {name: 'Back'}));
    expect(close).toHaveBeenCalledOnce();
  });

  it('shows an expired TikTok connection and lets the user start again', async () => {
    const retry = vi.fn();
    render(<InstagramConnectionFinish tiktok method="UNIFIED" loading={false} result="select" expired pending={false}
      onClose={vi.fn()} onRetry={retry} onFinish={vi.fn()} />);
    expect(screen.getByText('This connection expired')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', {name: 'Start again'}));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('retries a failed TikTok reconnect for the original channel', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'error', socialPlatform: 'TIKTOK',
      socialAccount: 'tiktok-profile', socialFailure: 'wrong_account'};
    mockTikTok();
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Could not connect'}));
    expect(dialog.getByText('That is a different account. Authorize the one you are reconnecting.')).toBeTruthy();
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Try again'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/tiktok/connect', {accountId: 'tiktok-profile'});
  });

  it('shows a cancelled TikTok consent without connecting anything', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'cancelled', socialPlatform: 'TIKTOK'};
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByRole('dialog', {name: 'Connection cancelled'})).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalledWith('POST', expect.anything(), expect.anything());
  });

  it('lists a TikTok account with its health, profile link and a reconnect that keeps the card', async () => {
    channels = [{...tiktokChannel, status: 'TOKEN_EXPIRED'}];
    mockTikTok();
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByText('Brand')).toBeTruthy();
    expect(screen.getByText('Token expired')).toBeTruthy();
    expect(screen.getByText('Webhooks unavailable')).toBeTruthy();
    expect(screen.queryByText('Instagram automation')).toBeNull();
    expect(screen.getByRole('link', {name: 'View profile'}).getAttribute('href')).toBe('https://www.tiktok.com/@brand');
    await userEvent.setup().click(screen.getByRole('button', {name: 'Reconnect'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/tiktok/connect', {accountId: 'tiktok-profile'});
  });

  it('offers to refresh a connected TikTok account and finds it by network name', async () => {
    channels = [tiktokChannel, channel];
    render(<Settings />, {wrapper: swrWrapper});
    await screen.findByText('Brand');
    expect(screen.getAllByRole('button', {name: 'Refresh connection'})).toHaveLength(2);
    await userEvent.setup().type(screen.getByRole('textbox', {name: 'Search by name, @username or network'}), 'tiktok');
    expect(screen.queryByText('Studio Instagram')).toBeNull();
    expect(screen.getByText('Brand')).toBeTruthy();
  });

  it('identifies TikTok when confirming and completing a disconnection', async () => {
    channels = [tiktokChannel];
    mockTikTok((method, path) => method === 'DELETE' && path === `${studioPath}/tiktok-profile` ? {} : undefined);
    render(<Settings />, {wrapper: swrWrapper});
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', {name: 'Disconnect'}));
    const dialog = await screen.findByRole('dialog', {name: 'Disconnect TikTok?'});
    expect(within(dialog).getByText('This workspace will no longer be connected to this TikTok account.')).toBeTruthy();
    await user.type(within(dialog).getByRole('textbox'), 'disconnect');
    await user.click(within(dialog).getByRole('button', {name: 'Disconnect'}));
    expect(await screen.findByText('TikTok disconnected.')).toBeTruthy();
  });

  it('shows TikTok in Brazilian Portuguese', async () => {
    vi.stubEnv('VITEST', '');
    localStorage.setItem('plunk.locale', 'pt-BR');
    vi.resetModules();
    try {
      channels = [];
      const {SocialChannelsSettings} = await import('../SocialChannelsSettings');
      render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper: swrWrapper});
      const user = userEvent.setup();
      await user.click((await screen.findAllByRole('button', {name: 'Conectar canal'}))[0]!);
      expect(screen.getByRole('button', {name: /TikTok Business ou Pessoal/})).toBeTruthy();
      await user.click(screen.getByRole('button', {name: 'Mais detalhes sobre o TikTok'}));
      expect(screen.getByText('Por que o TikTok')).toBeTruthy();
      expect(screen.getByText('TikTok funciona bem com')).toBeTruthy();
      expect(screen.getByRole('button', {name: 'Conectar o TikTok'})).toBeTruthy();
      for (const key of ['TikTok connected.', 'TikTok disconnected.', 'Disconnect TikTok?', 'Could not connect TikTok. Try again.',
        'Permission to publish on TikTok is required. Connect again and allow it.', 'Choose the TikTok account Plunk will publish to.']) {
        expect(ptBR[key as keyof typeof ptBR], key).toBeTruthy();
      }
    } finally {
      localStorage.removeItem('plunk.locale');
      vi.unstubAllEnvs();
    }
  });
});

describe('TikTok account confirmation', () => {
  const profile = {id: '1', username: 'brand', displayName: 'Brand', avatarUrl: null, locked: false};
  const renderFinish = (identities = [profile], overrides: Partial<Parameters<typeof InstagramConnectionFinish>[0]> = {}) => {
    const props = {onClose: vi.fn(), onRetry: vi.fn(), onFinish: vi.fn()};
    render(<InstagramConnectionFinish tiktok method="UNIFIED" loading={false} result="select" expired={false} pending={false}
      offer={{method: 'UNIFIED', accountId: null, identities}} {...props} {...overrides} />);
    return props;
  };

  it('pre-checks the single account and finishes with its id', async () => {
    const props = renderFinish();
    expect(screen.queryByRole('checkbox', {name: 'Select all accounts'})).toBeNull();
    expect((screen.getByRole('checkbox', {name: /Brand/}) as HTMLInputElement).checked).toBe(true);
    await userEvent.setup().click(screen.getByRole('button', {name: 'Finish connection'}));
    expect(props.onFinish).toHaveBeenCalledExactlyOnceWith(['1']);
  });

  it('locks an already connected account and says so', () => {
    renderFinish([{...profile, locked: true}]);
    expect(screen.getByText('This TikTok account is already connected.')).toBeTruthy();
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.queryByRole('checkbox', {name: /Brand/})).toBeNull();
    expect((screen.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a reconnect offers only the card being reconnected, with no switch account', () => {
    renderFinish([profile], {offer: {method: 'UNIFIED', accountId: 'tiktok-profile', identities: [profile]}});
    expect(screen.queryByRole('button', {name: 'Switch account'})).toBeNull();
    expect(screen.getByText('Brand')).toBeTruthy();
  });

  it('leaves without connecting when the dialog is closed, and stays open while saving', async () => {
    const props = renderFinish();
    await userEvent.setup().keyboard('{Escape}');
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onFinish).not.toHaveBeenCalled();
    cleanup();
    const saving = renderFinish([profile], {pending: true});
    expect((screen.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.setup().keyboard('{Escape}');
    expect(saving.onClose).not.toHaveBeenCalled();
  });

  it('offers help with the TikTok guide, the docs and what to do when the account is missing', async () => {
    renderFinish();
    await userEvent.setup().click(screen.getByRole('button', {name: /Need help/}));
    expect(screen.getByText(/Missing an account\?/)).toBeTruthy();
    expect(screen.getByText('Connecting your TikTok account').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it/platforms/tiktok');
    expect(screen.getByText('TryPost documentation').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it');
  });
});

describe('YouTube channel', () => {
  const youtubeChannel: SocialChannelDto = {
  ...posting,
    ...channel, id: 'youtube-channel', platform: 'YOUTUBE', platformUserId: 'UC_brand', username: 'brand', displayName: 'Brand Channel',
    avatarUrl: null, capabilities: {refresh: true, webhooks: false, publish: true, insights: true},
  };
  const consentUrl = () => new URL('#youtube-consent', window.location.href).href;
  const mockYouTube = (extra: (method: string, path: string, body?: unknown) => unknown = () => undefined) => {
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (method, path, body) => {
      const handled = extra(method, path, body);
      if (handled !== undefined) return handled;
      if (method === 'POST' && path === studioPath + '/youtube/connect') return {success: true, data: {url: consentUrl()}};
      return original(method, path, body);
    });
  };
  const openGrid = async () => {
    const user = userEvent.setup();
    await user.click((await screen.findAllByRole('button', {name: 'Connect channel'}))[0]!);
    return user;
  };

  it('the connect button opens the grid with a YouTube channel that starts its connection', async () => {
    channels = [];
    mockYouTube();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: /YouTube Channel/}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/youtube/connect', {});
    await waitFor(() => expect(window.location.hash).toBe('#youtube-consent'));
  });

  it('lists the networks alphabetically with YouTube last', async () => {
    channels = [];
    mockYouTube();
    render(<Settings />, {wrapper: swrWrapper});
    await openGrid();
    const names = ['Facebook', 'Instagram', 'Threads', 'TikTok', 'YouTube'].map(name =>
      screen.getByRole('button', {name: new RegExp(`^${name} `)}));
    for (const [index, button] of names.entries()) {
      if (index > 0) expect(names[index - 1]!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('does not offer YouTube when the install switched it off', async () => {
    channels = [];
    render(<StaticSettings workspaceId="studio" canManage youtubeEnabled={false} />, {wrapper: swrWrapper});
    await openGrid();
    expect(screen.queryByRole('button', {name: /YouTube/})).toBeNull();
    expect(screen.getByRole('button', {name: /Facebook Page/})).toBeTruthy();
  });

  it('the info button opens the YouTube details and back returns to the grid', async () => {
    channels = [];
    mockYouTube();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about YouTube'}));
    expect(screen.getByText('Why YouTube')).toBeTruthy();
    for (const reason of ['Reach an audience of 2 billion people.', 'Get found on the world’s second-largest search engine.', 'Tap into more than a billion hours of video watched every day.']) {
      expect(screen.getByText(reason)).toBeTruthy();
    }
    expect(screen.getByText(/Shorts are vertical videos of up to three minutes/)).toBeTruthy();
    for (const feature of ['Videos', 'Analytics']) expect(screen.getByText(feature)).toBeTruthy();
    expect(screen.getByText('YouTube works well with')).toBeTruthy();
    for (const sibling of ['TikTok', 'Instagram', 'Facebook']) {
      expect(within(screen.getByText('YouTube works well with').closest('section')!).getByText(sibling)).toBeTruthy();
    }
    expect(mocks.fetch).not.toHaveBeenCalledWith('POST', expect.stringContaining('/youtube/connect'), expect.anything());
    await user.click(screen.getByRole('button', {name: 'Back'}));
    expect(screen.getByRole('button', {name: /YouTube Channel/})).toBeTruthy();
  });

  it('suggests only the networks the install offers', async () => {
    channels = [];
    render(<StaticSettings workspaceId="studio" canManage tiktokEnabled={false} facebookEnabled={false} />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about YouTube'}));
    const section = within(screen.getByText('YouTube works well with').closest('section')!);
    expect(section.getByText('Instagram')).toBeTruthy();
    expect(section.queryByText('TikTok')).toBeNull();
    expect(section.queryByText('Facebook')).toBeNull();
  });

  it('connecting from the YouTube details starts the same flow as the card and links its help', async () => {
    channels = [];
    mockYouTube();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about YouTube'}));
    await user.click(screen.getByRole('button', {name: /Help/}));
    expect(screen.getByText('Connecting your YouTube account').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it/platforms/youtube');
    expect(screen.getByText('YouTube media requirements').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it/knowledge-base/media#youtube');
    expect(screen.getByText('TryPost documentation').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', {name: 'Connect YouTube'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/youtube/connect', {});
  });

  it('closing the network list from the YouTube details does not ask for confirmation', async () => {
    channels = [];
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about YouTube'}));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Instagram Connection in Progress')).toBeNull();
  });

  it('shows every channel Google returned and confirms the ones picked through the YouTube endpoint', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'select', socialPlatform: 'YOUTUBE', socialConnection: 'youtube-ticket'};
    const endpoint = studioPath + '/youtube/connections/youtube-ticket';
    mockYouTube((method, path) => {
      if (path === endpoint && method === 'GET') return {success: true, data: {accountId: null, identities: [
        {id: 'UC_one', displayName: 'First Channel', username: 'first', avatarUrl: null, locked: false},
        {id: 'UC_two', displayName: 'Second Channel', username: 'second', avatarUrl: null, locked: false},
        {id: 'UC_three', displayName: 'Third Channel', username: 'third', avatarUrl: null, locked: true},
      ]}};
      if (path === endpoint && method === 'POST') return {success: true};
      return undefined;
    });
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Select accounts'}));
    expect(dialog.getByText('Choose the YouTube channels Plunk will publish to.')).toBeTruthy();
    expect(dialog.getAllByText('Channel')).toHaveLength(3);
    expect(dialog.getByText('Connected')).toBeTruthy();
    const user = userEvent.setup();
    expect((dialog.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
    await user.click(dialog.getByRole('checkbox', {name: /Second Channel/}));
    await user.click(dialog.getByRole('button', {name: 'Finish connection'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', endpoint, {identities: ['UC_two']});
    expect(await screen.findByText('YouTube connected.')).toBeTruthy();
    expect(mocks.router.replace).toHaveBeenCalledWith('/settings?tab=social', undefined, {shallow: true});
  });

  it('refreshes the selection when the YouTube offer expired while finishing', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'select', socialPlatform: 'YOUTUBE', socialConnection: 'youtube-ticket'};
    const endpoint = studioPath + '/youtube/connections/youtube-ticket';
    let expired = false;
    mockYouTube((method, path) => {
      if (path === endpoint && method === 'GET') {
        if (expired) throw Object.assign(new Error('gone'), {status: 404});
        return {success: true, data: {accountId: null, identities: [{id: '1', displayName: 'Brand', username: null, avatarUrl: null, locked: false}]}};
      }
      if (path === endpoint && method === 'POST') {
        expired = true;
        throw Object.assign(new Error('gone'), {status: 404});
      }
      return undefined;
    });
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Connect your account'}));
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Finish connection'}));
    expect(await screen.findByRole('dialog', {name: 'This connection expired'})).toBeTruthy();
  });

  it('lets a YouTube user switch accounts and return to the same selection', async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    render(<InstagramConnectionFinish youtube method="UNIFIED" loading={false} result="select" expired={false} pending={false}
      offer={{method: 'UNIFIED', accountId: null, identities: [{id: '1', username: 'brand', displayName: 'Brand', avatarUrl: null, locked: false}]}}
      onClose={vi.fn()} onRetry={retry} onFinish={vi.fn()} />);
    await user.click(screen.getByRole('button', {name: 'Switch account'}));
    expect(screen.getByText(/Go to YouTube and switch to the account/)).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Back'}));
    expect(screen.getByText('Brand')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Switch account'}));
    await user.click(screen.getByRole('button', {name: 'Connect to YouTube'}));
    expect(retry).toHaveBeenCalledExactlyOnceWith(true);
  });

  it.each([
    ['cancelled', undefined, 'Connection cancelled'],
    ['error', 'publish_permission_missing', 'Permission to publish on YouTube is required. Connect again and allow it.'],
    ['error', 'no_youtube_channels', 'No YouTube channels found. Please create a channel first.'],
    ['error', 'channel_not_found', 'The YouTube channel you are reconnecting was not found.'],
    ['error', 'error_connecting', 'Error connecting account. Please try again.'],
    ['error', undefined, 'Error connecting account. Please try again.'],
  ] as const)('explains YouTube %s (%s) with a way back and a retry', async (result, failure, message) => {
    const retry = vi.fn();
    const close = vi.fn();
    render(<InstagramConnectionFinish youtube method="UNIFIED" loading={false} result={result} failure={failure}
      expired={false} pending={false} onClose={close} onRetry={retry} onFinish={vi.fn()} />);
    expect(screen.getByText(message)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', {name: 'Try again'}));
    expect(retry).toHaveBeenCalledOnce();
    await userEvent.setup().click(screen.getByRole('button', {name: 'Back'}));
    expect(close).toHaveBeenCalledOnce();
  });

  it('shows an expired YouTube connection and lets the user start again', async () => {
    const retry = vi.fn();
    render(<InstagramConnectionFinish youtube method="UNIFIED" loading={false} result="select" expired pending={false}
      onClose={vi.fn()} onRetry={retry} onFinish={vi.fn()} />);
    expect(screen.getByText('This connection expired')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', {name: 'Start again'}));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('retries a failed YouTube reconnect for the original channel', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'error', socialPlatform: 'YOUTUBE',
      socialAccount: 'youtube-channel', socialFailure: 'channel_not_found'};
    mockYouTube();
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Could not connect'}));
    expect(dialog.getByText('The YouTube channel you are reconnecting was not found.')).toBeTruthy();
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Try again'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/youtube/connect', {accountId: 'youtube-channel'});
  });

  it('shows a cancelled YouTube consent without connecting anything', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'cancelled', socialPlatform: 'YOUTUBE'};
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByRole('dialog', {name: 'Connection cancelled'})).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalledWith('POST', expect.anything(), expect.anything());
  });

  it('lists a YouTube channel with its health, profile link and a reconnect that keeps the card', async () => {
    channels = [{...youtubeChannel, status: 'TOKEN_EXPIRED'}];
    mockYouTube();
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByText('Brand Channel')).toBeTruthy();
    expect(screen.getByText('Token expired')).toBeTruthy();
    expect(screen.getByText('Webhooks unavailable')).toBeTruthy();
    expect(screen.queryByText('Instagram automation')).toBeNull();
    expect(screen.getByRole('link', {name: 'View profile'}).getAttribute('href')).toBe('https://www.youtube.com/@brand');
    await userEvent.setup().click(screen.getByRole('button', {name: 'Reconnect'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/youtube/connect', {accountId: 'youtube-channel'});
  });

  it('links a channel without a custom url by its id', async () => {
    channels = [{...youtubeChannel, username: 'UC_brand'}];
    render(<Settings />, {wrapper: swrWrapper});
    await screen.findByText('Brand Channel');
    expect(screen.getByRole('link', {name: 'View profile'}).getAttribute('href')).toBe('https://www.youtube.com/channel/UC_brand');
  });

  it('offers to refresh a connected YouTube channel and finds it by network name', async () => {
    channels = [youtubeChannel, channel];
    render(<Settings />, {wrapper: swrWrapper});
    await screen.findByText('Brand Channel');
    expect(screen.getAllByRole('button', {name: 'Refresh connection'})).toHaveLength(2);
    await userEvent.setup().type(screen.getByRole('textbox', {name: 'Search by name, @username or network'}), 'youtube');
    expect(screen.queryByText('Studio Instagram')).toBeNull();
    expect(screen.getByText('Brand Channel')).toBeTruthy();
  });

  it('identifies YouTube when confirming and completing a disconnection', async () => {
    channels = [youtubeChannel];
    mockYouTube((method, path) => method === 'DELETE' && path === `${studioPath}/youtube-channel` ? {} : undefined);
    render(<Settings />, {wrapper: swrWrapper});
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', {name: 'Disconnect'}));
    const dialog = await screen.findByRole('dialog', {name: 'Disconnect YouTube?'});
    expect(within(dialog).getByText('This workspace will no longer be connected to this YouTube channel.')).toBeTruthy();
    await user.type(within(dialog).getByRole('textbox'), 'disconnect');
    await user.click(within(dialog).getByRole('button', {name: 'Disconnect'}));
    expect(await screen.findByText('YouTube disconnected.')).toBeTruthy();
  });

  it('shows YouTube in Brazilian Portuguese', async () => {
    vi.stubEnv('VITEST', '');
    localStorage.setItem('plunk.locale', 'pt-BR');
    vi.resetModules();
    try {
      channels = [];
      const {SocialChannelsSettings} = await import('../SocialChannelsSettings');
      render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper: swrWrapper});
      const user = userEvent.setup();
      await user.click((await screen.findAllByRole('button', {name: 'Conectar canal'}))[0]!);
      expect(screen.getByRole('button', {name: /YouTube Canal/})).toBeTruthy();
      await user.click(screen.getByRole('button', {name: 'Mais detalhes sobre o YouTube'}));
      expect(screen.getByText('Por que o YouTube')).toBeTruthy();
      expect(screen.getByText('YouTube funciona bem com')).toBeTruthy();
      expect(screen.getByRole('button', {name: 'Conectar o YouTube'})).toBeTruthy();
      for (const key of ['YouTube connected.', 'YouTube disconnected.', 'Disconnect YouTube?', 'Could not connect YouTube. Try again.',
        'Permission to publish on YouTube is required. Connect again and allow it.', 'Choose the YouTube channels Plunk will publish to.',
        'No YouTube channels found. Please create a channel first.', 'The YouTube channel you are reconnecting was not found.',
        'All your YouTube channels are already connected.', 'This workspace will no longer be connected to this YouTube channel.']) {
        expect(ptBR[key as keyof typeof ptBR], key).toBeTruthy();
      }
    } finally {
      localStorage.removeItem('plunk.locale');
      vi.unstubAllEnvs();
    }
  });
});

describe('YouTube channel confirmation', () => {
  const first = {id: 'UC_one', username: 'first', displayName: 'First Channel', avatarUrl: null, locked: false};
  const second = {id: 'UC_two', username: 'second', displayName: 'Second Channel', avatarUrl: null, locked: false};
  const renderFinish = (identities = [first], overrides: Partial<Parameters<typeof InstagramConnectionFinish>[0]> = {}) => {
    const props = {onClose: vi.fn(), onRetry: vi.fn(), onFinish: vi.fn()};
    render(<InstagramConnectionFinish youtube method="UNIFIED" loading={false} result="select" expired={false} pending={false}
      offer={{method: 'UNIFIED', accountId: null, identities}} {...props} {...overrides} />);
    return props;
  };

  it('pre-checks a single channel and finishes with its id', async () => {
    const props = renderFinish();
    expect(screen.queryByRole('checkbox', {name: 'Select all accounts'})).toBeNull();
    expect((screen.getByRole('checkbox', {name: /First Channel/}) as HTMLInputElement).checked).toBe(true);
    await userEvent.setup().click(screen.getByRole('button', {name: 'Finish connection'}));
    expect(props.onFinish).toHaveBeenCalledExactlyOnceWith(['UC_one']);
  });

  it('starts several channels unchecked and lets the user select all of them', async () => {
    const props = renderFinish([first, second]);
    const user = userEvent.setup();
    expect((screen.getByRole('checkbox', {name: /First Channel/}) as HTMLInputElement).checked).toBe(false);
    await user.click(screen.getByRole('checkbox', {name: 'Select all accounts'}));
    expect(screen.getByText('2 selected')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Finish connection'}));
    expect(props.onFinish).toHaveBeenCalledExactlyOnceWith(['UC_one', 'UC_two']);
  });

  it('locks an already connected channel and says so', () => {
    renderFinish([{...first, locked: true}]);
    expect(screen.getByText('All your YouTube channels are already connected.')).toBeTruthy();
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.queryByRole('checkbox', {name: /First Channel/})).toBeNull();
    expect((screen.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a reconnect offers only the card being reconnected, with no switch account', () => {
    renderFinish([first], {offer: {method: 'UNIFIED', accountId: 'youtube-channel', identities: [first]}});
    expect(screen.queryByRole('button', {name: 'Switch account'})).toBeNull();
    expect(screen.getByText('First Channel')).toBeTruthy();
  });

  it('leaves without connecting when the dialog is closed, and stays open while saving', async () => {
    const props = renderFinish();
    await userEvent.setup().keyboard('{Escape}');
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onFinish).not.toHaveBeenCalled();
    cleanup();
    const saving = renderFinish([first], {pending: true});
    expect((screen.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.setup().keyboard('{Escape}');
    expect(saving.onClose).not.toHaveBeenCalled();
  });

  it('offers help with the YouTube guide, the docs and what to do when the channel is missing', async () => {
    renderFinish();
    await userEvent.setup().click(screen.getByRole('button', {name: /Need help/}));
    expect(screen.getByText(/Missing an account\?/)).toBeTruthy();
    expect(screen.getByText('Connecting your YouTube account').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it/platforms/youtube');
    expect(screen.getByText('TryPost documentation').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it');
  });
});

describe('Pinterest profile channel', () => {
  const pinterestChannel: SocialChannelDto = {
  ...posting,
    ...channel, id: 'pinterest-profile', platform: 'PINTEREST', platformUserId: '123456789', username: 'brand', displayName: 'Brand',
    avatarUrl: null, capabilities: {refresh: true, webhooks: false, publish: true, insights: true},
  };
  const consentUrl = () => new URL('#pinterest-consent', window.location.href).href;
  const mockPinterest = (extra: (method: string, path: string, body?: unknown) => unknown = () => undefined) => {
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (method, path, body) => {
      const handled = extra(method, path, body);
      if (handled !== undefined) return handled;
      if (method === 'POST' && path === studioPath + '/pinterest/connect') return {success: true, data: {url: consentUrl()}};
      return original(method, path, body);
    });
  };
  const openGrid = async () => {
    const user = userEvent.setup();
    await user.click((await screen.findAllByRole('button', {name: 'Connect channel'}))[0]!);
    return user;
  };

  it('offers a Pinterest account in the channel grid and starts its connection', async () => {
    channels = [];
    mockPinterest();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: /Pinterest Profile/}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/pinterest/connect', {});
    await waitFor(() => expect(window.location.hash).toBe('#pinterest-consent'));
  });

  it('lists the networks alphabetically with Pinterest between Instagram and Threads', async () => {
    channels = [];
    mockPinterest();
    render(<Settings />, {wrapper: swrWrapper});
    await openGrid();
    const names = ['Facebook', 'Instagram', 'Pinterest', 'Threads', 'TikTok'].map(name =>
      screen.getByRole('button', {name: new RegExp(`^${name} `)}));
    for (const [index, button] of names.entries()) {
      if (index > 0) expect(names[index - 1]!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('does not offer Pinterest when the install switched it off', async () => {
    channels = [];
    render(<StaticSettings workspaceId="studio" canManage pinterestEnabled={false} />, {wrapper: swrWrapper});
    await openGrid();
    expect(screen.queryByRole('button', {name: /Pinterest/})).toBeNull();
    expect(screen.getByRole('button', {name: /Facebook Page/})).toBeTruthy();
  });

  it('the info button opens the Pinterest details and back returns to the grid', async () => {
    channels = [];
    mockPinterest();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about Pinterest'}));
    expect(screen.getByText('Why Pinterest')).toBeTruthy();
    for (const reason of ['Inspire and get discovered by 482 million active users.', 'Drive high-quality referral traffic straight to your site.', 'Reach people who are actively planning what to buy.']) {
      expect(screen.getByText(reason)).toBeTruthy();
    }
    expect(screen.getByText(/80% of weekly Pinners have discovered a new brand/)).toBeTruthy();
    expect(screen.getByText('Supported features')).toBeTruthy();
    for (const feature of ['Images', 'Videos', 'Analytics']) expect(screen.getByText(feature)).toBeTruthy();
    expect(screen.getByText('Pinterest works well with')).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalledWith('POST', expect.stringContaining('/pinterest/connect'), expect.anything());
    await user.click(screen.getByRole('button', {name: 'Back'}));
    expect(screen.getByRole('button', {name: /Pinterest Profile/})).toBeTruthy();
  });

  it('connecting from the Pinterest details starts the same flow as the card and links its help', async () => {
    channels = [];
    mockPinterest();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about Pinterest'}));
    await user.click(screen.getByRole('button', {name: /Help/}));
    expect(screen.getByText('Connecting your Pinterest account').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it/platforms/pinterest');
    expect(screen.getByText('TryPost documentation').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', {name: 'Connect Pinterest'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/pinterest/connect', {});
  });

  it('closing the network list from the Pinterest details does not ask for confirmation', async () => {
    channels = [];
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about Pinterest'}));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Instagram Connection in Progress')).toBeNull();
  });

  it('shows the Pinterest account selection and confirms through the Pinterest endpoint', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'select', socialPlatform: 'PINTEREST', socialConnection: 'pinterest-ticket'};
    const endpoint = studioPath + '/pinterest/connections/pinterest-ticket';
    mockPinterest((method, path) => {
      if (path === endpoint && method === 'GET') return {success: true, data: {accountId: null, identities: [
        {id: '123456789', displayName: 'Brand', username: 'brand', avatarUrl: null, locked: false},
      ]}};
      if (path === endpoint && method === 'POST') return {success: true};
      return undefined;
    });
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Connect your account'}));
    expect(dialog.getByText('Choose the Pinterest profile Plunk will publish to.')).toBeTruthy();
    expect(dialog.getByText('Profile')).toBeTruthy();
    expect(dialog.getByText('@brand')).toBeTruthy();
    expect((dialog.getByRole('checkbox', {name: /Brand/}) as HTMLInputElement).checked).toBe(true);
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Finish connection'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', endpoint, {identities: ['123456789']});
    expect(await screen.findByText('Pinterest connected.')).toBeTruthy();
    expect(mocks.router.replace).toHaveBeenCalledWith('/settings?tab=social', undefined, {shallow: true});
  });

  it('refreshes the selection when the Pinterest offer expired while finishing', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'select', socialPlatform: 'PINTEREST', socialConnection: 'pinterest-ticket'};
    const endpoint = studioPath + '/pinterest/connections/pinterest-ticket';
    let expired = false;
    mockPinterest((method, path) => {
      if (path === endpoint && method === 'GET') {
        if (expired) throw Object.assign(new Error('gone'), {status: 404});
        return {success: true, data: {accountId: null, identities: [{id: '1', displayName: 'Brand', username: null, avatarUrl: null, locked: false}]}};
      }
      if (path === endpoint && method === 'POST') {
        expired = true;
        throw Object.assign(new Error('gone'), {status: 404});
      }
      return undefined;
    });
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Connect your account'}));
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Finish connection'}));
    expect(await screen.findByRole('dialog', {name: 'This connection expired'})).toBeTruthy();
  });

  it('lets a Pinterest user switch accounts and return to the same selection', async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    render(<InstagramConnectionFinish pinterest method="UNIFIED" loading={false} result="select" expired={false} pending={false}
      offer={{method: 'UNIFIED', accountId: null, identities: [{id: '1', username: 'brand', displayName: 'Brand', avatarUrl: null, locked: false}]}}
      onClose={vi.fn()} onRetry={retry} onFinish={vi.fn()} />);
    await user.click(screen.getByRole('button', {name: 'Switch account'}));
    expect(screen.getByText(/Go to Pinterest and switch to the account/)).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Back'}));
    expect(screen.getByText('Brand')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Switch account'}));
    await user.click(screen.getByRole('button', {name: 'Connect to Pinterest'}));
    expect(retry).toHaveBeenCalledExactlyOnceWith(true);
  });

  it.each([
    ['cancelled', undefined, 'Connection cancelled', 'Try again'],
    ['error', 'publish_permission_missing', 'Permission to publish on Pinterest is required. Connect again and allow it.', 'Try again'],
    ['error', 'wrong_account', 'That is a different account. Authorize the one you are reconnecting.', 'Try again'],
    ['error', 'error_connecting', 'Error connecting account. Please try again.', 'Try again'],
    ['error', undefined, 'Error connecting account. Please try again.', 'Try again'],
  ] as const)('explains Pinterest %s (%s) with a way back and a retry', async (result, failure, message, retryLabel) => {
    const retry = vi.fn();
    const close = vi.fn();
    render(<InstagramConnectionFinish pinterest method="UNIFIED" loading={false} result={result} failure={failure}
      expired={false} pending={false} onClose={close} onRetry={retry} onFinish={vi.fn()} />);
    expect(screen.getByText(message)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', {name: retryLabel}));
    expect(retry).toHaveBeenCalledOnce();
    await userEvent.setup().click(screen.getByRole('button', {name: 'Back'}));
    expect(close).toHaveBeenCalledOnce();
  });

  it('shows an expired Pinterest connection and lets the user start again', async () => {
    const retry = vi.fn();
    render(<InstagramConnectionFinish pinterest method="UNIFIED" loading={false} result="select" expired pending={false}
      onClose={vi.fn()} onRetry={retry} onFinish={vi.fn()} />);
    expect(screen.getByText('This connection expired')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', {name: 'Start again'}));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('retries a failed Pinterest reconnect for the original channel', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'error', socialPlatform: 'PINTEREST',
      socialAccount: 'pinterest-profile', socialFailure: 'wrong_account'};
    mockPinterest();
    render(<Settings />, {wrapper: swrWrapper});
    const dialog = within(await screen.findByRole('dialog', {name: 'Could not connect'}));
    expect(dialog.getByText('That is a different account. Authorize the one you are reconnecting.')).toBeTruthy();
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Try again'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/pinterest/connect', {accountId: 'pinterest-profile'});
  });

  it('shows a cancelled Pinterest consent without connecting anything', async () => {
    mocks.router.query = {tab: 'social', workspaceId: 'studio', socialResult: 'cancelled', socialPlatform: 'PINTEREST'};
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByRole('dialog', {name: 'Connection cancelled'})).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalledWith('POST', expect.anything(), expect.anything());
  });

  it('lists a Pinterest account with its health, profile link and a reconnect that keeps the card', async () => {
    channels = [{...pinterestChannel, status: 'TOKEN_EXPIRED'}];
    mockPinterest();
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByText('Brand')).toBeTruthy();
    expect(screen.getByText('Token expired')).toBeTruthy();
    expect(screen.getByText('Webhooks unavailable')).toBeTruthy();
    expect(screen.queryByText('Instagram automation')).toBeNull();
    expect(screen.getByRole('link', {name: 'View profile'}).getAttribute('href')).toBe('https://www.pinterest.com/brand/');
    await userEvent.setup().click(screen.getByRole('button', {name: 'Reconnect'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/pinterest/connect', {accountId: 'pinterest-profile'});
  });

  it('offers to refresh a connected Pinterest account and finds it by network name', async () => {
    channels = [pinterestChannel, channel];
    render(<Settings />, {wrapper: swrWrapper});
    await screen.findByText('Brand');
    expect(screen.getAllByRole('button', {name: 'Refresh connection'})).toHaveLength(2);
    await userEvent.setup().type(screen.getByRole('textbox', {name: 'Search by name, @username or network'}), 'pinterest');
    expect(screen.queryByText('Studio Instagram')).toBeNull();
    expect(screen.getByText('Brand')).toBeTruthy();
  });

  it('identifies Pinterest when confirming and completing a disconnection', async () => {
    channels = [pinterestChannel];
    mockPinterest((method, path) => method === 'DELETE' && path === `${studioPath}/pinterest-profile` ? {} : undefined);
    render(<Settings />, {wrapper: swrWrapper});
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', {name: 'Disconnect'}));
    const dialog = await screen.findByRole('dialog', {name: 'Disconnect Pinterest?'});
    expect(within(dialog).getByText('This workspace will no longer be connected to this Pinterest profile.')).toBeTruthy();
    await user.type(within(dialog).getByRole('textbox'), 'disconnect');
    await user.click(within(dialog).getByRole('button', {name: 'Disconnect'}));
    expect(await screen.findByText('Pinterest disconnected.')).toBeTruthy();
  });

  it('shows Pinterest in Brazilian Portuguese', async () => {
    vi.stubEnv('VITEST', '');
    localStorage.setItem('plunk.locale', 'pt-BR');
    vi.resetModules();
    try {
      channels = [];
      const {SocialChannelsSettings} = await import('../SocialChannelsSettings');
      render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper: swrWrapper});
      const user = userEvent.setup();
      await user.click((await screen.findAllByRole('button', {name: 'Conectar canal'}))[0]!);
      expect(screen.getByRole('button', {name: /Pinterest Perfil/})).toBeTruthy();
      await user.click(screen.getByRole('button', {name: 'Mais detalhes sobre o Pinterest'}));
      expect(screen.getByText('Por que o Pinterest')).toBeTruthy();
      expect(screen.getByText('Pinterest funciona bem com')).toBeTruthy();
      expect(screen.getByRole('button', {name: 'Conectar o Pinterest'})).toBeTruthy();
      for (const key of ['Pinterest connected.', 'Pinterest disconnected.', 'Disconnect Pinterest?', 'Could not connect Pinterest. Try again.',
        'Permission to publish on Pinterest is required. Connect again and allow it.', 'Choose the Pinterest profile Plunk will publish to.']) {
        expect(ptBR[key as keyof typeof ptBR], key).toBeTruthy();
      }
    } finally {
      localStorage.removeItem('plunk.locale');
      vi.unstubAllEnvs();
    }
  });
});

describe('Pinterest profile confirmation', () => {
  const profile = {id: '1', username: 'brand', displayName: 'Brand', avatarUrl: null, locked: false};
  const renderFinish = (identities = [profile], overrides: Partial<Parameters<typeof InstagramConnectionFinish>[0]> = {}) => {
    const props = {onClose: vi.fn(), onRetry: vi.fn(), onFinish: vi.fn()};
    render(<InstagramConnectionFinish pinterest method="UNIFIED" loading={false} result="select" expired={false} pending={false}
      offer={{method: 'UNIFIED', accountId: null, identities}} {...props} {...overrides} />);
    return props;
  };

  it('pre-checks the single account and finishes with its id', async () => {
    const props = renderFinish();
    expect(screen.queryByRole('checkbox', {name: 'Select all accounts'})).toBeNull();
    expect((screen.getByRole('checkbox', {name: /Brand/}) as HTMLInputElement).checked).toBe(true);
    await userEvent.setup().click(screen.getByRole('button', {name: 'Finish connection'}));
    expect(props.onFinish).toHaveBeenCalledExactlyOnceWith(['1']);
  });

  it('locks an already connected account and says so', () => {
    renderFinish([{...profile, locked: true}]);
    expect(screen.getByText('This Pinterest profile is already connected.')).toBeTruthy();
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.queryByRole('checkbox', {name: /Brand/})).toBeNull();
    expect((screen.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a reconnect offers only the card being reconnected, with no switch account', () => {
    renderFinish([profile], {offer: {method: 'UNIFIED', accountId: 'pinterest-profile', identities: [profile]}});
    expect(screen.queryByRole('button', {name: 'Switch account'})).toBeNull();
    expect(screen.getByText('Brand')).toBeTruthy();
  });

  it('leaves without connecting when the dialog is closed, and stays open while saving', async () => {
    const props = renderFinish();
    await userEvent.setup().keyboard('{Escape}');
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onFinish).not.toHaveBeenCalled();
    cleanup();
    const saving = renderFinish([profile], {pending: true});
    expect((screen.getByRole('button', {name: 'Finish connection'}) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.setup().keyboard('{Escape}');
    expect(saving.onClose).not.toHaveBeenCalled();
  });

  it('offers help with the Pinterest guide, the docs and what to do when the account is missing', async () => {
    renderFinish();
    await userEvent.setup().click(screen.getByRole('button', {name: /Need help/}));
    expect(screen.getByText(/Missing an account\?/)).toBeTruthy();
    expect(screen.getByText('Connecting your Pinterest account').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it/platforms/pinterest');
    expect(screen.getByText('TryPost documentation').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it');
  });
});

describe('Pinterest boards', () => {
  const pinterestChannel: SocialChannelDto = {
  ...posting,
    ...channel, id: 'pinterest-profile', platform: 'PINTEREST', platformUserId: 'pin-1', username: 'trypostit', displayName: 'Try Post',
    avatarUrl: null, capabilities: {refresh: true, webhooks: false, publish: true, insights: true},
  };
  const boardsPath = `${studioPath}/pinterest-profile/pinterest/boards`;
  const cover = 'https://i.pinimg.com/400x300/cover.jpg';
  const mockBoards = (extra: (method: string, path: string, body?: unknown) => unknown = () => undefined) => {
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (method, path, body) => {
      const handled = extra(method, path, body);
      if (handled !== undefined) return handled;
      if (method === 'GET' && path === boardsPath) {
        return {success: true, data: {boards: [{id: 'board_1', name: 'Dísney', coverUrl: cover}, {id: 'board_2', name: 'Social', coverUrl: null}], truncated: false}};
      }
      return original(method, path, body);
    });
  };

  it('the pinterest board picker searches, refreshes and creates boards', async () => {
    channels = [pinterestChannel];
    let boards = [{id: 'board_1', name: 'Dísney', coverUrl: cover}, {id: 'board_2', name: 'Social', coverUrl: null}];
    mockBoards((method, path, body) => {
      if (method === 'GET' && path === `${boardsPath}?refresh=true`) {
        boards = [...boards, {id: 'board_3', name: 'Universal', coverUrl: null}];
        return {success: true, data: {boards, truncated: false}};
      }
      if (method === 'POST' && path === boardsPath) return {success: true, data: {id: 'board_new', name: (body as {name: string}).name, coverUrl: null}};
      return undefined;
    });
    render(<Settings />, {wrapper: swrWrapper});
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', {name: 'Boards'}));
    const dialog = within(await screen.findByRole('dialog', {name: 'Pinterest boards'}));
    expect(await dialog.findByText('Dísney')).toBeTruthy();
    expect(dialog.getByText('@trypostit')).toBeTruthy();
    expect(dialog.getByText('Social')).toBeTruthy();
    expect(document.querySelector(`img[src="${cover}"]`)).not.toBeNull();

    await user.type(dialog.getByRole('searchbox', {name: 'Search boards...'}), 'DIS');
    expect(dialog.queryByText('Social')).toBeNull();
    expect(dialog.getByText('Dísney')).toBeTruthy();
    await user.type(dialog.getByRole('searchbox', {name: 'Search boards...'}), 'zzz');
    expect(dialog.getByText('No board matches your search.')).toBeTruthy();
    await user.clear(dialog.getByRole('searchbox', {name: 'Search boards...'}));

    await user.click(dialog.getByRole('button', {name: 'Refresh boards'}));
    expect(await dialog.findByText('Universal')).toBeTruthy();

    await user.type(dialog.getByRole('textbox', {name: 'New board name'}), 'Recipes');
    await user.click(dialog.getByRole('button', {name: 'Create'}));
    expect(await dialog.findByText('Recipes')).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledWith('POST', boardsPath, {name: 'Recipes'});
    expect((dialog.getByRole('textbox', {name: 'New board name'}) as HTMLInputElement).value).toBe('');
  });

  it('says so when the account has no boards, and when the list is incomplete', async () => {
    channels = [pinterestChannel];
    mockBoards(( method, path) => method === 'GET' && path === boardsPath ? {success: true, data: {boards: [], truncated: true}} : undefined);
    render(<Settings />, {wrapper: swrWrapper});
    await userEvent.setup().click(await screen.findByRole('button', {name: 'Boards'}));
    expect(await screen.findByText('No boards yet. Create one below.')).toBeTruthy();
    expect(screen.getByText('Some boards could not be loaded. If yours is missing, open Pinterest and try again.')).toBeTruthy();
  });

  it('reports a failed refresh and a failed creation with the message Pinterest produced', async () => {
    channels = [pinterestChannel];
    mockBoards((method, path) => {
      if (method === 'GET' && path === `${boardsPath}?refresh=true`) throw Object.assign(new Error('Pinterest could not complete this request. Try again.'), {status: 422});
      if (method === 'POST' && path === boardsPath) throw Object.assign(new Error('Pinterest did not allow this. Reconnect your Pinterest account and try again.'), {status: 422});
      return undefined;
    });
    render(<Settings />, {wrapper: swrWrapper});
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', {name: 'Boards'}));
    const dialog = within(await screen.findByRole('dialog', {name: 'Pinterest boards'}));
    await dialog.findByText('Social');
    await user.click(dialog.getByRole('button', {name: 'Refresh boards'}));
    expect(await dialog.findByText('Pinterest could not complete this request. Try again.')).toBeTruthy();
    await user.type(dialog.getByRole('textbox', {name: 'New board name'}), 'Ideas');
    await user.click(dialog.getByRole('button', {name: 'Create'}));
    expect(await dialog.findByText('Pinterest did not allow this. Reconnect your Pinterest account and try again.')).toBeTruthy();
    expect(dialog.getByText('Social')).toBeTruthy();
  });

  it('keeps Create off until a name is typed', async () => {
    channels = [pinterestChannel];
    mockBoards();
    render(<Settings />, {wrapper: swrWrapper});
    await userEvent.setup().click(await screen.findByRole('button', {name: 'Boards'}));
    const dialog = within(await screen.findByRole('dialog', {name: 'Pinterest boards'}));
    expect((dialog.getByRole('button', {name: 'Create'}) as HTMLButtonElement).disabled).toBe(true);
    expect((dialog.getByRole('textbox', {name: 'New board name'}) as HTMLInputElement).maxLength).toBe(50);
  });

  it('closes without changing anything', async () => {
    channels = [pinterestChannel];
    mockBoards();
    render(<Settings />, {wrapper: swrWrapper});
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', {name: 'Boards'}));
    await screen.findByRole('dialog', {name: 'Pinterest boards'});
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalledWith('POST', expect.anything(), expect.anything());
  });

  it('lets members open the boards of a connected channel, without connection actions', async () => {
    mocks.role = 'MEMBER';
    channels = [pinterestChannel];
    mockBoards();
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByRole('button', {name: 'Boards'})).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Disconnect'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Refresh connection'})).toBeNull();
  });

  it('offers no boards for a channel that is not connected or is of another network', async () => {
    channels = [{...pinterestChannel, status: 'TOKEN_EXPIRED'}, channel];
    mockBoards();
    render(<Settings />, {wrapper: swrWrapper});
    await screen.findByText('Try Post');
    expect(screen.queryByRole('button', {name: 'Boards'})).toBeNull();
  });

  it('shows the boards texts in Brazilian Portuguese', () => {
    for (const key of ['Boards', 'Pinterest boards', 'Search boards...', 'Refresh boards', 'Loading boards…', 'No board matches your search.',
      'No boards yet. Create one below.', 'New board name', 'Create', 'Enter a board name of up to 50 characters.',
      'Pinterest did not allow this. Reconnect your Pinterest account and try again.',
      'Pinterest is receiving too many requests. Try again in a minute.', 'Pinterest could not complete this request. Try again.']) {
      expect(ptBR[key as keyof typeof ptBR], key).toBeTruthy();
    }
  });
});

describe('Telegram channel', () => {
  const telegramChannel: SocialChannelDto = {
  ...posting,
    ...channel, id: 'telegram-chat', platform: 'TELEGRAM', platformUserId: '-1001234567890', username: 'mychannel', displayName: 'My Channel',
    avatarUrl: null, tokenExpiresAt: null, capabilities: {refresh: false, webhooks: false, publish: true, insights: false},
  };
  type Status = {status: 'waiting'} | {status: 'connected'; accountId: string; created: boolean} | {status: 'failed'; reason: string};
  let started: number;
  let statuses: Status[];
  const startData = (botUrl: string | null = 'https://t.me/PlunkBot', expiresInMs = 15 * 60_000) => ({
    code: `CODE-${started}`, nonce: `nonce0000000000${started}`, botUsername: botUrl ? 'PlunkBot' : null, botUrl,
    expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
  });
  const mockTelegram = (extra: (method: string, path: string, body?: unknown) => unknown = () => undefined, data: () => unknown = () => startData()) => {
    started = 0;
    statuses = [];
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (method, path, body) => {
      const handled = extra(method, path, body);
      if (handled !== undefined) return handled;
      if (method === 'POST' && path === studioPath + '/telegram/connect') { started += 1; return {success: true, data: data()}; }
      if (method === 'GET' && path.startsWith(studioPath + '/telegram/connections/')) return {success: true, data: statuses.length > 1 ? statuses.shift() : statuses[0] ?? {status: 'waiting'}};
      return original(method, path, body);
    });
  };
  const openGrid = async () => {
    const user = userEvent.setup({advanceTimers: vi.advanceTimersByTime.bind(vi)});
    await user.click((await screen.findAllByRole('button', {name: 'Connect channel'}))[0]!);
    return user;
  };
  const openStep = async () => {
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: /Telegram Channel or group/}));
    await screen.findByTestId('telegram-connect-command');
    return user;
  };
  const tick = (ms = 2100) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  beforeEach(() => { vi.useFakeTimers({shouldAdvanceTime: true}); channels = []; });
  afterEach(() => { vi.useRealTimers(); });

  it('lists Telegram between Pinterest and Threads with its subtitle', async () => {
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    await openGrid();
    const names = ['Facebook', 'Instagram', 'Pinterest', 'Telegram', 'Threads', 'TikTok', 'YouTube'].map(name =>
      screen.getByRole('button', {name: new RegExp(`^${name} `)}));
    for (const [index, button] of names.entries()) {
      if (index > 0) expect(names[index - 1]!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.getByRole('button', {name: 'Telegram Channel or group'})).toBeTruthy();
  });

  it('does not offer Telegram when the install switched it off', async () => {
    render(<StaticSettings workspaceId="studio" canManage telegramEnabled={false} />, {wrapper: swrWrapper});
    await openGrid();
    expect(screen.queryByRole('button', {name: /Telegram/})).toBeNull();
    expect(screen.getByRole('button', {name: /Facebook Page/})).toBeTruthy();
  });

  it('the info button opens the Telegram details, without a works-well-with list, and back returns to the grid', async () => {
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about Telegram'}));
    expect(screen.getByText('Why Telegram')).toBeTruthy();
    for (const reason of ['Publish straight to your channels and groups.', 'Your posts reach subscribers directly, with no algorithm in between.', 'Share text, images and videos in one place.']) {
      expect(screen.getByText(reason)).toBeTruthy();
    }
    expect(screen.getByText(/Telegram connects through a bot: add it as an admin/)).toBeTruthy();
    expect(screen.getByText('Supported features')).toBeTruthy();
    for (const feature of ['Text', 'Images', 'Videos']) expect(screen.getByText(feature)).toBeTruthy();
    expect(screen.queryByText('Telegram works well with')).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalledWith('POST', expect.stringContaining('/telegram/connect'), expect.anything());
    await user.click(screen.getByRole('button', {name: 'Back'}));
    expect(screen.getByRole('button', {name: /Telegram Channel or group/})).toBeTruthy();
  });

  it('connecting from the Telegram details starts the same flow as the card and links its help', async () => {
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about Telegram'}));
    await user.click(screen.getByRole('button', {name: /Help/}));
    expect(screen.getByText('Connecting your Telegram account').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it/platforms/telegram');
    expect(screen.getByText('Telegram media requirements').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it/knowledge-base/media#telegram');
    expect(screen.getByText('TryPost documentation').closest('a')?.getAttribute('href')).toBe('https://docs.trypost.it');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', {name: 'Connect Telegram'}));
    await screen.findByTestId('telegram-connect-command');
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/telegram/connect', {});
  });

  it('closing the network list from the Telegram details does not ask for confirmation', async () => {
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: 'More details about Telegram'}));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Telegram Connection in Progress')).toBeNull();
  });

  it('the telegram step shows its instructions, copies and regenerates the command, links the help and asks before closing', async () => {
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = await openStep();
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText}});

    expect(screen.getByText('Connect Telegram')).toBeTruthy();
    expect(screen.getByText('Link a channel or group')).toBeTruthy();
    expect(screen.getByTestId('telegram-connect-steps-title').textContent).toBe('Steps');
    expect(screen.getByTestId('telegram-connect-bot').textContent).toBe('@PlunkBot');
    expect(screen.getByTestId('telegram-connect-waiting').textContent).toContain('Waiting for the channel to connect…');
    expect(screen.getByTestId('telegram-connect-waiting').parentElement?.getAttribute('aria-live')).toBe('polite');
    expect(screen.getByTestId('telegram-connect-command').textContent).toBe('/connect CODE-1');
    const open = screen.getByTestId('telegram-connect-open-bot') as HTMLAnchorElement;
    expect([open.href, open.target, open.rel]).toEqual(['https://t.me/PlunkBot', '_blank', 'noopener noreferrer']);
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/telegram/connect', {});

    await user.click(screen.getByTestId('telegram-connect-copy'));
    expect(writeText).toHaveBeenCalledWith('/connect CODE-1');
    expect(screen.getByTestId('telegram-connect-copied').textContent).toBe('Copied');
    expect(screen.queryByTestId('telegram-connect-copy')).toBeNull();
    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0);
    await tick(2100);
    expect(screen.getByTestId('telegram-connect-copy')).toBeTruthy();

    await user.click(screen.getByTestId('telegram-connect-regenerate'));
    await waitFor(() => expect(screen.getByTestId('telegram-connect-command').textContent).toBe('/connect CODE-2'));
    expect(screen.getByTestId('telegram-connect-waiting')).toBeTruthy();

    await user.click(screen.getByRole('button', {name: /Help/}));
    const links = ['Add administrators to a channel', 'Add administrators to a group', 'What bots can read in groups'].map(text => {
      const link = screen.getByText(text).closest('a')!;
      return [new URL(link.href).host, link.target];
    });
    expect(links).toEqual([['telegram.org', '_blank'], ['telegram.org', '_blank'], ['telegram.org', '_blank']]);
    await user.keyboard('{Escape}');

    await user.keyboard('{Escape}');
    expect(await screen.findByText('Telegram Connection in Progress')).toBeTruthy();
    expect(screen.getByText('Telegram is not fully connected yet. If you exit now, you will lose all progress.')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Continue Connection'}));
    expect(screen.getByTestId('telegram-connect-command')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Back'}));
    await user.click(await screen.findByRole('button', {name: 'Exit Channel Connection'}));
    expect(screen.getByRole('button', {name: /Telegram Channel or group/})).toBeTruthy();
    await user.click(screen.getByRole('button', {name: /Telegram Channel or group/}));
    await screen.findByTestId('telegram-connect-command');
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', {name: 'Exit Channel Connection'}));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows no bot link while the install has no bot username', async () => {
    mockTelegram(() => undefined, () => startData(null));
    render(<Settings />, {wrapper: swrWrapper});
    await openStep();
    expect(screen.queryByTestId('telegram-connect-open-bot')).toBeNull();
    expect(screen.queryByTestId('telegram-connect-bot')).toBeNull();
    expect(screen.getByTestId('telegram-connect-command')).toBeTruthy();
  });

  it('connects: polling finds the channel, closes the dialog, says so and refreshes the list', async () => {
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    await openStep();
    const lists = () => mocks.fetch.mock.calls.filter(([method, path]) => method === 'GET' && path === studioPath).length;
    const before = lists();
    statuses = [{status: 'connected', accountId: 'telegram-chat', created: true}];
    channels = [telegramChannel];
    await tick();
    expect(await screen.findByText('Telegram connected.')).toBeTruthy();
    expect(screen.queryByTestId('telegram-connect-command')).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledWith('GET', `${studioPath}/telegram/connections/nonce00000000001`);
    await waitFor(() => expect(lists()).toBeGreaterThan(before));
    expect(await screen.findByText('My Channel')).toBeTruthy();
  });

  it('keeps the same command when the code comes from the wrong chat, and finishes when the right one posts it', async () => {
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    await openStep();
    statuses = [{status: 'failed', reason: 'wrong_chat'}];
    await tick();
    expect((await screen.findByTestId('telegram-connect-notice')).textContent).toContain('Post the command in the channel you are reconnecting.');
    expect(screen.getByTestId('telegram-connect-command').textContent).toBe('/connect CODE-1');
    expect(screen.getByTestId('telegram-connect-waiting')).toBeTruthy();
    expect(started).toBe(1);
    statuses = [{status: 'connected', accountId: 'telegram-chat', created: false}];
    await tick();
    expect(await screen.findByText('Telegram connected.')).toBeTruthy();
  });

  it('tells the user a connection is still finishing and keeps waiting', async () => {
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    await openStep();
    statuses = [{status: 'failed', reason: 'busy'}];
    await tick();
    expect((await screen.findByTestId('telegram-connect-notice')).textContent).toContain('Another connection is still finishing. Post the command again in a moment.');
    statuses = [{status: 'waiting'}];
    await tick();
    await waitFor(() => expect(screen.queryByTestId('telegram-connect-notice')).toBeNull());
  });

  it('stops waiting on a failure the same command cannot fix and offers a new command', async () => {
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openStep();
    statuses = [{status: 'failed', reason: 'error'}];
    await tick();
    expect((await screen.findByTestId('telegram-connect-error')).textContent).toContain('Could not start the connection. Please try again.');
    const polls = () => mocks.fetch.mock.calls.filter(([method, path]) => method === 'GET' && path.includes('/telegram/connections/')).length;
    const seen = polls();
    await tick(6000);
    expect(polls()).toBe(seen);
    statuses = [{status: 'waiting'}];
    await user.click(screen.getByTestId('telegram-connect-regenerate'));
    await waitFor(() => expect(screen.getByTestId('telegram-connect-command').textContent).toBe('/connect CODE-2'));
  });

  it('says the command expired, disables copying and generates a new one', async () => {
    mockTelegram(() => undefined, () => startData('https://t.me/PlunkBot', 30_000));
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openStep();
    await tick(31_000);
    expect((await screen.findByTestId('telegram-connect-expired')).textContent).toContain('This command has expired. Generate a new one to try again.');
    expect((screen.getByTestId('telegram-connect-copy') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('telegram-connect-waiting')).toBeNull();
    await user.click(screen.getByTestId('telegram-connect-regenerate'));
    await waitFor(() => expect(screen.getByTestId('telegram-connect-command').textContent).toBe('/connect CODE-2'));
  });

  it('reports a connection that could not start, with a way to try again', async () => {
    mockTelegram((method, path) => method === 'POST' && path === studioPath + '/telegram/connect' && started === 0 && ++started ? Promise.reject(new Error('404')) : undefined);
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openGrid();
    await user.click(screen.getByRole('button', {name: /Telegram Channel or group/}));
    expect((await screen.findByTestId('telegram-connect-error')).textContent).toContain('Could not start the connection. Please try again.');
    expect(screen.queryByTestId('telegram-connect-command')).toBeNull();
    await user.click(screen.getByTestId('telegram-connect-regenerate'));
    expect(await screen.findByTestId('telegram-connect-command')).toBeTruthy();
  });

  it('stops asking once the dialog is closed', async () => {
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    const user = await openStep();
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', {name: 'Exit Channel Connection'}));
    const polls = () => mocks.fetch.mock.calls.filter(([method, path]) => method === 'GET' && path.includes('/telegram/connections/')).length;
    const seen = polls();
    await tick(6000);
    expect(polls()).toBe(seen);
  });

  it('lists a Telegram channel with its health, profile link and a reconnect that keeps the card', async () => {
    channels = [{...telegramChannel, status: 'TOKEN_EXPIRED'}];
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByText('My Channel')).toBeTruthy();
    expect(screen.getByText('Token expired')).toBeTruthy();
    expect(screen.getByText('Webhooks unavailable')).toBeTruthy();
    expect(screen.queryByText('Instagram automation')).toBeNull();
    expect(screen.getByRole('link', {name: 'View profile'}).getAttribute('href')).toBe('https://t.me/mychannel');
    const user = userEvent.setup({advanceTimers: vi.advanceTimersByTime.bind(vi)});
    await user.click(screen.getByRole('button', {name: 'Reconnect'}));
    await screen.findByTestId('telegram-connect-command');
    expect(mocks.fetch).toHaveBeenCalledWith('POST', studioPath + '/telegram/connect', {accountId: 'telegram-chat'});
    expect(screen.queryByRole('button', {name: 'Back'})).toBeNull();
    statuses = [{status: 'connected', accountId: 'telegram-chat', created: false}];
    await tick();
    expect(await screen.findByText('Telegram connected.')).toBeTruthy();
  });

  it('shows a private channel without a username and no profile link', async () => {
    channels = [{...telegramChannel, username: null}];
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    expect(await screen.findByText('My Channel')).toBeTruthy();
    expect(screen.queryByRole('link', {name: 'View profile'})).toBeNull();
  });

  it('offers to refresh a connected Telegram channel and finds it by network name', async () => {
    channels = [telegramChannel, channel];
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    await screen.findByText('My Channel');
    expect(screen.getAllByRole('button', {name: 'Refresh connection'})).toHaveLength(2);
    await userEvent.setup({advanceTimers: vi.advanceTimersByTime.bind(vi)}).type(screen.getByRole('textbox', {name: 'Search by name, @username or network'}), 'telegram');
    expect(screen.queryByText('Studio Instagram')).toBeNull();
    expect(screen.getByText('My Channel')).toBeTruthy();
  });

  it('identifies Telegram when confirming and completing a disconnection', async () => {
    channels = [telegramChannel];
    mockTelegram((method, path) => method === 'DELETE' && path === `${studioPath}/telegram-chat` ? {} : undefined);
    render(<Settings />, {wrapper: swrWrapper});
    const user = userEvent.setup({advanceTimers: vi.advanceTimersByTime.bind(vi)});
    await user.click(await screen.findByRole('button', {name: 'Disconnect'}));
    const dialog = await screen.findByRole('dialog', {name: 'Disconnect Telegram?'});
    expect(within(dialog).getByText('This workspace will no longer be connected to this Telegram channel or group.')).toBeTruthy();
    await user.type(within(dialog).getByRole('textbox'), 'disconnect');
    await user.click(within(dialog).getByRole('button', {name: 'Disconnect'}));
    expect(await screen.findByText('Telegram disconnected.')).toBeTruthy();
  });

  it('keeps connection actions from members', async () => {
    mocks.role = 'MEMBER';
    channels = [telegramChannel];
    mockTelegram();
    render(<Settings />, {wrapper: swrWrapper});
    await screen.findByText('My Channel');
    expect(screen.queryByRole('button', {name: 'Refresh connection'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Disconnect'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Connect channel'})).toBeNull();
  });

  it('shows Telegram in Brazilian Portuguese', async () => {
    vi.useRealTimers();
    vi.stubEnv('VITEST', '');
    localStorage.setItem('plunk.locale', 'pt-BR');
    vi.resetModules();
    try {
      mockTelegram();
      const {SocialChannelsSettings} = await import('../SocialChannelsSettings');
      render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper: swrWrapper});
      const user = userEvent.setup();
      await user.click((await screen.findAllByRole('button', {name: 'Conectar canal'}))[0]!);
      expect(screen.getByRole('button', {name: /Telegram Canal ou grupo/})).toBeTruthy();
      await user.click(screen.getByRole('button', {name: 'Mais detalhes sobre o Telegram'}));
      expect(screen.getByText('Por que o Telegram')).toBeTruthy();
      await user.click(screen.getByRole('button', {name: 'Conectar o Telegram'}));
      await screen.findByTestId('telegram-connect-command');
      expect(screen.getByText('Conectar o Telegram')).toBeTruthy();
      expect(screen.getByText('Vincule um canal ou grupo')).toBeTruthy();
      expect(screen.getByText('Aguardando o canal conectar…')).toBeTruthy();
      expect(screen.getByRole('button', {name: 'Copiar comando'})).toBeTruthy();
      expect(screen.getByRole('button', {name: 'Gerar novo comando'})).toBeTruthy();
      expect(screen.getByText('Abrir no Telegram')).toBeTruthy();
      expect(screen.getByTestId('telegram-connect-bot').parentElement?.textContent).toContain('Adicione @PlunkBot como administrador do seu canal ou grupo do Telegram.');
      for (const key of ['Telegram connected.', 'Telegram disconnected.', 'Disconnect Telegram?', 'Telegram Connection in Progress',
        'Post the command in the channel you are reconnecting.', 'Another connection is still finishing. Post the command again in a moment.',
        'This command has expired. Generate a new one to try again.', 'Could not start the connection. Please try again.',
        'Add administrators to a channel', 'Add administrators to a group', 'What bots can read in groups', 'Telegram media requirements']) {
        expect(ptBR[key as keyof typeof ptBR], key).toBeTruthy();
      }
    } finally {
      localStorage.removeItem('plunk.locale');
      vi.unstubAllEnvs();
    }
  });
});
