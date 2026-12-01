import {cleanup, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {PostCard} from '../board/PostCard';
import {card, renderWithActions} from './publishHarness';
import {installDomShims} from './libraryFixtures';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

beforeEach(() => installDomShims());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Ported from TryPost: tests/Browser/DeletedOnNetworkCardTest.php.
describe('a post deleted on the network', () => {
  it('shows as deleted and offers no link to it', async () => {
    renderWithActions(<PostCard post={card('p1', {status: 'published', publishStatus: 'deleted', publishedAt: '2030-01-05T10:00:00Z', scheduledAt: null, platformUrl: 'https://instagram.com/p/gone', scheduleMode: null})} tab="sent" displayTimezone="UTC" />);
    const badge = screen.getByTestId('post-deleted-on-network-p1');
    expect(badge.textContent).toContain('Deleted');
    expect(screen.queryByTestId('post-view-p1')).toBeNull();
    expect(screen.queryByTestId('post-status-p1')).toBeNull();
    await userEvent.click(badge);
    expect((await screen.findByTestId('post-deleted-on-network-popover-p1')).textContent).toContain('Deleted on Instagram');
    expect(screen.getByTestId('post-deleted-on-network-hint-p1').textContent).toContain('no longer available');
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByTestId('post-card-menu-p1'));
    await screen.findByTestId('post-duplicate-p1');
    expect(screen.queryByTestId('post-share-link-p1')).toBeNull();
    expect(screen.queryByTestId('post-copy-link-p1')).toBeNull();
  });

  it('a post still publishing is never shown as deleted, even when the network side says so', () => {
    renderWithActions(<PostCard post={card('p1', {status: 'publishing', publishStatus: 'deleted'})} tab="queue" displayTimezone="UTC" />);
    expect(screen.queryByTestId('post-deleted-on-network-p1')).toBeNull();
    expect(screen.getByTestId('post-publishing-p1')).toBeTruthy();
  });
});
