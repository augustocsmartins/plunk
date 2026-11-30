import type {SocialChannelDto} from '@plunk/types';
import {act, cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import ptBR from '../../lib/i18n/locales/pt-BR.json';
import Settings from '../../pages/settings';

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
const channel: SocialChannelDto = {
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
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Disconnect'}));

    expect(mocks.fetch).toHaveBeenCalledWith('DELETE', `${studioPath}/${channel.id}`);
    expect(await screen.findByText('Not connected')).toBeTruthy();
    expect(screen.getByText('Webhook inactive')).toBeTruthy();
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
