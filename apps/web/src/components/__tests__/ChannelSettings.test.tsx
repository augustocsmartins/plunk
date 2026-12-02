import {emptySchedule, generatePostingSchedule, scheduleWithTime} from '@plunk/shared';
import type {PostingDay, SocialChannelDto} from '@plunk/types';
import {cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {clockTime, dayName, orderedDays, timeZones, weekStartDay} from '../../lib/channelSchedule';
import ptBR from '../../lib/i18n/locales/pt-BR.json';
import {SocialChannelsSettings} from '../SocialChannelsSettings';
import {makeChannel, settingsOf, slotTotal} from './channelFixtures';

const mocks = vi.hoisted(() => ({
  router: {isReady: true, query: {} as Record<string, string>, push: vi.fn(), replace: vi.fn()},
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
}));

vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));

const base = '/workspaces/studio/social-channels';
let channels: SocialChannelDto[];
let failSave = false;

const wrapper = ({children}: {children: ReactNode}) => (
  <SWRConfig value={{provider: () => new Map(), fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false}}>{children}</SWRConfig>
);

const find = (id: string) => channels.find(channel => channel.id === id)!;
const update = (id: string, changes: Partial<SocialChannelDto>) => {
  channels = channels.map(channel => (channel.id === id ? {...channel, ...changes} : channel));
  return {success: true, data: find(id)};
};

beforeEach(() => {
  failSave = false;
  channels = [makeChannel(), makeChannel({id: 'channel-2', platform: 'THREADS', displayName: 'Studio Threads', username: 'studio_th', position: 1, postingSchedule: scheduleWithTime(emptySchedule(), 0, '10:00')})];
  mocks.router.query = {tab: 'social'};
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path, body) => {
    const input = body as {timezone: string; postingGoal: number; postingSchedule: PostingDay[]; mode: string; goal?: number; from: string};
    if (method === 'GET' && path === base) return {success: true, data: channels};
    const [, id, action, sub] = path.slice(base.length).split('/');
    if (method === 'GET' && action === 'settings') return {success: true, data: settingsOf(find(id!), channels)};
    if (method === 'PUT' && action === 'settings') {
      if (failSave) throw Object.assign(new Error('nope'), {status: 500});
      return update(id!, input);
    }
    if (method === 'POST' && sub === 'generate') {
      const goal = input.mode === 'goal' ? input.goal! : find(id!).postingGoal ?? 3;
      return update(id!, {postingGoal: goal, postingSchedule: generatePostingSchedule(find(id!).platform, goal, () => 5)});
    }
    if (method === 'POST' && sub === 'copy') return update(id!, {postingSchedule: find(input.from).postingSchedule});
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
});

afterEach(() => cleanup());

async function openSettings(id = 'channel-1') {
  const user = userEvent.setup();
  render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
  const row = (await screen.findByText(find(id).displayName!)).closest('li')!;
  await user.click(within(row).getByRole('button', {name: 'Channel settings'}));
  const dialog = await screen.findByRole('dialog', {name: 'Channel settings'});
  await within(dialog).findByTestId('schedule-grid');
  return {user, dialog};
}

const saves = () => mocks.fetch.mock.calls.filter(([method, path]) => method === 'PUT' && path.endsWith('/settings'));
const dayRow = (dialog: HTMLElement, day: number) => dialog.querySelector(`[data-day="${day}"]`) as HTMLElement;

describe('channel settings', () => {
  it('adding a weekday time, removing one and toggling a day persist', async () => {
    const {user, dialog} = await openSettings();
    const tuesday = dayRow(dialog, 2);
    await user.type(within(tuesday).getByLabelText('Tuesday: new posting time'), '14:15');
    await user.click(within(tuesday).getByRole('button', {name: 'Add posting slot on Tuesday'}));
    await waitFor(() => expect(find('channel-1').postingSchedule![2]!.times).toEqual(['14:15']));

    await user.click(within(dayRow(dialog, 1)).getByRole('button', {name: /^Remove/}));
    await waitFor(() => expect(find('channel-1').postingSchedule![1]!.times).toEqual([]));

    await user.click(within(dayRow(dialog, 3)).getByRole('switch', {name: 'Wednesday'}));
    await waitFor(() => expect(find('channel-1').postingSchedule![3]).toMatchObject({enabled: false, times: ['18:30']}));
    expect(await within(dialog).findByText('Posting schedule saved')).toBeTruthy();
    expect(saves().every(([, , body]) => (body as {postingSchedule: unknown[]}).postingSchedule.length === 7)).toBe(true);
  });

  it('the time zone and goal save from the page', async () => {
    const {user, dialog} = await openSettings();
    await user.click(within(dialog).getByRole('button', {name: 'Increase posting goal'}));
    await waitFor(() => expect(find('channel-1').postingGoal).toBe(4));
    await user.click(within(dialog).getByRole('button', {name: 'Decrease posting goal'}));
    await user.click(within(dialog).getByRole('button', {name: 'Decrease posting goal'}));
    await waitFor(() => expect(find('channel-1').postingGoal).toBe(2));

    await user.selectOptions(within(dialog).getByLabelText('Time zone'), 'Europe/Warsaw');
    await user.click(within(await screen.findByRole('dialog', {name: 'Change the channel time zone?'})).getByRole('button', {name: 'Change time zone'}));
    await waitFor(() => expect(find('channel-1')).toMatchObject({timezone: 'Europe/Warsaw', postingGoal: 2}));
    expect((within(dialog).getByLabelText('Time zone') as HTMLSelectElement).value).toBe('Europe/Warsaw');
  });

  it('changing the time zone asks first and cancel and escape keep the old zone', async () => {
    const {user, dialog} = await openSettings();
    const select = within(dialog).getByLabelText('Time zone') as HTMLSelectElement;
    await user.selectOptions(select, 'Asia/Tokyo');
    const confirm = await screen.findByRole('dialog', {name: 'Change the channel time zone?'});
    expect(within(confirm).getByText('Posting times keep the same clock times and are read in Asia/Tokyo.')).toBeTruthy();
    await user.click(within(confirm).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('dialog', {name: 'Change the channel time zone?'})).toBeNull());
    expect(select.value).toBe('UTC');

    await user.selectOptions(select, 'Asia/Tokyo');
    await screen.findByRole('dialog', {name: 'Change the channel time zone?'});
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', {name: 'Change the channel time zone?'})).toBeNull());
    expect(select.value).toBe('UTC');
    expect(saves()).toHaveLength(0);
  });

  it('the channel time zone picker suggests the browser time zone first', async () => {
    const {dialog} = await openSettings();
    const select = within(dialog).getByLabelText('Time zone');
    const groups = [...select.querySelectorAll('optgroup')].map(group => group.label);
    expect(groups).toEqual(['Detected in your browser', 'All time zones']);
    expect(timeZones().browser).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(select.querySelector('optgroup')!.querySelectorAll('option')).toHaveLength(1);
  });

  it('clear all, generate from goal and copy from another channel', async () => {
    const {user, dialog} = await openSettings();
    await user.click(within(dialog).getByRole('button', {name: 'Clear all'}));
    const clear = await screen.findByRole('dialog', {name: 'Clear all posting slots?'});
    expect(within(clear).getByText('This removes every posting time from this channel.')).toBeTruthy();
    await user.click(within(clear).getByRole('button', {name: 'Clear all'}));
    await waitFor(() => expect(slotTotal(find('channel-1').postingSchedule)).toBe(0));
    expect(await within(dialog).findByText('No posting slots yet. Generate them from your goal or add times below.')).toBeTruthy();

    // With nothing to replace, generating needs no confirmation.
    await user.click(within(dialog).getByRole('button', {name: 'Meet my posting goal'}));
    await waitFor(() => expect(slotTotal(find('channel-1').postingSchedule)).toBe(3));

    await user.click(within(dialog).getByRole('button', {name: 'Copy from channel'}));
    const picker = await screen.findByRole('dialog', {name: 'Copy from channel'});
    await user.click(within(picker).getByRole('button', {name: /Studio Threads/}));
    const replace = await screen.findByRole('dialog', {name: 'Replace posting slots?'});
    await user.click(within(replace).getByRole('button', {name: 'Replace'}));
    await waitFor(() => expect(find('channel-1').postingSchedule).toEqual(find('channel-2').postingSchedule));
    expect(find('channel-1').timezone).toBe('UTC');
  });

  it('the copy from channel search filters the list and a pick asks to confirm', async () => {
    channels.push(makeChannel({id: 'channel-3', platform: 'PINTEREST', displayName: 'Studio Pins', username: 'studio_pins', position: 2, postingSchedule: scheduleWithTime(emptySchedule(), 6, '20:00')}));
    const {user, dialog} = await openSettings();
    await user.click(within(dialog).getByRole('button', {name: 'Copy from channel'}));
    const picker = await screen.findByRole('dialog', {name: 'Copy from channel'});
    expect(within(picker).getAllByRole('button', {name: /per week/})).toHaveLength(2);
    await user.type(within(picker).getByLabelText('Search by name, @username or network'), 'pins');
    expect(within(picker).getAllByRole('button', {name: /per week/})).toHaveLength(1);
    await user.clear(within(picker).getByLabelText('Search by name, @username or network'));
    await user.type(within(picker).getByLabelText('Search by name, @username or network'), 'nothing');
    expect(within(picker).getByText('No channels match your search.')).toBeTruthy();
    await user.clear(within(picker).getByLabelText('Search by name, @username or network'));
    await user.click(within(picker).getByRole('button', {name: /Studio Pins/}));
    const confirm = await screen.findByRole('dialog', {name: 'Replace posting slots?'});
    expect(within(confirm).getByText('Your current posting times will be replaced.')).toBeTruthy();
    await user.click(within(confirm).getByRole('button', {name: 'Cancel'}));
    expect(find('channel-1').postingSchedule).not.toEqual(find('channel-3').postingSchedule);
  });

  it('a fifth time on a day is blocked', async () => {
    channels[0] = makeChannel({postingSchedule: ['08:00', '10:00', '12:00', '14:00'].reduce((acc, time) => scheduleWithTime(acc, 5, time), emptySchedule())});
    const {dialog} = await openSettings();
    const friday = dayRow(dialog, 5);
    expect(within(friday).getByText('Up to 4 times per day')).toBeTruthy();
    expect((within(friday).getByLabelText('Friday: new posting time') as HTMLInputElement).disabled).toBe(true);
    expect((within(friday).getByRole('button', {name: 'Add posting slot on Friday'}) as HTMLButtonElement).disabled).toBe(true);
    expect(within(dayRow(dialog, 4)).queryByText('Up to 4 times per day')).toBeNull();
  });

  it('a channel without a schedule shows the empty state', async () => {
    channels[0] = makeChannel({postingSchedule: null, postingGoal: null});
    const {dialog} = await openSettings();
    expect(within(dialog).getByText('No posting slots yet. Generate them from your goal or add times below.')).toBeTruthy();
    expect(within(dialog).getAllByText('No posting times')).toHaveLength(7);
    expect((within(dialog).getByRole('button', {name: 'Clear all'}) as HTMLButtonElement).disabled).toBe(true);
  });

  it('two rapid removes on different days both persist', async () => {
    const {user, dialog} = await openSettings();
    const first = within(dayRow(dialog, 1)).getByRole('button', {name: /^Remove/});
    const second = within(dayRow(dialog, 3)).getByRole('button', {name: /^Remove/});
    await Promise.all([user.click(first), user.click(second)]);
    await waitFor(() => expect(slotTotal(find('channel-1').postingSchedule)).toBe(0));
    const last = saves().at(-1)![2] as {postingSchedule: PostingDay[]};
    expect(slotTotal(last.postingSchedule)).toBe(0);
  });

  it('meet my posting goal is disabled with a hint once the goal is met', async () => {
    channels[0] = makeChannel({postingGoal: 2});
    const {dialog} = await openSettings();
    expect((within(dialog).getByRole('button', {name: 'Meet my posting goal'}) as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByText('You have more posting slots than your goal. You can adjust your goal in channel settings.')).toBeTruthy();
    await userEvent.setup().click(within(dialog).getByRole('button', {name: 'Increase posting goal'}));
    await waitFor(() => expect((within(dialog).getByRole('button', {name: 'Meet my posting goal'}) as HTMLButtonElement).disabled).toBe(false));
  });

  it('recommendations replace the slots after confirming', async () => {
    const {user, dialog} = await openSettings();
    await user.click(within(dialog).getByRole('button', {name: "Update slots to match Plunk's recommendations"}));
    await user.click(within(await screen.findByRole('dialog', {name: 'Replace posting slots?'})).getByRole('button', {name: 'Replace'}));
    await waitFor(() => expect(find('channel-1').postingSchedule).toEqual(generatePostingSchedule('TIKTOK', 3, () => 5)));
  });

  it('a failed save puts back what the server last confirmed and says so', async () => {
    failSave = true;
    const {user, dialog} = await openSettings();
    await user.click(within(dayRow(dialog, 1)).getByRole('button', {name: /^Remove/}));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Could not save the posting schedule. Please try again.');
    expect(within(dayRow(dialog, 1)).getAllByText(/9:00/)).toHaveLength(1);
  });

  it('members cannot open the channel settings', async () => {
    render(<SocialChannelsSettings workspaceId="studio" canManage={false} />, {wrapper});
    await screen.findByText('Studio TikTok');
    expect(screen.queryByRole('button', {name: 'Channel settings'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Set a posting goal'})).toBeNull();
  });

  it('every string the settings use is translated to pt-BR', () => {
    for (const key of [
      'Channel settings', 'Time zone', 'Posting goal', 'Posting slots', 'Clear all', 'Meet my posting goal', 'Copy from channel', 'Add posting slot',
      "Update slots to match Plunk's recommendations", 'Change the channel time zone?', 'Change time zone', 'Replace posting slots?', 'Clear all posting slots?',
      'Posting schedule saved', 'Could not save the posting schedule. Please try again.', 'Detected in your browser', 'All time zones', 'No posting times',
      'Time zone used for this channel posting schedule.', 'How often you aim to post on this channel each week.', 'Decrease posting goal', 'Increase posting goal',
      'Up to {count} times per day', '{count} times/week', '{count} time/week', '{count} per week', 'Remove {time}', 'Add posting slot on {day}', '{day}: new posting time',
      'No posting slots yet. Generate them from your goal or add times below.', 'You have more posting slots than your goal. You can adjust your goal in channel settings.',
      'Posting times keep the same clock times and are read in {timezone}.', 'This removes every posting time from this channel.', 'Your current posting times will be replaced.',
      'Only the posting times are copied, not the time zone.', 'Could not load channel settings.', 'Loading channel settings…', 'Replace',
      'Your posting times tell Plunk when to post on this channel. They are local to the time zone above.',
    ]) expect((ptBR as Record<string, string>)[key], key).toBeTruthy();
  });
});

describe('schedule layout helpers', () => {
  it('the schedule grid follows the week start and the 12-hour clock', () => {
    const days = emptySchedule();
    expect(weekStartDay('en-US')).toBe(0);
    expect(weekStartDay('pt-BR')).toBe(0);
    expect(weekStartDay('en-GB')).toBe(1);
    expect(orderedDays(days, 'en-GB').map(day => day.day)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(orderedDays(days, 'en-US').map(day => day.day)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(clockTime('18:30', 'en-US')).toMatch(/6:30\s?PM/);
    expect(clockTime('18:30', 'pt-BR')).toBe('18:30');
    expect(dayName(1, 'en-US')).toBe('Monday');
    expect(dayName(1, 'pt-BR')).toBe('segunda-feira');
  });
});
