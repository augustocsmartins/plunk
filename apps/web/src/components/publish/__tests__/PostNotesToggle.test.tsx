import {cleanup, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {PostDetailsDialog} from '../board/PostDetailsDialog';
import {installDomShims} from './libraryFixtures';
import {card, renderWithActions} from './publishHarness';

const mocks = vi.hoisted(() => ({fetch: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

beforeEach(() => {
  installDomShims();
  mocks.fetch.mockImplementation(async (_method: string, path: string) => (path.endsWith('/mentionables') ? {success: true, data: []} : {success: true, data: {data: [{id: 'n1', body: 'a', userId: 'u', mentions: [], parts: [{type: 'text', text: 'a'}], reactions: [], createdAt: '2030-01-01T10:00:00Z', updatedAt: '2030-01-01T10:00:00Z', user: null}], nextCursor: null, highlightedNoteId: null}}));
});
afterEach(() => {
  cleanup();
  mocks.fetch.mockReset();
});

// Ported from TryPost: tests/Browser/PostNotesTest.php (the toggle and its count) and PostDetailsDialogTest.php (the recurrence banner and approval in details).
describe('notes in the post details', () => {
  it('the notes toggle says whether it shows or hides the notes, and the count follows the thread', async () => {
    renderWithActions(<PostDetailsDialog post={card('p1', {status: 'draft', scheduleMode: null})} testKey="p1" timezone="UTC" open onOpenChange={() => undefined} />);
    const toggle = await screen.findByTestId('post-details-notes-toggle-p1');
    expect(toggle.textContent).toBe('Show notes');
    expect(mocks.fetch).not.toHaveBeenCalled();
    await userEvent.click(toggle);
    expect(toggle.textContent).toContain('Hide notes');
    await waitFor(() => expect(toggle.textContent).toContain('(1)'));
    await userEvent.click(toggle);
    expect(screen.queryByTestId('post-notes-p1')).toBeNull();
    expect(toggle.textContent).toContain('Show notes');
  });

  it('shows the recurrence banner and the approval actions of the post', async () => {
    const rule = {interval: 2, frequency: 'week', remaining: 3, originAt: null, anchorAt: null} as never;
    const view = renderWithActions(<PostDetailsDialog post={card('p2', {scheduleMode: 'custom', recurrence: rule})} testKey="p2" timezone="UTC" open onOpenChange={() => undefined} />);
    expect((await screen.findByTestId('post-recurrence-banner-p2')).textContent).toContain('3 left');
    view.unmount();
    renderWithActions(<PostDetailsDialog post={card('p3', {status: 'pending_approval', scheduleMode: 'queue', scheduledAt: null})} testKey="p3" timezone="UTC" open onOpenChange={() => undefined} />);
    expect(await screen.findByTestId('post-approval-p3')).toBeTruthy();
  });
});
