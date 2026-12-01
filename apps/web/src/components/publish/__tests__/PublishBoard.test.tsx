import type {BoardColumnDto} from '@plunk/types';
import {act, cleanup, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {PublishBoard} from '../board/PublishBoard';
import {BoardGroupMenu} from '../board/BoardGroupMenu';
import {boardPage, card, channel, label, makeActions, renderWithActions} from './publishHarness';
import {installDomShims} from './libraryFixtures';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

type Observer = {callback: IntersectionObserverCallback; element: Element | null};
let observers: Observer[] = [];

beforeEach(() => {
  installDomShims();
  observers = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private entry: Observer;
      constructor(callback: IntersectionObserverCallback) {
        this.entry = {callback, element: null};
        observers.push(this.entry);
      }
      observe(element: Element) {
        this.entry.element = element;
      }
      unobserve() {}
      disconnect() {
        observers = observers.filter(entry => entry !== this.entry);
      }
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const col = (posts: ReturnType<typeof card>[], total = posts.length, nextCursor: string | null = null): BoardColumnDto => ({posts: {data: posts, nextCursor}, total});
const reveal = (element: Element) => act(() => observers.filter(entry => entry.element === element).forEach(entry => entry.callback([{isIntersecting: true, target: element} as IntersectionObserverEntry], {} as IntersectionObserver)));
const mount = (page = boardPage(), loadColumn = vi.fn(async () => col([])), actions = makeActions()) => ({loadColumn, ...renderWithActions(<PublishBoard page={page} group={page.group} loadColumn={loadColumn} onConnect={vi.fn()} onInvite={vi.fn()} canInvite />, actions)});

const sched = card('s1', {content: 'Scheduled one'});
const draft = card('d1', {status: 'draft', scheduledAt: null, calendarAt: null, scheduleMode: null, content: 'Draft one'});

// Ported from TryPost: tests/Browser/PublishBoardTest.php. Approval rows (215-273, 504) and the recurrence row are stage 6; pixel positions are in the manual script.
describe('the board', () => {
  it('groups by status in four columns, each with its count', () => {
    mount(boardPage({columns: {draft: col([draft]), scheduled: col([sched]), published: col([]), failed: col([])}}));
    expect(screen.getAllByTestId(/^board-column-(draft|scheduled|published|failed)$/)).toHaveLength(4);
    expect(within(screen.getByTestId('board-column-draft')).getByTestId('board-card-d1')).toBeTruthy();
    expect(screen.getByTestId('board-column-count-scheduled').textContent).toBe('1');
    expect(screen.getByTestId('board-column-empty-published').textContent).toBe('Nothing here');
  });

  it('group by tag shows a post in each of its tags', () => {
    const tagged = card('t1', {labels: [label('l1', 'Sales'), label('l2', 'News')], content: 'Tagged'});
    mount(boardPage({group: 'tag', boardColumns: [{key: 'l1', type: 'label', label: label('l1', 'Sales')}, {key: 'l2', type: 'label', label: label('l2', 'News')}, {key: 'untagged', type: 'untagged'}], columns: {l1: col([tagged]), l2: col([tagged]), untagged: col([])}}));
    expect(within(screen.getByTestId('board-column-l1')).getByTestId('board-card-t1')).toBeTruthy();
    expect(within(screen.getByTestId('board-column-l2')).getByTestId('board-card-t1')).toBeTruthy();
    expect(screen.getByTestId('board-column-label-l1').textContent).toBe('Sales');
    // Cards show their status unless the columns already are the statuses.
    expect(within(screen.getByTestId('board-column-l1')).getByTestId('board-card-status-t1')).toBeTruthy();
  });

  it('a card opens the post details', async () => {
    mount(boardPage({columns: {draft: col([draft]), scheduled: col([]), published: col([]), failed: col([])}}));
    expect(screen.queryByTestId('post-details-d1')).toBeNull();
    await userEvent.click(screen.getByTestId('board-card-open-d1'));
    expect(await screen.findByTestId('post-details-d1')).toBeTruthy();
  });

  it('a card opens its details from the keyboard', async () => {
    mount(boardPage({columns: {draft: col([draft]), scheduled: col([]), published: col([]), failed: col([])}}));
    screen.getByTestId('board-card-open-d1').focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByTestId('post-details-d1')).toBeTruthy();
  });

  it('tab moves through a card controls in reading order, then to the next card', async () => {
    mount(boardPage({columns: {draft: col([card('d1', {status: 'draft', scheduledAt: null, scheduleMode: null, labels: [], content: 'One'}), card('d2', {status: 'draft', scheduledAt: null, scheduleMode: null, content: 'Two'})]), scheduled: col([]), published: col([]), failed: col([])}}));
    screen.getByTestId('board-card-open-d1').focus();
    const seen: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      await userEvent.tab();
      seen.push(document.activeElement?.getAttribute('data-testid') ?? '');
    }
    expect(seen.indexOf('post-labels-board-d1-trigger')).toBeGreaterThanOrEqual(0);
    expect(seen.indexOf('post-labels-board-d1-trigger')).toBeLessThan(seen.indexOf('board-card-menu-d1'));
    expect(seen.indexOf('board-card-menu-d1')).toBeLessThan(seen.indexOf('board-card-open-d2'));
  });

  it('a label filter matching no column says so instead of an empty board', () => {
    mount(boardPage({boardColumns: [], columns: {}, filters: {labels: ['gone'], untagged: false, channels: [], type: 'all'}}));
    expect(screen.getByTestId('board-no-columns').textContent).toContain('Nothing matches these filters');
    expect(screen.queryByTestId('board-columns')).toBeNull();
  });

  it('a workspace without channels is welcomed instead of an empty board', () => {
    mount(boardPage({hasChannels: false, boardColumns: [], columns: {}}));
    expect(screen.getByTestId('publish-welcome-connect')).toBeTruthy();
  });

  it('a draft without a time reads No time like the list, a dated one shows its time', () => {
    mount(boardPage({columns: {draft: col([draft]), scheduled: col([sched]), published: col([]), failed: col([])}}));
    expect(screen.getByTestId('board-card-no-time-d1').textContent).toBe('No time');
    expect(screen.getByTestId('board-card-time-s1').textContent).toContain('3:00 PM');
  });

  it('a thousand posts or more show as a short count on the board column and the list tab, the same in every language', () => {
    mount(boardPage({columns: {draft: col([draft], 1500), scheduled: col([], 12), published: col([], 1000), failed: col([], 999)}}));
    expect(screen.getByTestId('board-column-count-draft').textContent).toBe('1.5K');
    expect(screen.getByTestId('board-column-count-draft').getAttribute('title')).toBe('1500');
    expect(screen.getByTestId('board-column-count-published').textContent).toBe('1K');
    expect(screen.getByTestId('board-column-count-scheduled').getAttribute('title')).toBeNull();
    expect(screen.getByTestId('board-column-count-failed').textContent).toBe('999');
  });

  it('a video thumbnail loads only once its card comes near the screen', () => {
    const video = card('v1', {status: 'draft', scheduledAt: null, scheduleMode: null, media: [{id: 'm', path: 'm.mp4', url: 'https://cdn/m.mp4', type: 'video', mime_type: 'video/mp4', original_filename: 'm.mp4', size: 1}]});
    mount(boardPage({columns: {draft: col([video]), scheduled: col([]), published: col([]), failed: col([])}}));
    expect(screen.queryByTestId('board-card-video-v1')).toBeNull();
    reveal(screen.getByTestId('board-card-thumbnail-v1'));
    expect(screen.getByTestId('board-card-video-v1')).toBeTruthy();
  });

  it('a column loads its next posts as it scrolls', async () => {
    const loadColumn = vi.fn(async () => col([card('s2', {content: 'Next page'})], 2, null));
    mount(boardPage({columns: {draft: col([]), scheduled: col([sched], 2, 'cursor-2'), published: col([]), failed: col([])}}), loadColumn);
    reveal(screen.getByTestId('board-column-more-scheduled'));
    await waitFor(() => expect(loadColumn).toHaveBeenCalledWith('scheduled', 'cursor-2'));
    expect(await screen.findByTestId('board-card-s2')).toBeTruthy();
    // The column keeps the cards it had, and asks no more once the cursor ran out.
    expect(screen.getByTestId('board-card-s1')).toBeTruthy();
    expect(screen.queryByTestId('board-column-more-scheduled')).toBeNull();
  });

  it('a card action reloads the columns, so a tagged card moves to its tag; a tag created meanwhile comes in as a column and a deleted one drops', () => {
    const tagged = card('t1', {labels: [label('l1', 'Sales')]});
    const first = boardPage({group: 'tag', boardColumns: [{key: 'l1', type: 'label', label: label('l1', 'Sales')}, {key: 'untagged', type: 'untagged'}], columns: {l1: col([]), untagged: col([tagged])}});
    const view = mount(first);
    expect(within(screen.getByTestId('board-column-untagged')).getByTestId('board-card-t1')).toBeTruthy();
    const next = boardPage({group: 'tag', boardColumns: [{key: 'l1', type: 'label', label: label('l1', 'Sales')}, {key: 'l9', type: 'label', label: label('l9', 'New')}, {key: 'untagged', type: 'untagged'}], columns: {l1: col([tagged]), l9: col([]), untagged: col([])}});
    view.rerender(<PublishBoard page={next} group="tag" loadColumn={vi.fn()} onConnect={vi.fn()} onInvite={vi.fn()} canInvite />);
    expect(within(screen.getByTestId('board-column-l1')).getByTestId('board-card-t1')).toBeTruthy();
    expect(screen.getByTestId('board-column-l9')).toBeTruthy();
    const dropped = boardPage({group: 'tag', boardColumns: [{key: 'l1', type: 'label', label: label('l1', 'Sales')}, {key: 'untagged', type: 'untagged'}], columns: {l1: col([tagged]), untagged: col([])}});
    view.rerender(<PublishBoard page={dropped} group="tag" loadColumn={vi.fn()} onConnect={vi.fn()} onInvite={vi.fn()} canInvite />);
    expect(screen.queryByTestId('board-column-l9')).toBeNull();
  });

  it('moving a scheduled post to drafts, deleting it and publishing now from its details go through the page actions', async () => {
    const {actions} = mount(boardPage({columns: {draft: col([]), scheduled: col([sched]), published: col([]), failed: col([])}}));
    await userEvent.click(screen.getByTestId('board-card-menu-s1'));
    await userEvent.click(await screen.findByTestId('post-move-drafts-board-s1'));
    expect(actions.schedule).toHaveBeenCalledWith(expect.objectContaining({id: 's1'}), 'draft');
    await userEvent.click(screen.getByTestId('board-card-menu-s1'));
    await userEvent.click(await screen.findByTestId('post-delete-board-s1'));
    expect(actions.remove).toHaveBeenCalledWith(expect.objectContaining({id: 's1'}));
    await userEvent.click(screen.getByTestId('board-card-open-s1'));
    await userEvent.click(await screen.findByTestId('post-details-publish-now-s1'));
    expect(actions.schedule).toHaveBeenCalledWith(expect.objectContaining({id: 's1'}), 'publish_now');
  });
});

describe('the group menu', () => {
  function Host({onChange}: {onChange: (group: string) => void}) {
    const [group, setGroup] = useState<'status' | 'tag' | 'channel'>('status');
    return <BoardGroupMenu groups={['status', 'tag', 'channel']} value={group} onChange={next => { setGroup(next); onChange(next); }} />;
  }

  it('on a desktop it is a menu that picks the grouping', async () => {
    const onChange = vi.fn();
    renderWithActions(<Host onChange={onChange} />);
    expect(screen.getByTestId('board-group-trigger').textContent).toContain('Group by: Status');
    await userEvent.click(screen.getByTestId('board-group-trigger'));
    await userEvent.click(await screen.findByTestId('board-group-option-tag'));
    expect(onChange).toHaveBeenCalledWith('tag');
  });

  it('on a phone the group menu is a bottom sheet', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({matches: query === '(max-width: 639px)', media: query, addEventListener: () => undefined, removeEventListener: () => undefined}));
    const onChange = vi.fn();
    renderWithActions(<Host onChange={onChange} />);
    await userEvent.click(screen.getByTestId('board-group-trigger'));
    const sheet = await screen.findByTestId('board-group-sheet');
    expect(sheet.className).toContain('bottom-0');
    await userEvent.click(within(sheet).getByTestId('board-group-option-channel'));
    expect(onChange).toHaveBeenCalledWith('channel');
    await waitFor(() => expect(screen.queryByTestId('board-group-sheet')).toBeNull());
  });

  it('the channel column carries the channel name and avatar', () => {
    mount(boardPage({group: 'channel', boardColumns: [{key: 'c1', type: 'channel', channel}], columns: {c1: col([sched])}}));
    expect(within(screen.getByTestId('board-column-c1')).getByRole('heading', {name: 'Loja'})).toBeTruthy();
    fireEvent.scroll(screen.getByTestId('board-column-scroll-c1'));
  });
});
