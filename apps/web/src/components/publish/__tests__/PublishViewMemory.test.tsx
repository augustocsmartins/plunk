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
import {renderHook} from '@testing-library/react';

import {publishHref, readPublishView, usePublishView, writePublishView} from '../../../lib/publishView';

// Ported from TryPost: tests/Browser/PublishViewMemoryTest.php. The view is remembered when the user picks it in the view switch, never on landing.
describe('the remembered view', () => {
  it('the publish menu link opens the list until another view is picked', () => {
    const {result} = renderHook(() => usePublishView());
    expect(result.current.publishView).toBe('list');
    expect(result.current.publishUrl).toBe('/publish/queue');
  });

  it('the publish menu link reopens the board picked in the view switch', async () => {
    mocks.router.query = {};
    renderWithSwr(<PublishPage kind="queue" />, makeServer({pages: {queue: listPage({queue: queueOf([])})}}));
    await userEvent.click(await screen.findByTestId('publish-view-board'));
    expect(window.localStorage.getItem('plunk.publish.view')).toBe('board');
    const {result} = renderHook(() => usePublishView());
    expect(result.current.publishUrl).toBe('/publish/board');
  });

  it('a channel publish link reopens the calendar picked in the view switch', async () => {
    renderWithSwr(<PublishPage kind="queue" />, makeServer({pages: {queue: listPage({queue: queueOf([])})}}));
    await userEvent.click(await screen.findByTestId('publish-view-calendar'));
    const {result} = renderHook(() => usePublishView());
    expect(result.current.channelPublishUrl('c1')).toBe('/publish/calendar?view=week&channel=c1');
    expect(publishHref('calendar', {phone: true, channelId: 'c1'})).toBe('/publish/calendar?view=days&channel=c1');
  });

  it('landing on the calendar through a redirect keeps the view the user picked', async () => {
    writePublishView('board');
    mocks.router.pathname = '/publish/calendar';
    renderWithSwr(<PublishPage kind="calendar" />, makeServer({}));
    await screen.findByTestId('publish-calendar');
    expect(readPublishView()).toBe('board');
    expect(screen.getByTestId('publish-view-calendar').getAttribute('aria-current')).toBe('page');
  });

  it('a link to one post on the list keeps the view the user picked', async () => {
    writePublishView('board');
    mocks.router.query = {post: 'p1'};
    const post = card('p1', {status: 'draft', scheduledAt: null, scheduleMode: null});
    renderWithSwr(<PublishPage kind="drafts" />, makeServer({pages: {drafts: listPage({tab: 'drafts', posts: {data: [post], nextCursor: null}, openPostDetails: post})}}));
    await screen.findByTestId('post-card-p1');
    expect(readPublishView()).toBe('board');
  });

  it('the channel link of the sidebar and the command palette use the picked view for any channel', () => {
    writePublishView('board');
    const {result} = renderHook(() => usePublishView());
    expect(result.current.channelPublishUrl('c9')).toBe('/publish/board?channel=c9');
  });

  it('going back to the list keeps the board as the view the user picked', async () => {
    writePublishView('board');
    renderWithSwr(<PublishPage kind="queue" />, makeServer({pages: {queue: listPage({queue: queueOf([])})}}));
    await screen.findByTestId('publish-queue');
    expect(readPublishView()).toBe('board');
  });

  it('the view the user picked follows them to another workspace', () => {
    writePublishView('calendar');
    window.localStorage.setItem('activeWorkspaceId', 'other');
    expect(readPublishView()).toBe('calendar');
    window.localStorage.setItem('activeWorkspaceId', 'studio');
    expect(readPublishView()).toBe('calendar');
  });

  it('an unknown stored value falls back to the list', () => {
    window.localStorage.setItem('plunk.publish.view', 'grid');
    expect(readPublishView()).toBe('list');
  });
});
