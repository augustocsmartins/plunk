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

// Ported from TryPost: tests/Browser/PublishFiltersTest.php.
describe('the filters across the views', () => {
  it('switching from the list to the calendar and the board keeps the label, untagged, channel and time zone filters', async () => {
    mocks.router.query = {'labels[]': ['l1'], untagged: '1', 'channels[]': ['c1', 'c2'], tz: 'Asia/Tokyo'};
    const server = makeServer({pages: {queue: listPage({queue: queueOf([]), filters: {labels: ['l1'], untagged: true, channels: ['c1', 'c2']}})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    const calendar = (await screen.findByTestId('publish-view-calendar')).getAttribute('href')!;
    const board = screen.getByTestId('publish-view-board').getAttribute('href')!;
    for (const href of [calendar, board]) {
      const params = new URL(href, 'http://app.test').searchParams;
      expect(params.getAll('labels[]')).toEqual(['l1']);
      expect(params.get('untagged')).toBe('1');
      expect(params.getAll('channels[]')).toEqual(['c1', 'c2']);
      expect(params.get('tz')).toBe('Asia/Tokyo');
    }
    expect(calendar.startsWith('/publish/calendar?')).toBe(true);
    expect(board.startsWith('/publish/board?')).toBe(true);
  });

  it('a channel page keeps its channel when switching view', async () => {
    mocks.router.query = {channel: 'c1'};
    const server = makeServer({pages: {queue: listPage({scope: 'channel', channel: channelHeader(), queue: queueOf([])})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    expect((await screen.findByTestId('publish-view-board')).getAttribute('href')).toBe('/publish/board?channel=c1');
    expect(screen.getByTestId('publish-view-calendar').getAttribute('href')).toContain('channel=c1');
  });
});
