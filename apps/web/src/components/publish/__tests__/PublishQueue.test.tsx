import {cleanup, createEvent, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {PublishList, type PublishListProps} from '../board/PublishList';
import {card, channelHeader, listPage, makeActions, postItem, queueOf, renderWithActions, slot} from './publishHarness';
import {installDomShims} from './libraryFixtures';

const toast = vi.hoisted(() => ({success: vi.fn(), error: vi.fn()}));
vi.mock('sonner', () => ({toast}));

const NOW = new Date('2030-01-07T12:00:00Z');

beforeEach(() => {
  installDomShims();
  toast.error.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const q = (id: string, at: string, extra = {}) => card(id, {scheduledAt: at, calendarAt: at, ...extra});
const p1 = q('p1', '2030-01-09T09:00:00Z');
const p2 = q('p2', '2030-01-09T15:00:00Z');
const p3 = q('p3', '2030-01-10T09:00:00Z');

type Mount = {posts?: ReturnType<typeof card>[]; items?: ReturnType<typeof slot>[]; channelScope?: boolean; showSlots?: boolean; zone?: string; props?: Partial<PublishListProps>; queue?: Parameters<typeof queueOf>[1]; hasMore?: boolean};

function mount({posts = [p1, p2, p3], items = [], channelScope = true, showSlots = true, zone = 'UTC', props = {}, queue = {}, hasMore = false}: Mount = {}) {
  const handlers = {onReorder: vi.fn(async () => undefined), onMoveToSlot: vi.fn(async () => undefined), onMoveTop: vi.fn(), onNeedQueueDays: vi.fn(), onNewPost: vi.fn(), onSettled: vi.fn(), onLoadMore: vi.fn()};
  const page = listPage({channel: channelScope ? channelHeader() : null, queue: queueOf([...posts.map(postItem), ...items], queue, zone), hasQueueSlots: items.length > 0});
  const actions = makeActions();
  const view = renderWithActions(
    <PublishList page={page} tab="queue" timezone={zone} posts={posts} loading={false} hasMore={hasMore} loadingMore={false} showSlots={showSlots} filtered={false} hasChannels onConnect={vi.fn()} onInvite={vi.fn()} canInvite now={() => NOW} {...handlers} {...props} />,
    actions,
  );
  return {...view, ...handlers, actions};
}

const order = () => screen.getAllByTestId(/^post-card-p/).map(element => element.getAttribute('data-post-id'));
const open = async (id: string) => userEvent.click(screen.getByTestId(`post-card-menu-${id}`));
const slotsOnPage = () => document.querySelectorAll('[data-testid^="queue-slot-"]:not([data-testid^="queue-slot-new"]):not([data-testid^="queue-slot-icon"])');

// Ported from TryPost: tests/Browser/PublishQueueTest.php. Drag rows use drag events (the real pointer is in the manual script).
describe('slots and the scheduled list', () => {
  it('a slot opens the composer at that slot', async () => {
    const {onNewPost} = mount({posts: [p2], items: [slot('2030-01-09T10:00:00Z')]});
    const slotKey = `c1-${Date.parse('2030-01-09T10:00:00Z') / 1000}`;
    await userEvent.click(screen.getByTestId(`queue-slot-new-${slotKey}`));
    expect(onNewPost).toHaveBeenCalledWith({channelId: 'c1', at: '2030-01-09T10:00:00Z'});
    expect(screen.getByTestId(`queue-slot-new-${slotKey}`).getAttribute('aria-label')).toBe('Add a post to Loja on Instagram at 10:00 AM');
  });

  it('scheduled posts replace the slots with a list of only those posts on all channels', () => {
    mount({channelScope: false, items: [slot('2030-01-09T10:00:00Z')]});
    expect(order()).toEqual(['p1', 'p2', 'p3']);
    expect(slotsOnPage()).toHaveLength(0);
  });

  it('a channel queue interleaves its free posting times with its scheduled posts', () => {
    mount({items: [slot('2030-01-09T10:00:00Z'), slot('2030-01-09T12:00:00Z')]});
    const day = screen.getByTestId('queue-day-2030-01-09');
    const kinds = Array.from(day.querySelectorAll('[data-testid^="post-card-p"],[data-testid^="queue-slot-c1"]')).map(element => (element.getAttribute('data-testid')!.startsWith('post-card') ? 'post' : 'slot'));
    expect(kinds.filter(kind => kind === 'post' || kind === 'slot')).toEqual(['post', 'slot', 'slot', 'post']);
  });

  it('the posting times toggle hides every slot', () => {
    mount({items: [slot('2030-01-09T10:00:00Z')], showSlots: false});
    expect(slotsOnPage()).toHaveLength(0);
    expect(order()).toEqual(['p1', 'p2', 'p3']);
  });

  it('a far display time zone regroups slots under its own calendar day', () => {
    mount({posts: [p2], items: [slot('2030-01-09T22:30:00Z')], zone: 'Pacific/Auckland'});
    // 22:30 UTC on the 9th is 11:30 on the 10th in Auckland; the post at 15:00 UTC is 04:00 on the 10th.
    expect(screen.queryByTestId('queue-day-2030-01-09')).toBeNull();
    const day = screen.getByTestId('queue-day-2030-01-10');
    expect(within(day).getByTestId('post-card-p2')).toBeTruthy();
    expect(day.querySelector('[data-testid^="queue-slot-c1"]')).toBeTruthy();
  });

  it('more times extends the queue range', async () => {
    const {onNeedQueueDays} = mount({items: [slot('2030-01-10T12:00:00Z')], queue: {queueDays: 14, maxQueueDays: 90}});
    onNeedQueueDays.mockClear();
    await userEvent.click(screen.getByTestId('queue-more-times'));
    expect(onNeedQueueDays).toHaveBeenCalledWith(28);
  });

  it('free slots follow the loaded posts beyond the default range', () => {
    const far = q('far', '2030-01-30T09:00:00Z');
    const {onNeedQueueDays} = mount({posts: [p1, far], queue: {queueDays: 14, maxQueueDays: 90}});
    // The last loaded post is 23 days away: the timeline asks for 24 days (TryPost `neededDays`).
    expect(onNeedQueueDays).toHaveBeenCalledWith(24);
  });

  it('a publishing post waiting for a network limit shows when it retries', () => {
    mount({posts: [p1], queue: {publishing: [card('w1', {status: 'publishing', publishStatus: 'retrying', retryAt: '2030-01-07T14:00:00Z'})]}});
    expect(screen.getByTestId('post-limit-retry-w1').textContent).toContain('Retrying at 2:00 PM');
  });

  it('a publishing post sits in its own queue group and moves to sent once it settles', () => {
    const view = mount({posts: [p1], queue: {publishing: [card('w1', {status: 'publishing', publishStatus: 'publishing'})]}});
    const group = screen.getByTestId('queue-publishing');
    expect(group.textContent).toContain('Publishing now');
    expect(within(group).getByTestId('post-card-w1')).toBeTruthy();
    // Once it settles the next load has it in the sent tab and no longer in the queue.
    view.rerender(<span />);
    cleanup();
    mount({posts: [p1], queue: {publishing: []}});
    expect(screen.queryByTestId('queue-publishing')).toBeNull();
  });
});

describe('moving a queued post from its menu', () => {
  it('move down swaps a queued post with the next one', async () => {
    const {onReorder} = mount();
    await open('p1');
    await userEvent.click(await screen.findByTestId('post-move-down-p1'));
    expect(onReorder).toHaveBeenCalledWith('c1', ['p2', 'p1', 'p3']);
    await waitFor(() => expect(order()).toEqual(['p2', 'p1', 'p3']));
  });

  it('move down moves a queued post into the free posting time after it', async () => {
    const {onMoveToSlot} = mount({posts: [p1, p2], items: [slot('2030-01-09T12:00:00Z')]});
    await open('p1');
    await userEvent.click(await screen.findByTestId('post-move-down-p1'));
    expect(onMoveToSlot).toHaveBeenCalledWith('p1', {channelId: 'c1', at: '2030-01-09T12:00:00Z'});
  });

  it('move up moves a queued post into the free posting time before it', async () => {
    const {onMoveToSlot} = mount({posts: [p2], items: [slot('2030-01-09T12:00:00Z')]});
    await open('p2');
    await userEvent.click(await screen.findByTestId('post-move-up-p2'));
    expect(onMoveToSlot).toHaveBeenCalledWith('p2', {channelId: 'c1', at: '2030-01-09T12:00:00Z'});
  });

  it('move to top is disabled for the first post of the queue and enabled below it', async () => {
    mount();
    await open('p1');
    expect((await screen.findByTestId('post-move-top-p1')).getAttribute('aria-disabled') ?? (screen.getByTestId('post-move-top-p1') as HTMLElement).dataset.disabled).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await open('p2');
    expect((await screen.findByTestId('post-move-top-p2')).getAttribute('data-disabled')).toBeNull();
  });

  it('move to top is enabled when a free posting time comes before the post', async () => {
    const {onMoveTop} = mount({posts: [p1], items: [slot('2030-01-09T08:00:00Z')]});
    await open('p1');
    const item = await screen.findByTestId('post-move-top-p1');
    expect(item.getAttribute('data-disabled')).toBeNull();
    await userEvent.click(item);
    expect(onMoveTop).toHaveBeenCalledWith(expect.objectContaining({id: 'p1'}));
  });

  it('a stale reorder is rolled back and reported', async () => {
    const onReorder = vi.fn(async () => Promise.reject(new Error('The queue is being updated. Please try again.')));
    mount({props: {onReorder}});
    await open('p1');
    await userEvent.click(await screen.findByTestId('post-move-down-p1'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The queue is being updated. Please try again.', {id: 'queue-reorder-error-toast'}));
    expect(order()).toEqual(['p1', 'p2', 'p3']);
  });

  it('a network failure restores the original queue slot and reports the failed move', async () => {
    const onMoveToSlot = vi.fn(async () => Promise.reject(new Error('')));
    const {onSettled} = mount({posts: [p2], items: [slot('2030-01-09T12:00:00Z')], props: {onMoveToSlot}});
    const original = screen.getByTestId('post-time-p2').textContent;
    await open('p2');
    await userEvent.click(await screen.findByTestId('post-move-up-p2'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The queue is being updated. Please try again.', {id: 'queue-reorder-error-toast'}));
    expect(screen.getByTestId('post-time-p2').textContent).toBe(original);
    expect(onSettled).toHaveBeenCalled();
  });
});

describe('posts with their own time', () => {
  const custom = q('cu', '2030-01-09T12:00:00Z', {scheduleMode: 'custom'});

  it('move up moves a custom-time post into the free posting time before it', async () => {
    const {onMoveToSlot} = mount({posts: [custom], items: [slot('2030-01-09T10:00:00Z')]});
    await open('cu');
    await userEvent.click(await screen.findByTestId('post-move-up-cu'));
    expect(onMoveToSlot).toHaveBeenCalledWith('cu', {channelId: 'c1', at: '2030-01-09T10:00:00Z'});
  });

  it('move down moves a custom-time post into the free posting time after it', async () => {
    const {onMoveToSlot} = mount({posts: [custom], items: [slot('2030-01-09T14:00:00Z')]});
    await open('cu');
    await userEvent.click(await screen.findByTestId('post-move-down-cu'));
    expect(onMoveToSlot).toHaveBeenCalledWith('cu', {channelId: 'c1', at: '2030-01-09T14:00:00Z'});
  });

  it('move down skips a custom-time post on the way to a free posting time', async () => {
    const other = q('cu2', '2030-01-09T13:00:00Z', {scheduleMode: 'custom'});
    const {onMoveToSlot, onReorder} = mount({posts: [p1, other], items: [slot('2030-01-09T14:00:00Z')]});
    await open('p1');
    await userEvent.click(await screen.findByTestId('post-move-down-p1'));
    expect(onReorder).not.toHaveBeenCalled();
    expect(onMoveToSlot).toHaveBeenCalledWith('p1', {channelId: 'c1', at: '2030-01-09T14:00:00Z'});
  });

  it('move to top puts a custom-time post first in the queue', async () => {
    const {onMoveTop} = mount({posts: [p1, custom], items: []});
    await open('cu');
    const item = await screen.findByTestId('post-move-top-cu');
    expect(item.getAttribute('data-disabled')).toBeNull();
    await userEvent.click(item);
    expect(onMoveTop).toHaveBeenCalledWith(expect.objectContaining({id: 'cu'}));
  });

  it('with the posting times hidden, the ends of the queue cannot move past them', async () => {
    mount({posts: [p1, p2], items: [slot('2030-01-09T05:00:00Z'), slot('2030-01-10T05:00:00Z')], showSlots: false});
    await open('p2');
    // The hidden times are not steps of the page: the last post cannot move down past itself, nor the first one up.
    expect((await screen.findByTestId('post-move-down-p2')).getAttribute('data-disabled')).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    await open('p1');
    expect((await screen.findByTestId('post-move-up-p1')).getAttribute('data-disabled')).not.toBeNull();
  });

  it('on the list of all channels, the ends of the queue cannot move further and a custom-time post has no move actions', async () => {
    mount({posts: [p1, p2, custom], channelScope: false});
    await open('p1');
    expect((await screen.findByTestId('post-move-up-p1')).getAttribute('data-disabled')).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    await open('p2');
    expect((await screen.findByTestId('post-move-down-p2')).getAttribute('data-disabled')).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    await open('cu');
    await screen.findByTestId('post-duplicate-cu');
    expect(screen.queryByTestId('post-move-up-cu')).toBeNull();
  });

  it('with a label filter, move to top stays available on the first post shown', async () => {
    mount({props: {filtered: true}});
    await open('p1');
    const item = await screen.findByTestId('post-move-top-p1');
    expect(item.getAttribute('data-disabled')).toBeNull();
    expect(screen.getByTestId('post-move-up-p1').getAttribute('data-disabled')).not.toBeNull();
  });
});

describe('dragging a queued post', () => {
  // jsdom has no `DragEvent`: the pointer height is set on the event itself.
  const withY = (event: Event, clientY: number) => Object.defineProperty(event, 'clientY', {value: clientY});
  const dragOver = (target: Element, clientY: number) => {
    const event = createEvent.dragOver(target);
    withY(event, clientY);
    fireEvent(target, event);
  };

  it('dragging a queued post above another reorders the queue', async () => {
    const {onReorder} = mount();
    const moved = screen.getByTestId('queue-item-p3');
    fireEvent.dragStart(moved);
    const target = screen.getByTestId('queue-item-p1');
    dragOver(target, -10);
    expect(screen.getByTestId('queue-drop-indicator-p1').getAttribute('data-edge')).toBe('top');
    const drop = createEvent.drop(target);
    withY(drop, -10);
    fireEvent(target, drop);
    expect(onReorder).toHaveBeenCalledWith('c1', ['p3', 'p1', 'p2']);
  });

  it('dragging a post with its own time onto a free slot queues it at that slot', async () => {
    const custom = q('cu', '2030-01-09T12:00:00Z', {scheduleMode: 'custom'});
    const {onMoveToSlot} = mount({posts: [custom], items: [slot('2030-01-09T10:00:00Z')]});
    fireEvent.dragStart(screen.getByTestId('queue-item-cu'));
    const target = screen.getByTestId(`queue-slot-c1-${Date.parse('2030-01-09T10:00:00Z') / 1000}`);
    dragOver(target, 0);
    expect(target.getAttribute('data-drop-target')).not.toBeNull();
    fireEvent.drop(target);
    expect(onMoveToSlot).toHaveBeenCalledWith('cu', {channelId: 'c1', at: '2030-01-09T10:00:00Z'});
  });

  it('dropping a post on a slot taken meanwhile is rolled back and reported', async () => {
    const onMoveToSlot = vi.fn(async () => Promise.reject(new Error('That time is taken.')));
    mount({posts: [p2], items: [slot('2030-01-09T10:00:00Z')], props: {onMoveToSlot}});
    fireEvent.dragStart(screen.getByTestId('queue-item-p2'));
    fireEvent.drop(screen.getByTestId(`queue-slot-c1-${Date.parse('2030-01-09T10:00:00Z') / 1000}`));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('That time is taken.', {id: 'queue-reorder-error-toast'}));
    expect(screen.getByTestId('post-time-p2').textContent).toBe('3:00 PM');
  });

  it('dragging a queued post onto a later free slot keeps it there and leaves the others in place', async () => {
    const {onMoveToSlot, onReorder} = mount({posts: [p1, p2], items: [slot('2030-01-09T20:00:00Z')]});
    fireEvent.dragStart(screen.getByTestId('queue-item-p1'));
    fireEvent.drop(screen.getByTestId(`queue-slot-c1-${Date.parse('2030-01-09T20:00:00Z') / 1000}`));
    expect(onMoveToSlot).toHaveBeenCalledWith('p1', {channelId: 'c1', at: '2030-01-09T20:00:00Z'});
    expect(onReorder).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('post-time-p2').textContent).toBe('3:00 PM'));
    expect(screen.getByTestId('post-time-p1').textContent).toBe('8:00 PM');
  });

  it('a scheduled post sits between the free posting times and its drag handle shows in the gutter', () => {
    mount({items: [slot('2030-01-09T05:00:00Z'), slot('2030-01-09T20:00:00Z')]});
    const day = screen.getByTestId('queue-day-2030-01-09');
    const children = Array.from(day.querySelectorAll('[data-testid^="post-card-p"],[data-testid^="queue-slot-c1"]')).map(element => element.getAttribute('data-testid')!);
    expect(children[0]).toMatch(/^queue-slot/);
    expect(children.at(-1)).toMatch(/^queue-slot/);
    expect(screen.getByTestId('post-drag-handle-p1').getAttribute('class')).toContain('md:left-[79px]');
  });

  it('the all channels queue keeps its drag handle inline before the time', () => {
    mount({channelScope: false});
    expect(screen.getByTestId('post-drag-handle-p1').getAttribute('class')).toContain('md:-ms-5');
    expect(screen.getByTestId('post-drag-handle-p1').getAttribute('class')).not.toContain('left-[79px]');
  });
});
