import {cleanup, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {baseState, fireEvent, Harness, makeServer, NOW, post, render} from './calendarHarness';
import {installDomShims} from './libraryFixtures';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('../../../lib/network', () => ({network: {fetch: vi.fn()}}));

beforeEach(() => {
  installDomShims();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const at = (iso: string, overrides: Parameters<typeof post>[1] = {}) => ({scheduledAt: iso, calendarAt: iso, ...overrides});
const chip = (id: string) => screen.getByTestId(`calendar-post-${id}`);

// Ported from TryPost: tests/Browser/CalendarPageTest.php. The pixel geometry (widths, heights, slide timing) is in the manual script (G1).
describe('the week grid', () => {
  it('places posts in their hour row, stacked as compact rows when they share it', () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z')), post('b', at('2030-01-09T15:30:00Z')), post('c', at('2030-01-10T09:00:00Z'))]);
    render(<Harness server={server} />);
    const row = screen.getByTestId('calendar-slot-2030-01-09-15');
    expect(within(row).getByTestId('calendar-post-a')).toBeTruthy();
    expect(within(row).getByTestId('calendar-post-b')).toBeTruthy();
    expect(within(row).getByTestId('calendar-post-a').className).toContain('w-full');
    expect(within(screen.getByTestId('calendar-slot-2030-01-10-09')).getByTestId('calendar-post-c').className).toContain('flex-1');
    expect(screen.getByTestId('calendar-slot-2030-01-09-14').querySelector('[data-testid^="calendar-post-"]')).toBeNull();
  });

  it('has seven columns, 24 rows each, no now line, and scrolls to the current hour', () => {
    render(<Harness server={makeServer([])} />);
    expect(screen.getAllByTestId(/^calendar-column-/)).toHaveLength(7);
    expect(screen.getAllByTestId(/^calendar-slot-2030-01-07-\d\d$/)).toHaveLength(24);
    expect(document.querySelector('[data-testid*="now-line"]')).toBeNull();
    expect((screen.getByTestId('calendar-time-grid') as HTMLElement).scrollTop).toBe(12 * 106);
    expect(screen.getByTestId('calendar-column-2030-01-07').className).toContain('text-primary');
  });

  it('honours the display time zone: posts sit in the hour of that zone, with its clock', () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))], 'America/Sao_Paulo');
    render(<Harness server={server} zone="America/Sao_Paulo" />);
    const row = screen.getByTestId('calendar-slot-2030-01-09-12');
    expect(within(row).getByTestId('calendar-post-a').textContent).toContain('12:00 PM');
  });

  it('an overflowing week hour expands in place', async () => {
    const posts = ['a', 'b', 'c', 'd', 'e'].map((id, index) => post(id, at(`2030-01-09T15:${String(index * 10).padStart(2, '0')}:00Z`)));
    render(<Harness server={makeServer(posts)} />);
    const row = screen.getByTestId('calendar-slot-2030-01-09-15');
    expect(within(row).getAllByTestId(/^calendar-post-[a-e]$/)).toHaveLength(2);
    await userEvent.setup().click(screen.getByTestId('calendar-more-2030-01-09-15'));
    expect(within(row).getAllByTestId(/^calendar-post-[a-e]$/)).toHaveLength(5);
    expect(screen.queryByTestId('calendar-more-2030-01-09-15')).toBeNull();
    expect(within(row).getAllByTestId(/^calendar-post-[a-e]$/)[0]!.parentElement!.className).toContain('overflow-y-auto');
  });

  it('shades past hours and offers New Post only on hours still ahead', () => {
    render(<Harness server={makeServer([])} />);
    expect(screen.getByTestId('calendar-slot-2030-01-07-09').className).toContain('bg-neutral-100');
    expect(screen.queryByTestId('calendar-add-2030-01-07-09')).toBeNull();
    expect(screen.getByTestId('calendar-add-2030-01-09-09')).toBeTruthy();
  });

  it('the hour skipped by the start of daylight saving is not highlighted and offers no new post', () => {
    const early = new Date('2030-03-01T12:00:00Z');
    const server = makeServer([]);
    render(<Harness server={server} zone="America/New_York" now={early} />);
    // The page for that week: Mar 10 is a Sunday; the harness shows the week of Jan 7, so open a days view on the 10th instead.
    cleanup();
    const view = server.view();
    view.view = 'days';
    view.currentDay = '2030-03-10';
    server.view = () => view;
    render(<Harness server={server} zone="America/New_York" now={early} state={baseState({view: 'days', day: '2030-03-10'})} />);
    const skipped = screen.getByTestId('calendar-slot-2030-03-10-02');
    expect(skipped.getAttribute('data-calendar-drop')).toBeNull();
    expect(screen.queryByTestId('calendar-add-2030-03-10-02')).toBeNull();
    expect(screen.getByTestId('calendar-slot-2030-03-10-03').getAttribute('data-calendar-drop')).toMatch(/^hour-/);
    expect(screen.getByTestId('calendar-add-2030-03-10-03')).toBeTruthy();
  });

  it('shows three columns in the days view, offered only by the phone picker', async () => {
    const server = makeServer([]);
    const view = server.view();
    view.view = 'days';
    server.view = () => view;
    const {rerender: _ } = render(<Harness server={server} state={baseState({view: 'days'})} isDesktop={false} />);
    expect(screen.getAllByTestId(/^calendar-column-/)).toHaveLength(3);
    await userEvent.setup().click(screen.getByTestId('calendar-period-trigger'));
    expect(screen.getByTestId('calendar-view-days')).toBeTruthy();
    cleanup();
    render(<Harness server={makeServer([])} />);
    await userEvent.setup().click(screen.getByTestId('calendar-view-trigger'));
    expect(await screen.findByTestId('calendar-view-week')).toBeTruthy();
    expect(screen.queryByTestId('calendar-view-days')).toBeNull();
  });
});

describe('the chips', () => {
  it('shows its network in color and a status icon with a tooltip, and a free posting time reads as a hatched empty slot', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z', {scheduleMode: 'queue'}))], 'UTC', {slots: {'2030-01-09': [{at: '2030-01-09T16:00:00Z', channelId: 'c1', queueable: true}]}});
    const user = userEvent.setup();
    render(<Harness server={server} overrides={{showSlots: true}} />);
    expect(screen.getByTestId('calendar-post-platform-a').getAttribute('style')).toContain('color');
    const marker = screen.getByTestId('post-schedule-mode-a');
    expect(marker.getAttribute('data-mode')).toBe('queue');
    await user.hover(marker);
    expect((await screen.findAllByText('In the queue')).length).toBeGreaterThan(0);
    const slot = screen.getByTestId(`calendar-posting-slot-c1-${Math.floor(Date.parse('2030-01-09T16:00:00Z') / 1000)}`);
    expect(slot.getAttribute('style')).toContain('linear-gradient');
    expect(slot.className).toContain('border-dashed');
  });

  it('a post the network deleted shows the deleted mark instead of the published one', () => {
    const server = makeServer([post('a', at('2030-01-03T10:00:00Z', {status: 'published', publishStatus: 'deleted'})), post('b', at('2030-01-03T11:00:00Z', {status: 'published', publishStatus: 'published'}))]);
    const view = server.view();
    view.view = 'month';
    server.view = () => view;
    render(<Harness server={server} state={baseState({view: 'month'})} />);
    expect(screen.getByTestId('calendar-post-deleted-a')).toBeTruthy();
    expect(screen.queryByTestId('calendar-post-published-a')).toBeNull();
    expect(screen.getByTestId('calendar-post-published-b')).toBeTruthy();
  });

  it('an e-mail campaign is a read-only card marked Email, a link and never draggable', () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))]);
    const view = server.view();
    view.posts['2030-01-09'] = [...(view.posts['2030-01-09'] ?? []), {type: 'campaign', id: 'camp1', name: 'Winter sale', subject: 'Sale', status: 'SCHEDULED', scheduledFor: '2030-01-09T16:00:00Z', sentAt: null, calendarAt: '2030-01-09T16:00:00Z', totalRecipients: 10}];
    server.view = () => view;
    render(<Harness server={server} />);
    const card = screen.getByTestId('calendar-campaign-camp1');
    expect(card.tagName).toBe('A');
    expect(card.getAttribute('href')).toBe('/campaigns/camp1');
    expect(screen.getByTestId('calendar-campaign-badge-camp1').textContent).toBe('Email');
    expect(card.getAttribute('data-calendar-draggable')).toBeNull();
    expect(screen.getByTestId('calendar-campaign-scheduled-camp1')).toBeTruthy();
  });

  it('a click on a post opens its details, with its channel, status and text', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z', {content: 'Hello world', scheduleMode: 'custom'}))]);
    render(<Harness server={server} />);
    await userEvent.setup().click(chip('a'));
    expect(await screen.findByTestId('post-details-a')).toBeTruthy();
    expect(screen.getByTestId('post-details-content').textContent).toBe('Hello world');
    expect(screen.getByTestId('post-details-status').textContent).toBe('Custom time');
  });
});

describe('the month grid', () => {
  const monthServer = (posts = [post('a', at('2030-01-09T15:00:00Z'))], extra = {}) => {
    const server = makeServer(posts, 'UTC', extra);
    const view = server.view();
    view.view = 'month';
    const original = server.view;
    server.view = () => ({...original(), view: 'month'});
    return server;
  };

  it('opens the details of a post on a click', async () => {
    render(<Harness server={monthServer()} state={baseState({view: 'month'})} />);
    await userEvent.setup().click(chip('a'));
    expect(await screen.findByTestId('post-details-a')).toBeTruthy();
  });

  it('an overflowing month day expands and collapses back, scrolling inside its cell', async () => {
    const posts = Array.from({length: 6}, (_, index) => post(`p${index}`, at(`2030-01-09T1${index}:00:00Z`)));
    render(<Harness server={monthServer(posts)} state={baseState({view: 'month'})} />);
    const user = userEvent.setup();
    const items = screen.getByTestId('calendar-items-2030-01-09');
    expect(within(items).getAllByTestId(/^calendar-post-p\d$/)).toHaveLength(4);
    const more = screen.getByTestId('calendar-more-2030-01-09');
    expect(more.textContent).toContain('+2 more');
    await user.click(more);
    expect(within(items).getAllByTestId(/^calendar-post-p\d$/)).toHaveLength(6);
    expect(items.className).toContain('overflow-y-auto');
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(more.textContent).toContain('Show less');
    await user.click(more);
    expect(within(items).getAllByTestId(/^calendar-post-p\d$/)).toHaveLength(4);
  });

  it('shows the posting times in the week and month views while the switch is on, and none while it is off', () => {
    const slots = {'2030-01-09': [{at: '2030-01-09T16:00:00Z', channelId: 'c1', queueable: true}]};
    const {unmount} = render(<Harness server={monthServer([], {slots})} state={baseState({view: 'month'})} overrides={{showSlots: true}} />);
    expect(screen.getAllByTestId(/^calendar-posting-slot-c1-/)).toHaveLength(1);
    unmount();
    render(<Harness server={monthServer([], {slots})} state={baseState({view: 'month'})} overrides={{showSlots: false}} />);
    expect(screen.queryAllByTestId(/^calendar-posting-slot-/)).toHaveLength(0);
  });

  it('on a phone the month shows its weeks in columns with the posts of each day as icon tiles, with their status icon', () => {
    render(<Harness server={monthServer()} state={baseState({view: 'month'})} isDesktop={false} />);
    const tile = chip('a');
    expect(tile.className).toContain('justify-center');
    expect(tile.textContent).toBe('');
    expect(screen.getByTestId('post-schedule-mode-a')).toBeTruthy();
    expect(screen.getAllByTestId(/^calendar-day-/)).toHaveLength(35);
  });

  it('on a phone, tapping a post in the month opens its details directly', async () => {
    render(<Harness server={monthServer()} state={baseState({view: 'month'})} isDesktop={false} />);
    await userEvent.setup().click(chip('a'));
    expect(await screen.findByTestId('post-details-a')).toBeTruthy();
  });

  it('on a phone the week shows its seven days in columns with their posts as icons', () => {
    render(<Harness server={makeServer([post('a', at('2030-01-09T15:00:00Z'))])} isDesktop={false} />);
    expect(screen.getAllByTestId(/^calendar-column-/)).toHaveLength(7);
    expect(chip('a').className).toContain('justify-center');
    expect(chip('a').textContent).toBe('');
  });
});

describe('the toolbar and the filters', () => {
  it('moves to the previous and next period and to today', async () => {
    const onState = vi.fn();
    render(<Harness server={makeServer([])} onState={onState} />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('calendar-previous'));
    await user.click(screen.getByTestId('calendar-next'));
    await user.click(screen.getByTestId('calendar-today'));
    expect(onState.mock.calls.map(call => call[0])).toEqual([{week: '2029-12-31'}, {week: '2030-01-14'}, {day: null, week: null, month: null}]);
    expect(screen.getByTestId('calendar-title').textContent?.replace(/\s/g, ' ')).toBe('January 7 – 13, 2030');
  });

  it('switches the view from the menu: week and month on a desktop', async () => {
    const onState = vi.fn();
    render(<Harness server={makeServer([])} onState={onState} />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('calendar-view-trigger'));
    await user.click(await screen.findByTestId('calendar-view-month'));
    expect(onState).toHaveBeenCalledWith({view: 'month', day: null, week: null, month: null});
  });

  it('the status filter narrows the calendar to one kind of post', async () => {
    const onState = vi.fn();
    render(<Harness server={makeServer([])} onState={onState} />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('calendar-status-filter'));
    expect((await screen.findAllByTestId(/^calendar-status-(all|drafts|scheduled|sent)$/)).map(item => item.textContent)).toEqual(['All posts', 'Drafts', 'Scheduled', 'Sent']);
    await user.click(screen.getByTestId('calendar-status-drafts'));
    expect(onState).toHaveBeenCalledWith({status: 'drafts'}, {replace: true});
  });

  it('the channels filter lists the channels of the workspace and narrows to the ticked ones', async () => {
    const onState = vi.fn();
    render(<Harness server={makeServer([])} onState={onState} />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('calendar-channel-filter'));
    await user.click(await screen.findByTestId('calendar-channel-option-c1'));
    expect(onState).toHaveBeenCalledWith({channels: ['c1']}, {replace: true});
  });

  it('the channels filter is not on a channel page', () => {
    const server = makeServer([]);
    const view = server.view();
    view.scope = 'channel';
    server.view = () => view;
    render(<Harness server={server} />);
    expect(screen.queryByTestId('calendar-channel-filter')).toBeNull();
  });

  it('the menu holds the time zone and the posting times switch, and manage posting times only on a channel page', async () => {
    const onTimezone = vi.fn();
    const onShowSlots = vi.fn();
    render(<Harness server={makeServer([])} overrides={{onTimezone, onShowSlots, manageSlotsHref: '/settings?tab=social&channel=c1'}} />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('calendar-menu-trigger'));
    await user.selectOptions(await screen.findByTestId('publish-timezone-select'), 'America/Sao_Paulo');
    expect(onTimezone).toHaveBeenCalledWith('America/Sao_Paulo');
    await user.click(screen.getByTestId('calendar-toggle-slots'));
    expect(onShowSlots).toHaveBeenCalledWith(true);
    expect(screen.getByTestId('calendar-manage-slots').getAttribute('href')).toBe('/settings?tab=social&channel=c1');
  });

  it('New Post opens the composer, on the channel of a channel page', async () => {
    const onCompose = vi.fn();
    render(<Harness server={makeServer([])} overrides={{onCompose}} />);
    await userEvent.setup().click(screen.getByTestId('calendar-new-post'));
    expect(onCompose).toHaveBeenCalledWith({socialAccountIds: []});
  });

  it('a free hour opens the composer on that hour and a posting time on its channel and time', async () => {
    const onCompose = vi.fn();
    const server = makeServer([], 'UTC', {slots: {'2030-01-09': [{at: '2030-01-09T16:00:00Z', channelId: 'c1', queueable: true}]}});
    render(<Harness server={server} overrides={{onCompose, showSlots: true}} />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('calendar-add-2030-01-09-09'));
    expect(onCompose).toHaveBeenLastCalledWith({date: '2030-01-09T09:00', socialAccountIds: []});
    await user.click(screen.getByTestId(`calendar-posting-slot-c1-${Math.floor(Date.parse('2030-01-09T16:00:00Z') / 1000)}`));
    expect(onCompose).toHaveBeenLastCalledWith({socialAccountIds: ['c1'], queueSlot: '2030-01-09T16:00:00Z'});
  });

  it('on a phone the period picker opens, switches the view and jumps to a picked day', async () => {
    const onState = vi.fn();
    render(<Harness server={makeServer([])} onState={onState} isDesktop={false} />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('calendar-period-trigger'));
    await user.click(await screen.findByTestId('calendar-view-month'));
    expect(onState).toHaveBeenCalledWith({view: 'month', day: null, week: null, month: null});
    const input = screen.getByTestId('calendar-pick-day');
    fireEvent.change(input, {target: {value: '2030-02-20'}});
    expect(onState).toHaveBeenCalledWith({week: '2030-02-18'});
  });

  it('on a phone the period title is short and the calendar keeps no desktop-only controls', () => {
    render(<Harness server={makeServer([])} isDesktop={false} />);
    expect(screen.getByTestId('calendar-title').textContent).toBe('January 2030');
    expect(screen.queryByTestId('calendar-previous')).toBeNull();
    expect(screen.getByTestId('calendar-no-date').className).toContain('max-md:hidden');
  });
});

describe('the No Date panel', () => {
  const drafts = [post('d1', {status: 'draft', scheduleMode: null, scheduledAt: null, calendarAt: null, content: '<p>First idea</p>'}), post('d2', {status: 'draft', scheduleMode: null, scheduledAt: null, calendarAt: null, platform: null, socialAccount: null, socialAccountId: null, content: ''})];

  it('slides open and closed from the toolbar button, which says which way it goes', async () => {
    const onState = vi.fn();
    const {rerender} = render(<Harness server={makeServer(drafts)} onState={onState} />);
    expect(screen.queryByTestId('calendar-undated-panel')).toBeNull();
    expect(screen.getByTestId('calendar-no-date-icon-closed')).toBeTruthy();
    await userEvent.setup().click(screen.getByTestId('calendar-no-date'));
    expect(onState).toHaveBeenCalledWith({undated: true}, {replace: true});
    rerender(<Harness server={makeServer(drafts)} onState={onState} state={baseState({undated: true})} />);
    expect(screen.getByTestId('calendar-undated-panel')).toBeTruthy();
    expect(screen.getByTestId('calendar-no-date').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('calendar-no-date-icon-open')).toBeTruthy();
    await userEvent.setup().click(screen.getByTestId('calendar-undated-close'));
    expect(onState).toHaveBeenLastCalledWith({undated: false}, {replace: true});
  });

  it('lists the undated drafts and a card opens the post', async () => {
    render(<Harness server={makeServer(drafts)} state={baseState({undated: true})} />);
    expect(screen.getAllByTestId(/^calendar-undated-d\d$/)).toHaveLength(2);
    expect(screen.getByTestId('calendar-undated-d1').textContent).toContain('First idea');
    await userEvent.setup().click(screen.getByTestId('calendar-undated-d1'));
    expect(await screen.findByTestId('post-details-d1')).toBeTruthy();
  });

  it('a draft without a channel says so and has no drag hint', () => {
    render(<Harness server={makeServer(drafts)} state={baseState({undated: true})} />);
    expect(screen.getByTestId('calendar-undated-d2').textContent).toContain('No channel');
    expect(screen.queryByTestId('calendar-drag-hint-d2')).toBeNull();
    expect(screen.getByTestId('calendar-undated-d2').getAttribute('data-calendar-draggable')).toBeNull();
    expect(screen.getByTestId('calendar-drag-hint-d1').textContent).toBe('Drag No Date draft for Loja to schedule');
  });

  it('says there are none, and loads more drafts as asked', async () => {
    const empty = render(<Harness server={makeServer([])} state={baseState({undated: true})} />);
    expect(screen.getByTestId('calendar-undated-empty').textContent).toBe('No undated drafts.');
    empty.unmount();
    const server = makeServer(drafts);
    server.undatedPages = [[post('d3', {status: 'draft', scheduleMode: null, scheduledAt: null, calendarAt: null})]];
    render(<Harness server={server} state={baseState({undated: true})} />);
    await userEvent.setup().click(screen.getByTestId('calendar-undated-more'));
    expect(await screen.findByTestId('calendar-undated-d3')).toBeTruthy();
    expect(screen.queryByTestId('calendar-undated-more')).toBeNull();
  });

  it('on a phone the panel opens from the filter menu and the calendar steps aside', async () => {
    const onState = vi.fn();
    render(<Harness server={makeServer(drafts)} onState={onState} isDesktop={false} />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('calendar-menu-trigger'));
    await user.click(await screen.findByTestId('calendar-no-date-menu'));
    expect(onState).toHaveBeenCalledWith({undated: true}, {replace: true});
  });
});

describe('moving through time', () => {
  it('a swipe moves to the next or previous period; a short one does not', () => {
    const onState = vi.fn();
    render(<Harness server={makeServer([])} onState={onState} isDesktop={false} />);
    const grid = screen.getByTestId('calendar-grid');
    const touch = (type: 'touchstart' | 'touchend', x: number, y = 100) => {
      const event = new Event(type, {bubbles: true});
      Object.defineProperty(event, type === 'touchstart' ? 'touches' : 'changedTouches', {value: [{clientX: x, clientY: y}]});
      grid.dispatchEvent(event);
    };
    touch('touchstart', 200);
    touch('touchend', 120);
    expect(onState).toHaveBeenLastCalledWith({week: '2030-01-14'});
    touch('touchstart', 100);
    touch('touchend', 180);
    expect(onState).toHaveBeenLastCalledWith({week: '2029-12-31'});
    onState.mockClear();
    touch('touchstart', 100);
    touch('touchend', 130);
    expect(onState).not.toHaveBeenCalled();
  });

  it('the live clock keeps the grid on today at the time it is given', () => {
    render(<Harness server={makeServer([])} now={new Date(NOW.getTime())} />);
    expect(screen.getByTestId('calendar-column-2030-01-07').className).toContain('border-b-primary');
  });
});
