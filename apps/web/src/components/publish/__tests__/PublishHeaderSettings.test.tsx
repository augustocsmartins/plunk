import {act, cleanup, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {closePostComposer} from '../composer/composerStore';
import {PublishPage} from '../PublishPage';
import {boardPage, card, channelHeader, listPage, postItem, queueOf} from './publishHarness';
import {installDomShims} from './libraryFixtures';
import {makeServer, renderWithSwr} from './publishServer';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
  router: {isReady: true, pathname: '/publish/queue', asPath: '/publish/queue', query: {} as Record<string, string | string[]>, replace: vi.fn(), push: vi.fn()},
  toast: {success: vi.fn(), error: vi.fn()},
}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('next/link', () => ({default: ({href, children, onClick, ...rest}: {href: string; children: React.ReactNode; onClick?: () => void}) => <a href={href} onClick={event => { event.preventDefault(); onClick?.(); }} {...rest}>{children}</a>}));
vi.mock('../../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: 'studio'}})}));
vi.mock('sonner', () => ({toast: mocks.toast}));

let observers: Array<() => void> = [];
beforeEach(() => {
  installDomShims();
  window.localStorage.clear();
  observers = [];
  mocks.router.pathname = '/publish/queue';
  mocks.router.query = {};
  mocks.router.asPath = '/publish/queue';
  mocks.router.replace.mockReset();
  mocks.router.push.mockReset();
  mocks.fetch.mockReset();
  vi.stubGlobal('IntersectionObserver', class { constructor(private callback: IntersectionObserverCallback) {} observe(target: Element) { observers.push(() => this.callback([{isIntersecting: true, target} as IntersectionObserverEntry], {} as IntersectionObserver)); } unobserve() {} disconnect() {} });
});
afterEach(() => {
  act(() => closePostComposer());
  cleanup();
  vi.unstubAllGlobals();
});

// Ported from TryPost: tests/Browser/PublishHeaderSettingsTest.php.
describe('the header cogs', () => {
  it('the all channels header links to the channels settings with a tooltip', async () => {
    const server = makeServer({pages: {queue: listPage({queue: queueOf([])})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    const cog = await screen.findByTestId('publish-channels-settings');
    expect(cog.getAttribute('href')).toBe('/settings?tab=social');
    expect(screen.getByTestId('header-title').textContent).toBe('All channels');
    cog.focus();
    expect((await screen.findByTestId('publish-channels-settings-tooltip')).textContent).toContain('Manage channels');
  });

  it('the channel header settings cog shows a tooltip', async () => {
    mocks.router.query = {channel: 'c1'};
    const server = makeServer({pages: {queue: listPage({scope: 'channel', channel: channelHeader(), queue: queueOf([])})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    const cog = await screen.findByTestId('publish-channel-settings');
    expect(cog.getAttribute('href')).toBe('/settings?tab=social&channel=c1');
    expect(screen.getByTestId('header-title').textContent).toBe('Loja');
    cog.focus();
    expect((await screen.findByTestId('publish-channel-settings-tooltip')).textContent).toContain('Channel settings');
  });

  it('members do not see the channels settings cog in the header', async () => {
    const server = makeServer({role: 'MEMBER', pages: {queue: listPage({queue: queueOf([])})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    await screen.findByTestId('publish-all-header');
    await waitFor(() => expect(server.requests).toContain('/users/@me/workspaces'));
    expect(screen.queryByTestId('publish-channels-settings')).toBeNull();
    cleanup();
    mocks.router.query = {channel: 'c1'};
    renderWithSwr(<PublishPage kind="queue" />, makeServer({role: 'MEMBER', pages: {queue: listPage({scope: 'channel', channel: channelHeader(), queue: queueOf([])})}}));
    await screen.findByTestId('publish-channel-header');
    expect(screen.queryByTestId('publish-channel-settings')).toBeNull();
  });
});
