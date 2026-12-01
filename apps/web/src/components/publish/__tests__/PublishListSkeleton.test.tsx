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

const never = () => new Promise<never>(() => undefined);

// Ported from TryPost: tests/Browser/PublishListSkeletonTest.php.
describe('the list skeleton', () => {
  it.each(['queue', 'drafts', 'sent'] as const)('the %s tab shows the skeleton, never the empty state, until its cards arrive', async tab => {
    mocks.router.pathname = `/publish/${tab}`;
    const server = makeServer({pages: {}});
    server.fetcher = async path => (path.includes('/publish/list') ? never() : Promise.resolve([{id: 'studio', role: 'OWNER'}]));
    renderWithSwr(<PublishPage kind={tab} />, server);
    expect(await screen.findByTestId(`publish-list-skeleton-${tab}`)).toBeTruthy();
    expect(screen.queryByText(/^No (scheduled|sent) posts$|^No drafts$/)).toBeNull();
  });

  it('a tab without data shows its empty state and never the skeleton', async () => {
    mocks.router.pathname = '/publish/drafts';
    renderWithSwr(<PublishPage kind="drafts" />, makeServer({pages: {drafts: listPage({tab: 'drafts', hasData: false, posts: {data: [], nextCursor: null}})}}));
    expect(await screen.findByText('No drafts')).toBeTruthy();
    expect(screen.queryByTestId('publish-list-skeleton-drafts')).toBeNull();
  });

  it('the channel queue skeleton is a plain list while the posting times are hidden', async () => {
    mocks.router.query = {channel: 'c1'};
    window.localStorage.setItem('plunk.calendar.showSlots', '0');
    const server = makeServer({});
    server.fetcher = async path => (path.includes('/publish/list') ? never() : Promise.resolve([{id: 'studio', role: 'OWNER'}]));
    renderWithSwr(<PublishPage kind="queue" />, server);
    expect((await screen.findByTestId('publish-list-skeleton-queue')).getAttribute('data-variant')).toBe('list');
    expect(screen.queryByTestId('publish-list-skeleton-slot')).toBeNull();
    cleanup();
    window.localStorage.setItem('plunk.calendar.showSlots', '1');
    renderWithSwr(<PublishPage kind="queue" />, server);
    expect((await screen.findByTestId('publish-list-skeleton-queue')).getAttribute('data-variant')).toBe('timeline');
    expect(screen.getAllByTestId('publish-list-skeleton-slot').length).toBeGreaterThan(0);
  });

  it('the list keeps appending pages on scroll', async () => {
    mocks.router.pathname = '/publish/drafts';
    const first = card('d1', {status: 'draft', scheduledAt: null, scheduleMode: null});
    const second = card('d2', {status: 'draft', scheduledAt: null, scheduleMode: null});
    mocks.fetch.mockResolvedValue({success: true, data: listPage({tab: 'drafts', posts: {data: [second], nextCursor: null}})});
    renderWithSwr(<PublishPage kind="drafts" />, makeServer({pages: {drafts: listPage({tab: 'drafts', counts: {queue: 0, drafts: 2, sent: 0}, posts: {data: [first], nextCursor: 'c2'}})}}));
    await screen.findByTestId('post-card-d1');
    await waitFor(() => expect(observers.length).toBeGreaterThan(0));
    act(() => observers.forEach(run => run()));
    expect(await screen.findByTestId('post-card-d2')).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledWith('GET', expect.stringContaining('cursor=c2'));
    expect(screen.getByTestId('post-card-d1')).toBeTruthy();
  });

  it('deleting a draft keeps the list on screen without the skeleton', async () => {
    mocks.router.pathname = '/publish/drafts';
    mocks.fetch.mockResolvedValue({});
    const first = card('d1', {status: 'draft', scheduledAt: null, scheduleMode: null});
    const second = card('d2', {status: 'draft', scheduledAt: null, scheduleMode: null});
    const server = makeServer({pages: {drafts: listPage({tab: 'drafts', posts: {data: [first, second], nextCursor: null}})}});
    renderWithSwr(<PublishPage kind="drafts" />, server);
    await userEvent.click(await screen.findByTestId('post-card-menu-d1'));
    await userEvent.click(await screen.findByTestId('post-delete-d1'));
    await userEvent.click(await screen.findByRole('button', {name: 'Delete post'}));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('DELETE', '/workspaces/studio/posts/d1'));
    expect(screen.queryByTestId('publish-list-skeleton-drafts')).toBeNull();
    expect(screen.getByTestId('post-card-d2')).toBeTruthy();
  });
});
