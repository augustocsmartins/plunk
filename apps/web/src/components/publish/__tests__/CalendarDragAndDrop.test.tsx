import {cleanup, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {writeUserItem} from '../../../lib/composer/browserStorage';
import {act, baseState, drag, fireEvent, Harness, makeServer, NOW, pointer, pointOver, post, render, settle} from './calendarHarness';
import {installDomShims} from './libraryFixtures';

const toast = vi.hoisted(() => ({success: vi.fn(), error: vi.fn()}));
vi.mock('sonner', () => ({toast}));
vi.mock('../../../lib/network', () => ({network: {fetch: vi.fn()}}));

beforeEach(() => {
  installDomShims();
  window.localStorage.clear();
  toast.success.mockReset();
  toast.error.mockReset();
  document.elementsFromPoint = () => [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.className = '';
  document.body.querySelectorAll('[data-testid="calendar-drag-preview"]').forEach(node => node.remove());
});

const at = (iso: string, overrides: Parameters<typeof post>[1] = {}) => ({scheduledAt: iso, calendarAt: iso, ...overrides});
const cell = (day: string, hour: string) => screen.getByTestId(`calendar-slot-${day}-${hour}`);
const chip = (id: string) => screen.getByTestId(`calendar-post-${id}`);
const announcer = () => screen.getByTestId('calendar-drag-announcer').textContent;
const frame = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 40))));
const draft = (id: string, overrides: Parameters<typeof post>[1] = {}) => post(id, {status: 'draft', scheduleMode: null, scheduledAt: null, calendarAt: null, ...overrides});
const slotTime = '2030-01-10T15:25:00Z';
const slotKey = `calendar-posting-slot-c1-${Math.floor(Date.parse(slotTime) / 1000)}`;
const slots = {slots: {'2030-01-10': [{at: slotTime, channelId: 'c1', queueable: true}]}};

// Ported from TryPost: tests/Browser/CalendarDragAndDropTest.php. jsdom has no layout, so cells are found through `elementsFromPoint`, stubbed per step.
describe('starting a drag', () => {
  it('a mouse drag starts only after 4px', () => {
    render(<Harness server={makeServer([post('a', at('2030-01-09T15:00:00Z'))])} />);
    pointOver(chip('a'));
    pointer('pointerdown', chip('a'), {x: 10, y: 10});
    pointer('pointermove', window, {x: 13, y: 10});
    expect(screen.queryByTestId('calendar-drag-preview')).toBeNull();
    pointer('pointermove', window, {x: 15, y: 10});
    expect(document.querySelector('[data-testid="calendar-drag-preview"]')).not.toBeNull();
    expect(chip('a').getAttribute('data-dragging')).toBe('true');
    expect(document.body.classList.contains('cursor-grabbing')).toBe(true);
    pointer('pointerup', window, {x: 15, y: 10});
  });

  it('a touch press held 250ms drags the card and a touch swipe before 250ms scrolls instead', () => {
    vi.useFakeTimers();
    render(<Harness server={makeServer([post('a', at('2030-01-09T15:00:00Z'))])} isDesktop={false} />);
    pointer('pointerdown', chip('a'), {x: 10, y: 10, pointerType: 'touch'});
    act(() => void vi.advanceTimersByTime(260));
    expect(chip('a').getAttribute('data-dragging')).toBe('true');
    pointer('pointerup', window, {x: 10, y: 10, pointerType: 'touch'});
    pointer('pointerdown', chip('a'), {x: 10, y: 10, pointerType: 'touch'});
    pointer('pointermove', window, {x: 40, y: 10, pointerType: 'touch'});
    act(() => void vi.advanceTimersByTime(400));
    expect(chip('a').getAttribute('data-dragging')).toBeNull();
    pointer('pointerup', window, {x: 40, y: 10, pointerType: 'touch'});
  });

  it('mid-drag the preview, placeholder, hovered cell and hovered slot show the drag', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z')), post('b', at('2030-01-09T12:10:00Z'))], 'UTC', slots);
    // Posting times of the 10th are shown.
    render(<Harness server={server} overrides={{showSlots: true}} />);
    const hour = cell('2030-01-09', '12');
    pointOver(chip('a'));
    pointer('pointerdown', chip('a'), {x: 10, y: 10});
    pointOver(hour);
    pointer('pointermove', window, {x: 40, y: 40});
    const preview = document.querySelector('[data-testid="calendar-drag-preview"]') as HTMLElement;
    expect(preview.className).toContain('opacity-80');
    expect(preview.className).toContain('rotate-[2.765deg]');
    expect(chip('a').getAttribute('data-dragging')).toBe('true');
    expect(chip('a').className).toContain('*:invisible');
    expect(hour.hasAttribute('data-drop-over')).toBe(true);
    expect(chip('b').className).toContain('opacity-50');
    pointOver(screen.getByTestId(slotKey));
    pointer('pointermove', window, {x: 50, y: 50});
    await frame();
    expect(screen.getByTestId(slotKey).hasAttribute('data-drop-over')).toBe(true);
    expect(hour.hasAttribute('data-drop-over')).toBe(false);
    pointer('pointermove', window, {x: 60, y: 50});
    pointer('pointerup', window, {x: 60, y: 50});
  });

  it('published posts, posts due within a minute and drafts without a channel are not draggable', () => {
    const server = makeServer([post('pub', at('2030-01-08T10:00:00Z', {status: 'published'})), post('soon', at('2030-01-07T12:00:30Z')), post('ok', at('2030-01-09T15:00:00Z'))]);
    render(<Harness server={server} state={baseState({undated: true})} />);
    expect(chip('pub').getAttribute('data-calendar-draggable')).toBeNull();
    expect(chip('soon').getAttribute('data-calendar-draggable')).toBeNull();
    expect(chip('ok').getAttribute('data-calendar-draggable')).toBe('true');
  });

  it('every draggable card describes how to drag it, a No Date draft by its channel', () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z')), draft('d1')]);
    render(<Harness server={server} state={baseState({undated: true})} />);
    expect(chip('a').getAttribute('aria-describedby')).toBe('calendar-drag-hint');
    expect(screen.getByTestId('calendar-drag-hint').textContent).toBe('Drag to reschedule');
    expect(screen.getByTestId('calendar-undated-d1').getAttribute('aria-describedby')).toBe('calendar-drag-hint-d1');
    expect(document.getElementById('calendar-drag-hint-d1')?.textContent).toBe('Drag No Date draft for Loja to schedule');
  });

  it('a tap still opens the post', async () => {
    render(<Harness server={makeServer([post('a', at('2030-01-09T15:00:00Z'))])} />);
    pointer('pointerdown', chip('a'), {x: 10, y: 10});
    pointer('pointerup', window, {x: 10, y: 10});
    await userEvent.setup().click(chip('a'));
    expect(await screen.findByTestId('post-details-a')).toBeTruthy();
  });

  it('the click that ends a real drag does not open the post', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))]);
    render(<Harness server={server} />);
    drag(chip('a'), [cell('2030-01-10', '10')]);
    fireEvent.click(chip('a'));
    await settle();
    expect(screen.queryByTestId('post-details-a')).toBeNull();
  });

  it('the context menu does not open during a drag', () => {
    render(<Harness server={makeServer([post('a', at('2030-01-09T15:00:00Z'))])} />);
    drag(chip('a'), [cell('2030-01-10', '10')], {release: false});
    const event = new MouseEvent('contextmenu', {bubbles: true, cancelable: true});
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    pointer('pointerup', window, {x: 40, y: 40});
  });
});

describe('ending a drag without a move', () => {
  const setup = () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))]);
    render(<Harness server={server} />);
    return server;
  };

  it('Esc cancels a drag, announces the return once and sends nothing', async () => {
    const server = setup();
    drag(chip('a'), [cell('2030-01-10', '10')], {release: false});
    expect(announcer()).toContain('is over');
    fireEvent.keyDown(window, {key: 'Escape'});
    expect(document.querySelector('[data-testid="calendar-drag-preview"]')).toBeNull();
    expect(announcer()).toBe('Item was dropped back in its original position.');
    await settle();
    expect(server.requests).toEqual([]);
  });

  it('the release after Esc does not open the post it started from', async () => {
    setup();
    drag(chip('a'), [cell('2030-01-10', '10')], {release: false});
    fireEvent.keyDown(window, {key: 'Escape'});
    pointer('pointerup', window, {x: 40, y: 40});
    fireEvent.click(chip('a'));
    await settle();
    expect(screen.queryByTestId('post-details-a')).toBeNull();
  });

  it('a drag released outside every target returns the card and announces it once', async () => {
    const server = setup();
    drag(chip('a'), [], {release: true});
    expect(announcer()).toBe('Item was dropped back in its original position.');
    await settle();
    expect(server.requests).toEqual([]);
    expect(chip('a').getAttribute('data-dragging')).toBeNull();
  });

  it('a drag ends on blur, on a mouse button already up, on a pointercancel and on a hidden tab, sending nothing', async () => {
    const server = setup();
    drag(chip('a'), [cell('2030-01-10', '10')], {release: false});
    window.dispatchEvent(new Event('blur'));
    expect(document.querySelector('[data-testid="calendar-drag-preview"]')).toBeNull();
    drag(chip('a'), [cell('2030-01-10', '10')], {release: false});
    pointer('pointermove', window, {x: 50, y: 50, buttons: 0});
    expect(document.querySelector('[data-testid="calendar-drag-preview"]')).toBeNull();
    drag(chip('a'), [cell('2030-01-10', '10')], {release: false});
    pointer('pointercancel', window, {x: 50, y: 50});
    expect(document.querySelector('[data-testid="calendar-drag-preview"]')).toBeNull();
    drag(chip('a'), [cell('2030-01-10', '10')], {release: false});
    Object.defineProperty(document, 'visibilityState', {configurable: true, value: 'hidden'});
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', {configurable: true, value: 'visible'});
    expect(document.querySelector('[data-testid="calendar-drag-preview"]')).toBeNull();
    await settle();
    expect(server.requests).toEqual([]);
  });

  it('a drag that ends on its own cell, or over a past hour, sends nothing', async () => {
    const server = setup();
    drag(chip('a'), [cell('2030-01-09', '15')]);
    drag(chip('a'), [cell('2030-01-07', '09')]);
    await settle();
    expect(server.requests).toEqual([]);
    expect(cell('2030-01-07', '09').hasAttribute('data-drop-over')).toBe(false);
  });
});

describe('dropping a post', () => {
  it('dragging a custom post onto an hour moves it there, the card sits in the new cell and the move toasts its new time', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))]);
    render(<Harness server={server} />);
    drag(chip('a'), [cell('2030-01-10', '10')]);
    await settle();
    expect(server.requests).toEqual([{id: 'a', body: {action: 'reschedule', scheduled_at: '2030-01-10T10:00:00Z', queue_slot: false}}]);
    expect(within(cell('2030-01-10', '10')).getByTestId('calendar-post-a')).toBeTruthy();
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success.mock.calls[0]![0]).toContain('Rescheduled your post for');
  });

  it('a drop in the week view announces the target once and then the move once', async () => {
    render(<Harness server={makeServer([post('a', at('2030-01-09T15:00:00Z'))])} />);
    drag(chip('a'), [cell('2030-01-10', '10')], {release: false});
    expect(announcer()).toMatch(/^item scheduled for .* is over Thu, Jan 10 at 10:00/);
    pointer('pointerup', window, {x: 40, y: 40});
    await settle();
    expect(announcer()).toMatch(/was rescheduled to Thu, Jan 10 at 10:00/);
  });

  it('dropping onto a slot of its channel takes the slot time in the queue', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))], 'UTC', slots);
    render(<Harness server={server} overrides={{showSlots: true}} />);
    drag(chip('a'), [screen.getByTestId(slotKey), cell('2030-01-10', '15')]);
    await settle();
    expect(server.requests[0]!.body).toEqual({action: 'reschedule', scheduled_at: slotTime, queue_slot: true});
  });

  it('a drop the server cannot take goes back and says why', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))]);
    server.answer = async () => {
      throw Object.assign(new Error('Pick a time in the future.'), {status: 422});
    };
    render(<Harness server={server} />);
    drag(chip('a'), [cell('2030-01-10', '10')]);
    await settle();
    expect(toast.error).toHaveBeenCalledWith('Pick a time in the future.');
    expect(within(cell('2030-01-09', '15')).getByTestId('calendar-post-a')).toBeTruthy();
    expect(announcer()).toBe('Item was dropped back in its original position.');
  });

  it('a card whose move is on its way cannot be dragged again until it lands', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))]);
    let release!: () => void;
    server.answer = (id, body) => new Promise(resolve => (release = () => (server.apply(id, body), resolve({}))));
    render(<Harness server={server} />);
    drag(chip('a'), [cell('2030-01-10', '10')]);
    await waitFor(() => expect(screen.getByTestId('calendar-grid').getAttribute('aria-busy')).toBe('true'));
    expect(chip('a').getAttribute('data-calendar-draggable')).toBeNull();
    pointOver(chip('a'));
    pointer('pointerdown', chip('a'), {x: 10, y: 10});
    pointer('pointermove', window, {x: 50, y: 50});
    expect(document.querySelector('[data-testid="calendar-drag-preview"]')).toBeNull();
    await act(async () => release());
    await settle();
    expect(chip('a').getAttribute('data-calendar-draggable')).toBe('true');
  });

  it('a post that comes due while it is being dragged goes back without a request', async () => {
    let now = NOW;
    const server = makeServer([post('a', at('2030-01-07T12:30:00Z'))]);
    render(<Harness server={server} overrides={{now: () => now}} />);
    drag(chip('a'), [cell('2030-01-10', '10')], {release: false});
    now = new Date('2030-01-07T12:29:30Z');
    pointer('pointerup', window, {x: 40, y: 40});
    await settle();
    expect(server.requests).toEqual([]);
    expect(announcer()).toBe('Item was dropped back in its original position.');
  });
});

describe('a month drop', () => {
  const monthView = (server: ReturnType<typeof makeServer>) => {
    const original = server.view;
    server.view = () => ({...original(), view: 'month'});
  };

  it('keeps the clock time, announces the date only and toasts the date only', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))]);
    monthView(server);
    render(<Harness server={server} state={baseState({view: 'month'})} />);
    drag(chip('a'), [screen.getByTestId('calendar-day-2030-01-12')]);
    await settle();
    expect(server.requests[0]!.body.scheduled_at).toBe('2030-01-12T15:00:00Z');
    expect(announcer()).toMatch(/was rescheduled to Sat, Jan 12\.$/);
    expect(toast.success.mock.calls[0]![0]).toMatch(/for Sat, Jan 12\.$/);
  });

  it('a draft from the No Date panel dropped on a month day lands at nine, announces its channel and toasts as a draft', async () => {
    const server = makeServer([draft('d1')]);
    monthView(server);
    render(<Harness server={server} state={baseState({view: 'month', undated: true})} />);
    drag(screen.getByTestId('calendar-undated-d1'), [screen.getByTestId('calendar-day-2030-01-12')], {release: false});
    expect(announcer()).toMatch(/^No Date draft for Loja is over Sat, Jan 12/);
    pointer('pointerup', window, {x: 40, y: 40});
    await settle();
    expect(server.requests[0]!.body.scheduled_at).toBe('2030-01-12T09:00:00Z');
    expect(announcer()).toMatch(/^No Date draft for Loja was scheduled for Sat, Jan 12 at 9:00/);
    expect(toast.success.mock.calls[0]![0]).toMatch(/^Rescheduled your draft for/);
    expect(screen.queryByTestId('calendar-undated-d1')).toBeNull();
  });

  it('past days are not drop targets and the day under the pointer is highlighted only when it takes the post', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))]);
    monthView(server);
    render(<Harness server={server} state={baseState({view: 'month'})} />);
    drag(chip('a'), [screen.getByTestId('calendar-day-2030-01-05')], {release: false});
    expect(screen.getByTestId('calendar-day-2030-01-05').hasAttribute('data-drop-over')).toBe(false);
    pointOver(screen.getByTestId('calendar-day-2030-01-12'));
    pointer('pointermove', window, {x: 60, y: 60});
    await frame();
    expect(screen.getByTestId('calendar-day-2030-01-12').hasAttribute('data-drop-over')).toBe(true);
    pointer('pointerup', window, {x: 60, y: 60});
  });
});

describe('the No Date panel', () => {
  it('highlights for a scheduled post, takes it as a draft and announces where it went', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))]);
    render(<Harness server={server} state={baseState({undated: true})} />);
    drag(chip('a'), [screen.getByTestId('calendar-undated-panel')], {release: false});
    expect(screen.getByTestId('calendar-undated-panel').hasAttribute('data-drop-over')).toBe(true);
    expect(announcer()).toMatch(/is over No Date\.$/);
    pointer('pointerup', window, {x: 40, y: 40});
    await settle();
    expect(server.requests[0]!.body).toEqual({action: 'reschedule', scheduled_at: null, queue_slot: false});
    expect(announcer()).toMatch(/was dropped on No Date\.$/);
    expect(toast.success).toHaveBeenCalledWith('Moved your post to No Date as a draft.');
    expect(await screen.findByTestId('calendar-undated-a')).toBeTruthy();
  });

  it('a draft already in No Date is not highlighted as a drop on the panel, is refused and nothing is sent', async () => {
    const server = makeServer([draft('d1')]);
    render(<Harness server={server} state={baseState({undated: true})} />);
    drag(screen.getByTestId('calendar-undated-d1'), [screen.getByTestId('calendar-undated-panel')]);
    await settle();
    expect(server.requests).toEqual([]);
    expect(screen.getByTestId('calendar-undated-panel').hasAttribute('data-drop-over')).toBe(false);
  });

  it('a dated draft dropped on No Date toasts that it moved there, and the panel gives it back on the grid', async () => {
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z', {status: 'draft', scheduleMode: null}))]);
    render(<Harness server={server} state={baseState({undated: true})} />);
    drag(chip('a'), [screen.getByTestId('calendar-undated-panel')]);
    await settle();
    expect(toast.success).toHaveBeenCalledWith('Moved your draft to No Date.');
    drag(screen.getByTestId('calendar-undated-a'), [cell('2030-01-11', '10')]);
    await settle();
    expect(within(cell('2030-01-11', '10')).getByTestId('calendar-post-a')).toBeTruthy();
    expect(screen.queryByTestId('calendar-undated-a')).toBeNull();
  });
});

describe('moving a queued post to a custom time', () => {
  const queued = () => makeServer([post('q', at('2030-01-09T15:00:00Z', {scheduleMode: 'queue'}))]);

  it('asks first with both times and the zone; cancel leaves the post', async () => {
    const server = queued();
    render(<Harness server={server} />);
    drag(chip('q'), [cell('2030-01-10', '10')]);
    const dialog = await screen.findByTestId('calendar-custom-time-dialog');
    expect(screen.getByTestId('calendar-custom-time-from').textContent).toContain('Jan 9');
    expect(screen.getByTestId('calendar-custom-time-from-zone').textContent).toBe('(UTC)');
    expect(screen.getByTestId('calendar-custom-time-to').textContent).toContain('Jan 10');
    expect(dialog.textContent).toContain("it won't use a spot in your queue");
    await userEvent.setup().click(screen.getByTestId('calendar-custom-time-cancel'));
    await settle();
    expect(server.requests).toEqual([]);
    expect(announcer()).toBe('Item was dropped back in its original position.');
  });

  it('Esc on the dialog sends the card back and the next confirm still lands', async () => {
    const server = queued();
    render(<Harness server={server} />);
    drag(chip('q'), [cell('2030-01-10', '10')]);
    await screen.findByTestId('calendar-custom-time-dialog');
    await userEvent.setup().keyboard('{Escape}');
    await settle();
    expect(server.requests).toEqual([]);
    drag(chip('q'), [cell('2030-01-10', '11')]);
    await screen.findByTestId('calendar-custom-time-dialog');
    await userEvent.setup().click(screen.getByTestId('calendar-custom-time-confirm'));
    await settle();
    expect(server.requests).toHaveLength(1);
  });

  it('confirming makes the queued post custom and says its queue time is free again', async () => {
    const server = queued();
    render(<Harness server={server} />);
    drag(chip('q'), [cell('2030-01-10', '10')]);
    await userEvent.setup().click(await screen.findByTestId('calendar-custom-time-confirm'));
    await settle();
    expect(server.requests[0]!.body).toEqual({action: 'reschedule', scheduled_at: '2030-01-10T10:00:00Z', queue_slot: false});
    expect(toast.success.mock.calls[0]![0]).toMatch(/Its time in the queue is free again\.$/);
    expect(server.posts[0]!.scheduleMode).toBe('custom');
  });

  it('ticking the box and confirming stores the choice and the next drop skips the dialog', async () => {
    const server = queued();
    render(<Harness server={server} />);
    const user = userEvent.setup();
    drag(chip('q'), [cell('2030-01-10', '10')]);
    await user.click(await screen.findByTestId('calendar-custom-time-skip'));
    await user.click(screen.getByTestId('calendar-custom-time-confirm'));
    await settle();
    expect(JSON.parse(window.localStorage.getItem('plunk:u1') ?? '{}').user['calendar.skipCustomTimeConfirm']).toBe(true);
    server.posts[0]!.scheduleMode = 'queue';
    cleanup();
    render(<Harness server={server} />);
    drag(chip('q'), [cell('2030-01-11', '10')]);
    await settle();
    expect(screen.queryByTestId('calendar-custom-time-dialog')).toBeNull();
    expect(server.requests).toHaveLength(2);
  });

  it("another user's choice to skip the dialog on this browser does not skip it", async () => {
    writeUserItem('someone-else', 'calendar.skipCustomTimeConfirm', true);
    render(<Harness server={queued()} />);
    drag(chip('q'), [cell('2030-01-10', '10')]);
    expect(await screen.findByTestId('calendar-custom-time-dialog')).toBeTruthy();
  });

  it('ticking the box and cancelling stores nothing', async () => {
    render(<Harness server={queued()} />);
    const user = userEvent.setup();
    drag(chip('q'), [cell('2030-01-10', '10')]);
    await user.click(await screen.findByTestId('calendar-custom-time-skip'));
    await user.click(screen.getByTestId('calendar-custom-time-cancel'));
    await settle();
    expect(window.localStorage.getItem('plunk:u1')).toBeNull();
  });

  it('the dialog footer fits a phone: the box takes the full row above the buttons', async () => {
    render(<Harness server={queued()} isDesktop={false} />);
    drag(chip('q'), [cell('2030-01-10', '10')]);
    const footer = await screen.findByTestId('calendar-custom-time-footer');
    expect(footer.className).toContain('max-sm:flex-wrap');
    expect(footer.querySelector('label')!.className).toContain('max-sm:w-full');
    expect(footer.querySelectorAll('button')).toHaveLength(3);
  });

  it('dropping on a free slot of its own channel moves it in the queue without asking', async () => {
    const server = makeServer([post('q', at('2030-01-09T15:00:00Z', {scheduleMode: 'queue'}))], 'UTC', slots);
    render(<Harness server={server} overrides={{showSlots: true}} />);
    drag(chip('q'), [screen.getByTestId(slotKey)]);
    await settle();
    expect(screen.queryByTestId('calendar-custom-time-dialog')).toBeNull();
    expect(server.requests[0]!.body.queue_slot).toBe(true);
  });
});

describe('the grid scrolls while a card is held near its edge', () => {
  const stubFrames = () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
  };
  const withRect = (scroller: HTMLElement) => {
    scroller.getBoundingClientRect = () => ({top: 0, bottom: 500, left: 0, right: 800, width: 800, height: 500, x: 0, y: 0, toJSON: () => ({})});
  };

  it('near its bottom edge and near its top edge', async () => {
    stubFrames();
    render(<Harness server={makeServer([post('a', at('2030-01-09T15:00:00Z'))])} />);
    const scroller = screen.getByTestId('calendar-time-grid');
    withRect(scroller);
    scroller.scrollTop = 200;
    pointOver(chip('a'));
    pointer('pointerdown', chip('a'), {x: 10, y: 250});
    pointOver(cell('2030-01-10', '10'));
    pointer('pointermove', window, {x: 40, y: 495});
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(scroller.scrollTop).toBeGreaterThan(200);
    const bottom = scroller.scrollTop;
    pointer('pointermove', window, {x: 40, y: 5});
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(scroller.scrollTop).toBeLessThan(bottom);
    pointer('pointerup', window, {x: 40, y: 5});
  });

  it('the month grid near its bottom edge', async () => {
    stubFrames();
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))]);
    const original = server.view;
    server.view = () => ({...original(), view: 'month'});
    render(<Harness server={server} state={baseState({view: 'month'})} />);
    const scroller = screen.getByTestId('calendar-month-grid');
    withRect(scroller);
    scroller.scrollTop = 50;
    pointOver(chip('a'));
    pointer('pointerdown', chip('a'), {x: 10, y: 250});
    pointOver(screen.getByTestId('calendar-day-2030-01-12'));
    pointer('pointermove', window, {x: 40, y: 495});
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(scroller.scrollTop).toBeGreaterThan(50);
    pointer('pointerup', window, {x: 40, y: 495});
  });

  it('a sideways touch drag moves the post and does not swipe to another period', async () => {
    vi.useFakeTimers();
    const onState = vi.fn();
    const server = makeServer([post('a', at('2030-01-09T15:00:00Z'))]);
    render(<Harness server={server} onState={onState} isDesktop={false} />);
    const grid = screen.getByTestId('calendar-grid');
    const touch = (type: 'touchstart' | 'touchend', x: number) => {
      const event = new Event(type, {bubbles: true});
      Object.defineProperty(event, type === 'touchstart' ? 'touches' : 'changedTouches', {value: [{clientX: x, clientY: 100}]});
      act(() => void grid.dispatchEvent(event));
    };
    touch('touchstart', 300);
    pointOver(chip('a'));
    pointer('pointerdown', chip('a'), {x: 300, y: 100, pointerType: 'touch'});
    act(() => void vi.advanceTimersByTime(260));
    pointOver(cell('2030-01-10', '10'));
    pointer('pointermove', window, {x: 100, y: 100, pointerType: 'touch'});
    pointer('pointerup', window, {x: 100, y: 100, pointerType: 'touch'});
    touch('touchend', 100);
    expect(onState).not.toHaveBeenCalled();
    vi.useRealTimers();
    await settle();
    expect(server.requests).toHaveLength(1);
  });
});
