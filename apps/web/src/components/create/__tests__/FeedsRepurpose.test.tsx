import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {ImportedCover} from '../../publish/board/ImportedCover';
import {installDomShims} from '../../publish/__tests__/libraryFixtures';
import {FeedsPage} from '../feeds/FeedsPage';
import {RepurposePage} from '../repurpose/RepurposePage';

const mocks = vi.hoisted(() => ({
  router: {isReady: true, query: {} as Record<string, string>, pathname: '/create/feeds', replace: vi.fn()},
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
}));

vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../lib/hooks/useSocialChannels', () => ({
  useSocialChannels: () => ({channels: [{id: 'ig1', platform: 'INSTAGRAM', platformUserId: 'u1', displayName: 'Loja', username: 'loja', status: 'CONNECTED'}]}),
}));

const wrapper = ({children}: {children: React.ReactNode}) => (
  <SWRConfig value={{provider: () => new Map(), fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false, dedupingInterval: 0}}>{children}</SWRConfig>
);

const feedPage = {
  scope: {kind: 'all'},
  feeds: [{id: 'f1', title: 'Blog', url: 'https://example.com/feed', last_error: null, rss_feed_collection_id: null}],
  collections: [{id: 'c1', name: 'News', feeds_count: 1}],
  items: [{id: 'i1', rss_feed_id: 'f1', title: 'Big news', url: 'https://example.com/a', excerpt: 'It happened', image_url: null, author: null, published_at: '2026-12-01T10:00:00Z', feed: {id: 'f1', title: 'Blog', icon_url: null}}],
  nextCursor: null,
  last_refreshed_at: null,
  refreshing: false,
  limits: {max_feeds: 50, feeds_count: 1},
};

beforeEach(() => {
  installDomShims();
  mocks.fetch.mockReset();
});
afterEach(cleanup);

describe('ImportedCover', () => {
  it('draws the cover from the network address and links to the post', () => {
    render(<ImportedCover postId="p1" meta={{imported: {cover_url: 'https://cdn.example.com/c.jpg', permalink: 'https://ig/p/1'}}} platformUrl="https://ig/p/1" />);
    expect(screen.getByTestId('post-imported-image-p1').getAttribute('src')).toBe('https://cdn.example.com/c.jpg');
    expect(screen.getByTestId('post-imported-link-p1').getAttribute('href')).toBe('https://ig/p/1');
  });

  it('falls back to a placeholder with the link when the cover fails to load or there is none', async () => {
    const {rerender} = render(<ImportedCover postId="p1" meta={{imported: {cover_url: 'https://cdn.example.com/expired.jpg'}}} platformUrl="https://ig/p/1" />);
    screen.getByTestId('post-imported-image-p1').dispatchEvent(new Event('error'));
    await waitFor(() => expect(screen.getByTestId('post-imported-placeholder-p1')).toBeTruthy());
    expect(screen.getByTestId('post-imported-link-p1')).toBeTruthy();
    rerender(<ImportedCover postId="p2" meta={{imported: {cover_url: null}}} platformUrl="https://ig/p/2" />);
    expect(screen.getByTestId('post-imported-placeholder-p2')).toBeTruthy();
  });

  it('shows nothing when there is neither a cover nor a link', () => {
    const {container} = render(<ImportedCover postId="p3" meta={{}} platformUrl={null} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('FeedsPage', () => {
  it('lists the items of every feed, the collections and the limit, and saves an item as an idea', async () => {
    mocks.fetch.mockImplementation(async (method: string, path: string) => (method === 'POST' && path.includes('/idea') ? {success: true, data: {id: 'idea1'}} : {success: true, data: feedPage}));
    render(<FeedsPage />, {wrapper});
    expect(await screen.findByTestId('feed-item-i1')).toBeTruthy();
    expect(screen.getByTestId('feeds-limit').textContent).toContain('1');
    expect(screen.getByText('News')).toBeTruthy();
    await userEvent.click(screen.getByTestId('feed-item-save-i1'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', '/social/rss/items/i1/idea', undefined));
  });

  it('asks for a refresh of the scope', async () => {
    mocks.fetch.mockImplementation(async () => ({success: true, data: feedPage}));
    render(<FeedsPage />, {wrapper});
    await screen.findByTestId('feed-item-i1');
    await userEvent.click(screen.getByTestId('feeds-refresh'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', '/social/rss/refresh', {}));
  });
});

describe('RepurposePage', () => {
  const rows = [
    {id: 'r1', source_social_account_id: 'ig1', source_format: 'reel', publish_mode: 'publish', destinations: [{social_account_id: 'x', content_type: 'instagram_reel'}], status: 'draft', paused_reason: null, last_error: null},
    {id: 'r2', source_social_account_id: 'ig1', source_format: 'story', publish_mode: 'draft', destinations: [], status: 'paused', paused_reason: 'source_unavailable', last_error: 'boom'},
  ];

  it('shows the status, why a repurpose stopped and its last error, and offers only the transitions the status allows', async () => {
    mocks.fetch.mockImplementation(async () => ({success: true, data: rows}));
    render(<RepurposePage workspaceId="w1" />, {wrapper});
    expect(await screen.findByTestId('repurpose-r1')).toBeTruthy();
    expect(screen.getByTestId('repurpose-status-r1').textContent).toBeTruthy();
    expect(screen.getByTestId('repurpose-error-r2').textContent).toBe('boom');
    const draft = screen.getByTestId('repurpose-r1');
    expect(draft.textContent).toContain('Activate');
    expect(draft.textContent).not.toContain('Pause');
    expect(screen.getByTestId('repurpose-r2').textContent).toContain('Resume');
  });

  it('activates through the action route', async () => {
    mocks.fetch.mockImplementation(async (method: string) => ({success: true, data: method === 'GET' ? rows : rows[0]}));
    render(<RepurposePage workspaceId="w1" />, {wrapper});
    await screen.findByTestId('repurpose-r1');
    await userEvent.click(screen.getAllByText('Activate')[0]!);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', '/social/repurposes/r1/activate', undefined));
  });
});
