import {cleanup, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {seriesEnd} from '../../../lib/publish/recurrence';
import {PostCard} from '../board/PostCard';
import {RecurrenceBanner} from '../recurrence/RecurrenceDialog';
import {installDomShims} from './libraryFixtures';
import {card, channel, makeActions, renderWithActions} from './publishHarness';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('../../../lib/network', () => ({network: {fetch: vi.fn()}}));

beforeEach(() => installDomShims());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const recurring = (id: string, recurrence: Record<string, unknown> = {interval: 1, frequency: 'week', remaining: 3, originAt: null, anchorAt: null}) => card(id, {scheduleMode: 'custom', recurrence: recurrence as never});

// Ported from TryPost: tests/Browser/PostRecurrenceTest.php.
describe('post recurrence', () => {
  it('a scheduled post is made recurring from its card menu', async () => {
    const actions = makeActions({setRecurrence: vi.fn(async () => undefined)});
    renderWithActions(<PostCard post={card('p1', {scheduleMode: 'custom'})} tab="queue" displayTimezone="UTC" />, actions);
    await userEvent.click(screen.getByTestId('post-card-menu-p1'));
    await userEvent.click(await screen.findByTestId('post-recurrence-p1'));
    expect(screen.getByTestId('post-card-menu-p1')).toBeTruthy();
    expect(await screen.findByTestId('recurrence-dialog-p1')).toBeTruthy();
    await userEvent.clear(screen.getByTestId('recurrence-interval-p1'));
    await userEvent.type(screen.getByTestId('recurrence-interval-p1'), '2');
    await userEvent.selectOptions(screen.getByTestId('recurrence-frequency-p1'), 'month');
    await userEvent.click(screen.getByTestId('recurrence-save-p1'));
    expect(actions.setRecurrence).toHaveBeenCalledWith(expect.objectContaining({id: 'p1'}), {interval: 2, frequency: 'month', times: 4});
  });

  it('a recurrence is edited and stopped', async () => {
    const actions = makeActions({setRecurrence: vi.fn(async () => undefined)});
    renderWithActions(<PostCard post={recurring('p2')} tab="queue" displayTimezone="UTC" />, actions);
    expect(screen.getByTestId('post-recurrence-marker-p2').textContent).toContain('Recurring');
    await userEvent.click(screen.getByTestId('post-card-menu-p2'));
    expect((await screen.findByTestId('post-recurrence-p2')).textContent).toContain('Edit Recurrence');
    await userEvent.click(screen.getByTestId('post-recurrence-p2'));
    expect((screen.getByTestId('recurrence-interval-p2') as HTMLInputElement).value).toBe('1');
    expect((screen.getByTestId('recurrence-frequency-p2') as HTMLSelectElement).value).toBe('week');
    await userEvent.click(screen.getByTestId('recurrence-stop-p2'));
    expect(actions.setRecurrence).toHaveBeenCalledWith(expect.objectContaining({id: 'p2'}), null);
  });

  it('a member who needs approval can stop a recurrence but not make one', async () => {
    renderWithActions(<><PostCard post={card('plain', {scheduleMode: 'custom'})} tab="queue" displayTimezone="UTC" /><PostCard post={recurring('series')} tab="queue" displayTimezone="UTC" /></>, makeActions({canPublishDirectly: false, canApprove: false}));
    await userEvent.click(screen.getByTestId('post-card-menu-plain'));
    expect(screen.queryByTestId('post-recurrence-plain')).toBeNull();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByTestId('post-card-menu-series'));
    expect(await screen.findByTestId('post-recurrence-series')).toBeTruthy();
  });

  it('the banner of a later occurrence counts from the series origin', () => {
    // Series of weekly posts from 2030-01-02; this is its third post (2030-01-16, the card fixture is on 2030-01-09 so set it), 2 left.
    const third = card('third', {scheduledAt: '2030-01-16T15:00:00Z', recurrence: {interval: 1, frequency: 'week', remaining: 2, originAt: '2030-01-02T15:00:00Z', anchorAt: null}});
    expect(seriesEnd(third, 'UTC')?.toISOString()).toBe('2030-01-30T15:00:00.000Z');
    renderWithActions(<RecurrenceBanner post={third} timezone="UTC" />);
    expect(screen.getByTestId('post-recurrence-banner-third').textContent).toContain('2 left');
  });

  it('the end date of a recurrence follows the channel time zone', async () => {
    const post = card('tz', {scheduleMode: 'custom', scheduledAt: '2030-11-02T13:00:00Z', socialAccount: {...channel, timezone: 'America/New_York'}});
    renderWithActions(<PostCard post={post} tab="queue" displayTimezone="UTC" />);
    await userEvent.click(screen.getByTestId('post-card-menu-tz'));
    await userEvent.click(await screen.findByTestId('post-recurrence-tz'));
    // Daily for 2 times across the end of daylight saving: 09:00 EDT on 2 Nov, then 09:00 EST (14:00 UTC) on 4 Nov.
    await userEvent.selectOptions(screen.getByTestId('recurrence-frequency-tz'), 'day');
    await userEvent.clear(screen.getByTestId('recurrence-times-tz'));
    await userEvent.type(screen.getByTestId('recurrence-times-tz'), '2');
    expect(seriesEnd({scheduledAt: '2030-11-02T13:00:00Z', recurrence: {interval: 1, frequency: 'day', remaining: 2, originAt: null, anchorAt: null}}, 'America/New_York')?.toISOString()).toBe('2030-11-04T14:00:00.000Z');
    expect(screen.getByTestId('recurrence-summary-tz').textContent).toContain('America/New York');
  });
});
