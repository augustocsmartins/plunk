import {cleanup, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {PostCard} from '../board/PostCard';
import {PostDetailsDialog} from '../board/PostDetailsDialog';
import {card, makeActions, renderWithActions} from './publishHarness';
import {installDomShims} from './libraryFixtures';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

beforeEach(() => installDomShims());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sent = (id: string, overrides = {}) => card(id, {status: 'published', publishStatus: 'published', publishedAt: '2030-01-05T10:00:00Z', scheduledAt: null, calendarAt: '2030-01-05T10:00:00Z', platformUrl: 'https://instagram.com/p/x', scheduleMode: null, ...overrides});
const image = (id: string, extra = {}) => ({id, path: `m/${id}.jpg`, url: `https://cdn/${id}.jpg`, type: 'image' as const, mime_type: 'image/jpeg', original_filename: `${id}.jpg`, size: 10, ...extra});

// Ported from TryPost: tests/Browser/PostDetailsDialogTest.php and PostDetailsGroupTest.php. Rows 123 (Google review) and the metrics rows are stage 5/6.
describe('the post details dialog', () => {
  it('clicking a sent card opens the post details, and so does the menu', async () => {
    renderWithActions(<PostCard post={sent('s1', {content: 'Sent text'})} tab="sent" displayTimezone="UTC" />);
    await userEvent.click(screen.getByTestId('post-open-s1'));
    expect(await screen.findByTestId('post-details-s1')).toBeTruthy();
    expect(screen.getByTestId('post-details-text-s1').textContent).toBe('Sent text');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('post-details-s1')).toBeNull());
    await userEvent.click(screen.getByTestId('post-card-menu-s1'));
    await userEvent.click(await screen.findByTestId('post-details-open-s1'));
    expect(await screen.findByTestId('post-details-s1')).toBeTruthy();
  });

  it('the post details deep link opens the dialog on the sent tab', async () => {
    renderWithActions(<PostDetailsDialog post={sent('s1')} testKey="s1" timezone="UTC" open onOpenChange={() => undefined} />);
    expect(await screen.findByTestId('post-details-s1')).toBeTruthy();
    expect(screen.getByTestId('post-details-status-s1').textContent).toContain('Published');
    expect(screen.getByTestId('post-details-time-s1').textContent).toContain('Published on');
  });

  it('the details media sits below the text in a single scrollable row', async () => {
    const media = [image('a'), image('b'), image('c')];
    renderWithActions(<PostDetailsDialog post={sent('s1', {media, content: 'Caption'})} testKey="s1" timezone="UTC" open onOpenChange={() => undefined} />);
    const text = await screen.findByTestId('post-details-text-s1');
    const strip = screen.getByTestId('post-details-media-s1');
    expect(text.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(strip.className).toContain('overflow-x-auto');
    expect(strip.className).not.toContain('flex-wrap');
    expect(within(strip).getAllByRole('button')).toHaveLength(3);
  });

  it('the details media strip opens the same lightbox', async () => {
    renderWithActions(<PostDetailsDialog post={sent('s1', {media: [image('a'), image('b')]})} testKey="s1" timezone="UTC" open onOpenChange={() => undefined} />);
    await userEvent.click(await screen.findByTestId('post-details-media-item-s1-1'));
    expect(await screen.findByTestId('media-lightbox-stage')).toBeTruthy();
  });

  it('a publishing post shows a spinning status in its details', async () => {
    renderWithActions(<PostDetailsDialog post={card('p1', {status: 'publishing', publishStatus: 'publishing'})} testKey="p1" timezone="UTC" open onOpenChange={() => undefined} />);
    const badge = await screen.findByTestId('post-details-status-p1');
    expect(badge.textContent).toContain('Publishing');
    expect(badge.querySelector('svg')?.getAttribute('class')).toContain('animate-spin');
  });

  it('the details of a sent thread show every post of the thread with its own media', async () => {
    const post = sent('s1', {content: 'Opening', media: [image('a')], meta: {thread_replies: [{text: 'Second', media: [image('b')]}, {text: 'Third', media: []}]}});
    renderWithActions(<PostDetailsDialog post={post} testKey="s1" timezone="UTC" open onOpenChange={() => undefined} />);
    const thread = await screen.findByTestId('post-details-thread-s1');
    expect(within(thread).getByTestId('post-details-thread-post-s1-0').textContent).toContain('Opening');
    expect(within(thread).getByTestId('post-details-thread-post-s1-1').textContent).toContain('Second');
    expect(within(within(thread).getByTestId('post-details-thread-post-s1-1')).getAllByRole('button')).toHaveLength(1);
    expect(within(thread).getByTestId('post-details-thread-post-s1-2').textContent).toContain('Third');
  });

  it('a details action reloads through the page actions and publishing now hands the post to them', async () => {
    const {actions} = renderWithActions(<PostDetailsDialog post={card('p1')} testKey="p1" timezone="UTC" open onOpenChange={() => undefined} />);
    await userEvent.click(await screen.findByTestId('post-details-publish-now-p1'));
    expect(actions.schedule).toHaveBeenCalledWith(expect.objectContaining({id: 'p1'}), 'publish_now');
  });
});

describe('the posts created together', () => {
  const group = [card('g1', {groupPostsCount: 2, content: 'First text', platform: 'INSTAGRAM'}), card('g2', {groupPostsCount: 2, content: 'Second text', platform: 'FACEBOOK', socialAccountId: 'c2', socialAccount: {id: 'c2', platform: 'FACEBOOK', username: 'page', displayName: 'Page', avatarUrl: null, status: 'CONNECTED', timezone: 'UTC', hasPostingSchedule: true}})];

  it('post details lists the posts created together and switches between them', async () => {
    const actions = makeActions({loadGroup: vi.fn(async () => group)});
    renderWithActions(<PostDetailsDialog post={group[0]!} testKey="g1" timezone="UTC" open onOpenChange={() => undefined} />, actions);
    const rail = await screen.findByTestId('post-details-rail-g1');
    expect(rail.textContent).toContain('Channels (2)');
    expect(within(rail).getByTestId('post-details-rail-item-g1').getAttribute('aria-current')).toBe('true');
    await userEvent.click(within(rail).getByTestId('post-details-rail-item-g2'));
    expect(screen.getByTestId('post-details-text-g2').textContent).toBe('Second text');
    expect(within(rail).getByTestId('post-details-rail-item-g2').getAttribute('aria-current')).toBe('true');
  });

  it('post details of a post created alone has no rail', async () => {
    const actions = makeActions();
    renderWithActions(<PostDetailsDialog post={card('p1', {groupPostsCount: 1})} testKey="p1" timezone="UTC" open onOpenChange={() => undefined} />, actions);
    await screen.findByTestId('post-details-p1');
    expect(screen.queryByTestId('post-details-rail-p1')).toBeNull();
    expect(screen.queryByTestId('post-details-rail-loading-p1')).toBeNull();
    expect(actions.loadGroup).not.toHaveBeenCalled();
  });

  it('the channels rail stays in place while only the post details scroll', async () => {
    renderWithActions(<PostDetailsDialog post={group[0]!} testKey="g1" timezone="UTC" open onOpenChange={() => undefined} />, makeActions({loadGroup: vi.fn(async () => group)}));
    const rail = await screen.findByTestId('post-details-rail-g1');
    const body = screen.getByTestId('post-details-body-g1');
    // The rail and the body are siblings, each its own scroll box: only the body scrolls with the details (pixels: manual script).
    expect(rail.parentElement).toBe(body.parentElement);
    expect(body.className).toContain('sm:overflow-y-auto');
    expect(rail.className).toContain('sm:overflow-y-auto');
  });
});
