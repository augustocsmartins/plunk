import {cleanup, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {PostCardLabels} from '../board/PostCardLabels';
import {PostCard} from '../board/PostCard';
import {card, label, makeActions, renderWithActions} from './publishHarness';
import {installDomShims} from './libraryFixtures';

const toast = vi.hoisted(() => ({success: vi.fn(), error: vi.fn()}));
vi.mock('sonner', () => ({toast}));

beforeEach(() => {
  installDomShims();
  toast.error.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sales = label('l1', 'Sales', '#FDE68A');
const news = label('l2', 'News', '#BFDBFE');

// Ported from TryPost: tests/Browser/PostCardLabelsTest.php. Rows 89 and 197 belong to the Google block (F); 152 is a page-level rule (manual script).
describe('the labels of a card', () => {
  it('a draft card clears every label with clear all', async () => {
    const actions = makeActions({labels: [sales, news]});
    renderWithActions(<PostCardLabels postId="d1" labels={[sales, news]} testKey="d1" />, actions);
    expect(screen.getByTestId('post-label-chip-d1-l1')).toBeTruthy();
    await userEvent.click(screen.getByTestId('post-labels-d1-trigger'));
    await userEvent.click(await screen.findByTestId('post-labels-d1-clear'));
    expect(actions.setLabels).toHaveBeenCalledWith('d1', []);
    await waitFor(() => expect(screen.queryByTestId('post-label-chip-d1-l1')).toBeNull());
  });

  it('assigns and unassigns a label from its picker', async () => {
    const actions = makeActions({labels: [sales, news]});
    renderWithActions(<PostCardLabels postId="p1" labels={[sales]} testKey="p1" />, actions);
    await userEvent.click(screen.getByTestId('post-labels-p1-trigger'));
    await userEvent.click(await screen.findByTestId('post-labels-p1-checkbox-l2'));
    expect(actions.setLabels).toHaveBeenLastCalledWith('p1', ['l1', 'l2']);
    expect(screen.getByTestId('post-label-chip-p1-l2')).toBeTruthy();
    await userEvent.click(screen.getByTestId('post-labels-p1-checkbox-l1'));
    expect(actions.setLabels).toHaveBeenLastCalledWith('p1', ['l2']);
  });

  it('a rejected change rolls the card back and shows an error', async () => {
    const actions = makeActions({labels: [sales, news], setLabels: vi.fn(async () => Promise.reject(new Error('no')))});
    renderWithActions(<PostCardLabels postId="p1" labels={[sales]} testKey="p1" />, actions);
    await userEvent.click(screen.getByTestId('post-labels-p1-trigger'));
    await userEvent.click(await screen.findByTestId('post-labels-p1-checkbox-l2'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't update labels. Try again.", {id: 'post-labels-error-toast'}));
    expect(screen.queryByTestId('post-label-chip-p1-l2')).toBeNull();
    expect(screen.getByTestId('post-label-chip-p1-l1')).toBeTruthy();
  });

  it('a label shows its name as typed on its own color, in a chip as tall as the label button beside it', () => {
    renderWithActions(<PostCardLabels postId="p1" labels={[label('l3', 'New Arrivals', '#FDE68A')]} testKey="p1" />, makeActions({labels: []}));
    const chip = screen.getByTestId('post-label-chip-p1-l3');
    expect(chip.textContent).toBe('New Arrivals');
    expect(chip.style.backgroundColor).not.toBe('');
    // The chip is h-6, the edit button beside it size-6: the same 24px height.
    expect(chip.className).toContain('h-6');
    expect(screen.getByTestId('post-labels-p1-edit').className).toContain('size-6');
  });

  it('shows three chips and +N for the rest; viewers who cannot edit see them without the picker', () => {
    const many = [1, 2, 3, 4, 5].map(index => label(`m${index}`, `M${index}`));
    renderWithActions(<PostCardLabels postId="p1" labels={many} testKey="p1" />, makeActions({canCreatePost: false}));
    expect(screen.getAllByTestId(/^post-label-chip-p1-/)).toHaveLength(3);
    expect(screen.getByText('+2')).toBeTruthy();
    expect(screen.queryByTestId('post-labels-p1-trigger')).toBeNull();
  });
});

describe('the footer of a card (PostCardFooterTest)', () => {
  it('a draft drops its status on the drafts tab, a failed one keeps it; the footer is the muted panel', () => {
    renderWithActions(<PostCard post={card('d1', {status: 'draft', scheduledAt: null, calendarAt: null, scheduleMode: null})} tab="drafts" displayTimezone="UTC" />);
    expect(screen.queryByTestId('post-status-d1')).toBeNull();
    expect(screen.getByTestId('post-footer-d1').className).toContain('rounded-xl');
    expect(screen.getByTestId('post-footer-d1').className).toContain('bg-neutral-50');
    cleanup();
    renderWithActions(<PostCard post={card('f1', {status: 'failed', publishStatus: 'failed', scheduleMode: null})} tab="sent" displayTimezone="UTC" />);
    expect(screen.getByTestId('post-failure-f1')).toBeTruthy();
  });
});
