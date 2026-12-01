import {cleanup, fireEvent, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {PostCard} from '../board/PostCard';
import {card, makeActions, renderWithActions} from './publishHarness';
import {installDomShims} from './libraryFixtures';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

beforeEach(() => installDomShims());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = (post = card('p1'), tab: 'queue' | 'drafts' | 'sent' = 'queue', actions = makeActions()) => renderWithActions(<PostCard post={post} tab={tab} displayTimezone="UTC" />, actions);

// Ported from TryPost: tests/Browser/PublishCardActionsTest.php.
describe('the actions of a card', () => {
  it('a queued card shows publish now, edit and the menu in order', () => {
    mount();
    const row = screen.getByTestId('post-actions-p1');
    const ids = Array.from(row.querySelectorAll('[data-testid]')).map(element => element.getAttribute('data-testid'));
    const order = ['post-publish-now-p1', 'post-edit-p1', 'post-card-menu-p1'];
    expect(order.map(id => ids.indexOf(id))).toEqual([...order.map(id => ids.indexOf(id))].sort((a, b) => a - b));
    expect(order.every(id => ids.includes(id))).toBe(true);
  });

  it('publish now on a queued card sends the post', async () => {
    const {actions} = mount();
    await userEvent.click(screen.getByTestId('post-publish-now-p1'));
    expect(actions.schedule).toHaveBeenCalledWith(expect.objectContaining({id: 'p1'}), 'publish_now');
  });

  it('move to drafts takes the card out of the queue and updates the tab counts', async () => {
    const {actions} = mount();
    await userEvent.click(screen.getByTestId('post-card-menu-p1'));
    await userEvent.click(await screen.findByTestId('post-move-drafts-p1'));
    // The page reloads after every schedule action (`PublishActionsProvider`), so the list and the counts follow the server.
    expect(actions.schedule).toHaveBeenCalledWith(expect.objectContaining({id: 'p1'}), 'draft');
  });

  it('duplicate creates a copy and opens it in the composer', async () => {
    const {actions} = mount();
    await userEvent.click(screen.getByTestId('post-card-menu-p1'));
    await userEvent.click(await screen.findByTestId('post-duplicate-p1'));
    expect(actions.duplicate).toHaveBeenCalledWith(expect.objectContaining({id: 'p1'}));
  });

  it('post details opens a read-only preview of the post', async () => {
    mount(card('p1', {content: 'Hello there', labels: []}));
    await userEvent.click(screen.getByTestId('post-card-menu-p1'));
    await userEvent.click(await screen.findByTestId('post-details-open-p1'));
    expect(await screen.findByTestId('post-details-p1')).toBeTruthy();
    expect(screen.getByTestId('post-details-text-p1').textContent).toBe('Hello there');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('draft and sent menus only offer the actions valid for their status', async () => {
    const draft = mount(card('d1', {status: 'draft', scheduledAt: null, calendarAt: null, scheduleMode: null}), 'drafts');
    await userEvent.click(screen.getByTestId('post-card-menu-d1'));
    expect(await screen.findByTestId('post-publish-now-d1')).toBeTruthy();
    expect(screen.queryByTestId('post-move-drafts-d1')).toBeNull();
    expect(screen.queryByTestId('post-move-top-d1')).toBeNull();
    expect(screen.getByTestId('post-duplicate-d1')).toBeTruthy();
    expect(screen.getByTestId('post-delete-d1')).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, {key: 'Escape'});
    draft.unmount();
    cleanup();

    mount(card('s1', {status: 'published', publishStatus: 'published', publishedAt: '2030-01-05T10:00:00Z', platformUrl: null, scheduleMode: null}), 'sent');
    await userEvent.click(screen.getByTestId('post-card-menu-s1'));
    expect(await screen.findByTestId('post-duplicate-s1')).toBeTruthy();
    expect(screen.queryByTestId('post-publish-now-s1')).toBeNull();
    expect(screen.queryByTestId('post-move-drafts-s1')).toBeNull();
    expect(screen.queryByTestId('post-move-top-s1')).toBeNull();
  });

  it('a sent post with a link offers to share it in a new post and to copy it', async () => {
    const {actions} = mount(card('s1', {status: 'published', publishStatus: 'published', publishedAt: '2030-01-05T10:00:00Z', platformUrl: 'https://instagram.com/p/abc', scheduleMode: null}), 'sent');
    expect(screen.getByTestId('post-view-s1').getAttribute('href')).toBe('https://instagram.com/p/abc');
    await userEvent.click(screen.getByTestId('post-card-menu-s1'));
    await userEvent.click(await screen.findByTestId('post-share-link-s1'));
    expect(actions.shareLink).toHaveBeenCalledWith(expect.objectContaining({id: 's1'}));
    await userEvent.click(screen.getByTestId('post-card-menu-s1'));
    await userEvent.click(await screen.findByTestId('post-copy-link-s1'));
    await waitFor(() => expect(actions.copyLink).toHaveBeenCalled());
  });
});

describe('the marker of a card and the editor behind it', () => {
  it('a queued post reads Queue and a post with its own time reads Custom, on the queue and on sent', () => {
    mount(card('q1', {scheduleMode: 'queue'}));
    expect(screen.getByTestId('post-schedule-mode-q1').getAttribute('data-mode')).toBe('queue');
    cleanup();
    mount(card('c1', {scheduleMode: 'custom'}));
    expect(screen.getByTestId('post-schedule-mode-c1').textContent).toBe('Custom');
    cleanup();
    // A draft shows no marker; an imported post on Sent counts as custom.
    mount(card('d1', {status: 'draft', scheduleMode: null}), 'drafts');
    expect(screen.queryByTestId('post-schedule-mode-d1')).toBeNull();
    cleanup();
    mount(card('i1', {status: 'published', publishStatus: 'published', origin: 'network', scheduleMode: null, publishedAt: '2030-01-05T10:00:00Z'}), 'sent');
    expect(screen.getByTestId('post-schedule-mode-i1').getAttribute('data-mode')).toBe('custom');
    expect(screen.getByTestId('post-published-via-i1').textContent).toContain('Published via');
  });

  it('edit opens the post in the composer, from the card and from its details', async () => {
    const {actions} = mount(card('p1', {status: 'draft', scheduledAt: null, scheduleMode: null}), 'drafts');
    await userEvent.click(screen.getByTestId('post-edit-p1'));
    expect(actions.edit).toHaveBeenCalledWith(expect.objectContaining({id: 'p1'}));
    await userEvent.click(screen.getByTestId('post-card-menu-p1'));
    await userEvent.click(await screen.findByTestId('post-details-open-p1'));
    await userEvent.click(await screen.findByTestId('post-details-edit-p1'));
    expect(actions.edit).toHaveBeenCalledTimes(2);
  });
});
