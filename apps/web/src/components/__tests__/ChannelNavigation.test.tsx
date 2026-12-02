import type {SocialChannelDto} from '@plunk/types';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {emptySchedule, scheduleWithTime} from '@plunk/shared';

import ptBR from '../../lib/i18n/locales/pt-BR.json';
import {SocialChannelsSettings} from '../SocialChannelsSettings';
import {makeChannel} from './channelFixtures';

const mocks = vi.hoisted(() => ({
  router: {isReady: true, query: {} as Record<string, string>, push: vi.fn(), replace: vi.fn()},
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
}));

vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));

const base = '/workspaces/studio/social-channels';
let channels: SocialChannelDto[];
let reorderFails: 'stale' | 'error' | null;
const assign = vi.fn();

const wrapper = ({children}: {children: ReactNode}) => (
  <SWRConfig value={{provider: () => new Map(), fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false}}>{children}</SWRConfig>
);

const publish = (names: string[]) => channels = names.map((name, index) => makeChannel({
  id: `c${index + 1}`, platform: (['TIKTOK', 'THREADS', 'PINTEREST'] as const)[index % 3], displayName: name, username: name.toLowerCase().replace(/\W/g, ''), position: index, postingGoal: null, postingSchedule: null,
}));

beforeEach(() => {
  reorderFails = null;
  publish(['Alpha', 'Bravo', 'Charlie']);
  assign.mockReset();
  vi.stubGlobal('location', {...window.location, assign});
  mocks.router.query = {tab: 'social'};
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path, body) => {
    if (method === 'GET' && path === base) return {success: true, data: channels};
    if (method === 'PUT' && path === `${base}/order`) {
      if (reorderFails) throw Object.assign(new Error('x'), {status: reorderFails === 'stale' ? 422 : 500});
      const ids = (body as {ids: string[]}).ids;
      channels = ids.map((id, position) => ({...channels.find(channel => channel.id === id)!, position}));
      return {success: true, data: channels};
    }
    if (method === 'POST' && path.endsWith('/connect')) return {success: true, data: {url: 'https://network.example/consent'}};
    if (method === 'DELETE') return undefined;
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const names = () => screen.getAllByRole('listitem').map(item => item.querySelector('p')?.textContent).filter(Boolean);

describe('channel list ordering', () => {
  it('lists the channels in their saved order, one per row, with settings and actions', async () => {
    channels = [{...channels[2]!, position: 0}, {...channels[0]!, position: 1}, {...channels[1]!, position: 2}];
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await screen.findByText('Charlie');
    expect(names()).toEqual(['Charlie', 'Alpha', 'Bravo']);
    const row = screen.getByText('Alpha').closest('li')!;
    expect(within(row).getByRole('button', {name: 'Channel settings'}).getAttribute('title')).toBe('Channel settings');
    expect(within(row).getByRole('button', {name: 'Disconnect'})).toBeTruthy();
    expect(within(row).getByRole('button', {name: 'Move Alpha up'})).toBeTruthy();
  });

  it('a channel can be moved with the keyboard and the order persists', async () => {
    const user = userEvent.setup();
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    const down = await screen.findByRole('button', {name: 'Move Alpha down'});
    expect((screen.getByRole('button', {name: 'Move Alpha up'}) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', {name: 'Move Charlie down'}) as HTMLButtonElement).disabled).toBe(true);
    down.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(names()).toEqual(['Bravo', 'Alpha', 'Charlie']));
    expect(mocks.fetch).toHaveBeenCalledWith('PUT', `${base}/order`, {ids: ['c2', 'c1', 'c3']});
    await user.click(screen.getByRole('button', {name: 'Move Charlie up'}));
    await waitFor(() => expect(names()).toEqual(['Bravo', 'Charlie', 'Alpha']));
    expect(mocks.fetch).toHaveBeenLastCalledWith('PUT', `${base}/order`, {ids: ['c2', 'c3', 'c1']});
  });

  it('a stale reorder is rolled back and reported', async () => {
    const user = userEvent.setup();
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    reorderFails = 'stale';
    await user.click(await screen.findByRole('button', {name: 'Move Alpha down'}));
    expect((await screen.findByRole('alert')).textContent).toBe('Your channels changed since you loaded the page. Refresh and try again.');
    await waitFor(() => expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie']));

    reorderFails = 'error';
    await user.click(screen.getByRole('button', {name: 'Move Bravo down'}));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Could not reorder your channels. Try again.'));
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });

  it('members and filtered lists have no reorder controls', async () => {
    const {rerender} = render(<SocialChannelsSettings workspaceId="studio" canManage={false} />, {wrapper});
    await screen.findByText('Alpha');
    expect(screen.queryByRole('button', {name: /^Move /})).toBeNull();
    rerender(<SocialChannelsSettings workspaceId="studio" canManage />);
    await screen.findByRole('button', {name: 'Move Alpha down'});
    await userEvent.setup().type(screen.getByLabelText('Search by name, @username or network'), 'bra');
    expect(screen.queryByRole('button', {name: /^Move /})).toBeNull();
  });

  it('a connected channel row links to its Publish page, in the view used last', async () => {
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await screen.findByText('Alpha');
    const row = screen.getByText('Alpha').closest('li')!;
    await waitFor(() => expect(within(row).getByRole('link', {name: 'Publish'}).getAttribute('href')).toBe('/publish/queue?channel=c1'));
  });

  it('a single channel cannot be moved', async () => {
    channels = [channels[0]!];
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await screen.findByText('Alpha');
    expect(screen.queryByRole('button', {name: /^Move /})).toBeNull();
  });
});

describe('channel rows', () => {
  it('each channel row shows its weekly posting goal without a popover, or a link to set one', async () => {
    channels = [makeChannel({id: 'c1', displayName: 'Alpha', postingGoal: 5}), makeChannel({id: 'c2', displayName: 'Bravo', postingGoal: null, postingSchedule: null, position: 1})];
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    const alpha = (await screen.findByText('Alpha')).closest('li')!;
    expect(within(alpha).getByText('5 times/week')).toBeTruthy();
    const bravo = screen.getByText('Bravo').closest('li')!;
    await userEvent.setup().click(within(bravo).getByRole('button', {name: 'Set a posting goal'}));
    expect(await screen.findByRole('dialog', {name: 'Channel settings'})).toBeTruthy();
  });

  it('each channel row shows its time zone and posting times, and the list is searched and filtered by network', async () => {
    channels = [
      makeChannel({id: 'c1', displayName: 'Alpha', timezone: 'Europe/Warsaw', postingSchedule: scheduleWithTime(scheduleWithTime(emptySchedule(), 1, '09:00'), 2, '10:00')}),
      makeChannel({id: 'c2', platform: 'THREADS', displayName: 'Bravo', username: 'bravo', timezone: 'Asia/Tokyo', postingSchedule: null, position: 1}),
    ];
    const user = userEvent.setup();
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    const alpha = (await screen.findByText('Alpha')).closest('li')!;
    expect(within(alpha).getByText('Europe/Warsaw')).toBeTruthy();
    expect(within(alpha).getByText('2 per week')).toBeTruthy();
    expect(within(screen.getByText('Bravo').closest('li')!).getByText('No posting times')).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('Networks'), 'THREADS');
    expect(names()).toEqual(['Bravo']);
    await user.selectOptions(screen.getByLabelText('Networks'), '');
    await user.type(screen.getByLabelText('Search by name, @username or network'), 'zzz');
    expect(screen.getByText('No channels match your search.')).toBeTruthy();
    await user.clear(screen.getByLabelText('Search by name, @username or network'));
    await user.type(screen.getByLabelText('Search by name, @username or network'), '@bravo');
    expect(names()).toEqual(['Bravo']);
  });

  it('the network filter only appears when the workspace has more than one network', async () => {
    channels = [makeChannel({id: 'c1', displayName: 'Alpha'}), makeChannel({id: 'c2', displayName: 'Bravo', position: 1})];
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await screen.findByText('Alpha');
    expect(screen.queryByLabelText('Networks')).toBeNull();
  });

  it('a channel that lacks a permission a feature needs says so and offers to reconnect', async () => {
    channels = [makeChannel({id: 'c1', displayName: 'Alpha', missingPermissions: {
      publish: {message: "Plunk can't publish to {network} on this channel yet. Reconnect it and allow Plunk to publish.", memberMessage: "Plunk can't publish to {network} on this channel yet. A workspace admin needs to reconnect it."},
      followers: {message: "To show this channel's insights, reconnect it and allow Plunk to read insights on {network}.", memberMessage: "To show this channel's insights, a workspace admin needs to reconnect it."},
      post_insights: {message: "To show this channel's insights, reconnect it and allow Plunk to read insights on {network}.", memberMessage: "To show this channel's insights, a workspace admin needs to reconnect it."},
    }})];
    const user = userEvent.setup();
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    const warning = await screen.findByTestId('missing-permissions');
    expect(within(warning).getByText('This channel needs new permissions')).toBeTruthy();
    expect(within(warning).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      "Plunk can't publish to TikTok on this channel yet. Reconnect it and allow Plunk to publish.",
      "To show this channel's insights, reconnect it and allow Plunk to read insights on TikTok.",
    ]);
    await user.click(within(warning).getByRole('button', {name: 'Reconnect'}));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', `${base}/tiktok/connect`, {accountId: 'c1'}));
    expect(assign).toHaveBeenCalledWith('https://network.example/consent');
  });

  it('a member is told an admin needs to reconnect and gets no reconnect button', async () => {
    channels = [makeChannel({id: 'c1', displayName: 'Alpha', missingPermissions: {
      publish: {message: 'admin copy {network}', memberMessage: "Plunk can't publish to {network} on this channel yet. A workspace admin needs to reconnect it."},
    }})];
    render(<SocialChannelsSettings workspaceId="studio" canManage={false} />, {wrapper});
    const warning = await screen.findByTestId('missing-permissions');
    expect(within(warning).getByText("Plunk can't publish to TikTok on this channel yet. A workspace admin needs to reconnect it.")).toBeTruthy();
    expect(within(warning).queryByRole('button')).toBeNull();
  });

  it('a channel that lost its connection says so instead of asking for new permissions', async () => {
    channels = [makeChannel({id: 'c1', displayName: 'Alpha', status: 'TOKEN_EXPIRED', missingPermissions: {publish: {message: 'm', memberMessage: 'n'}}})];
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    const lost = await screen.findByTestId('connection-lost');
    expect(lost.textContent).toContain('This channel lost its connection');
    expect(screen.queryByTestId('missing-permissions')).toBeNull();
    expect(screen.getByRole('button', {name: 'Reconnect'})).toBeTruthy();
  });

  it('a healthy channel shows no warning', async () => {
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await screen.findByText('Alpha');
    expect(screen.queryByTestId('missing-permissions')).toBeNull();
    expect(screen.queryByTestId('connection-lost')).toBeNull();
  });

  it('refresh connection in the disconnect dialog closes it instead of disconnecting', async () => {
    channels = [channels[0]!];
    const user = userEvent.setup();
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await user.click(await screen.findByRole('button', {name: 'Disconnect'}));
    const dialog = await screen.findByRole('dialog', {name: 'Disconnect TikTok?'});
    expect(within(dialog).getByText(/Having issues with your connection\? Try/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', {name: 'Refresh connection'}));
    await waitFor(() => expect(screen.queryByRole('dialog', {name: 'Disconnect TikTok?'})).toBeNull());
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', `${base}/tiktok/connect`, {accountId: 'c1'}));
    expect(mocks.fetch).not.toHaveBeenCalledWith('DELETE', expect.anything());
  });

  it('a lost connection offers no refresh hint in the disconnect dialog', async () => {
    channels = [makeChannel({id: 'c1', displayName: 'Alpha', status: 'TOKEN_EXPIRED'})];
    const user = userEvent.setup();
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await user.click(await screen.findByRole('button', {name: 'Disconnect'}));
    const dialog = await screen.findByRole('dialog', {name: 'Disconnect TikTok?'});
    expect(within(dialog).queryByText(/Having issues/)).toBeNull();
  });

  it('every string of the rows and the ordering is translated to pt-BR', () => {
    for (const key of [
      'Move {name} up', 'Move {name} down', 'Networks', 'All networks', 'Set a posting goal', 'Posting times', 'This channel lost its connection',
      'Reconnect this channel to keep publishing.', 'This channel needs new permissions', 'Having issues with your connection? Try', 'first.',
      'Your channels changed since you loaded the page. Refresh and try again.', 'Could not reorder your channels. Try again.',
      "Plunk can't publish to {network} on this channel yet. Reconnect it and allow Plunk to publish.",
      "Plunk can't publish to {network} on this channel yet. A workspace admin needs to reconnect it.",
      "To show this channel's insights, reconnect it and allow Plunk to read insights on {network}.",
      "To show this channel's insights, a workspace admin needs to reconnect it.",
      'To publish replies on {network}, reconnect this channel and allow Plunk to post them.',
      'To publish replies on {network}, a workspace admin needs to reconnect this channel.',
      'To add a cover to Reels on {network}, reconnect this channel and allow Plunk to set it.',
      'To add a cover to Reels on {network}, a workspace admin needs to reconnect this channel.',
    ]) expect((ptBR as Record<string, string>)[key], key).toBeTruthy();
  });

  it('every locale names the network wherever english does', () => {
    const entries = Object.entries(ptBR as Record<string, string>).filter(([key]) => key.includes('{network}'));
    expect(entries.length).toBeGreaterThanOrEqual(8);
    for (const [key, copy] of entries) expect(copy, key).toContain('{network}');
  });
});

describe('connect channel dialog', () => {
  const connectBody = {success: true, data: {url: 'https://network.example/consent'}};
  beforeEach(() => {
    channels = [];
    mocks.fetch.mockImplementation(async (method, path) => {
      if (method === 'GET' && path === base) return {success: true, data: channels};
      if (method === 'POST' && /\/(instagram|facebook)\/connect$/.test(path)) return connectBody;
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
  });

  async function openGrid() {
    const user = userEvent.setup();
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await user.click(await screen.findByRole('button', {name: 'Connect channel'}));
    const grid = await screen.findByRole('dialog', {name: 'Connect a new channel'});
    return {user, grid};
  }

  it('the connect button opens the network grid, in alphabetical order', async () => {
    const {grid} = await openGrid();
    const cards = within(grid).getAllByRole('button').map(button => button.querySelector('span.font-medium')?.textContent).filter(Boolean);
    expect(cards).toEqual([...cards].sort((a, b) => a!.localeCompare(b!)));
    expect(cards).toEqual(expect.arrayContaining(['Facebook', 'Instagram', 'Pinterest', 'Telegram', 'Threads', 'TikTok', 'YouTube']));
  });

  it('instagram shows its method step inside the same dialog and can go back', async () => {
    const {user, grid} = await openGrid();
    await user.click(within(grid).getByRole('button', {name: /Instagram Business, Creator or Personal/}));
    const methods = await screen.findByRole('dialog', {name: 'How would you like to connect your Instagram account?'});
    expect(methods).toBe(grid);
    await user.click(within(methods).getByRole('button', {name: 'Back'}));
    expect(await screen.findByRole('dialog', {name: 'Connect a new channel'})).toBeTruthy();
  });

  it('the instagram step offers the instagram login and facebook cards side by side, links its help and asks before closing', async () => {
    const {user, grid} = await openGrid();
    await user.click(within(grid).getByRole('button', {name: /Instagram Business, Creator or Personal/}));
    const methods = await screen.findByRole('dialog', {name: 'How would you like to connect your Instagram account?'});
    expect(within(methods).getByRole('button', {name: 'Connect to Instagram'})).toBeTruthy();
    expect(within(methods).getByRole('button', {name: 'Connect through Facebook'})).toBeTruthy();
    await user.click(within(methods).getByRole('button', {name: 'Help'}));
    expect(screen.getByRole('menuitem', {name: 'Finding your Instagram account type'}).getAttribute('href')).toBe('https://help.instagram.com/138925576505882');
    await user.keyboard('{Escape}');
    await user.keyboard('{Escape}');
    const confirm = await screen.findByRole('dialog', {name: 'Instagram Connection in Progress'});
    await user.click(within(confirm).getByRole('button', {name: 'Continue Connection'}));
    expect(screen.getByRole('dialog', {name: 'How would you like to connect your Instagram account?'})).toBeTruthy();
  });

  it('an oauth network leaves for its consent screen in the same tab', async () => {
    const {user, grid} = await openGrid();
    await user.click(within(grid).getByRole('button', {name: /Instagram Business, Creator or Personal/}));
    await user.click(await screen.findByRole('button', {name: 'Connect to Instagram'}));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://network.example/consent'));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', `${base}/instagram/connect`, {method: 'INSTAGRAM'});
  });

  it('connect through facebook on the instagram step leaves for the facebook login', async () => {
    const {user, grid} = await openGrid();
    await user.click(within(grid).getByRole('button', {name: /Instagram Business, Creator or Personal/}));
    await user.click(await screen.findByRole('button', {name: 'Connect through Facebook'}));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://network.example/consent'));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', `${base}/instagram/connect`, {method: 'UNIFIED'});
  });

  it('instagram details connect opens the method step in the dialog', async () => {
    const {user, grid} = await openGrid();
    await user.click(within(grid).getByRole('button', {name: 'More details about Instagram'}));
    expect(await screen.findByText('Why Instagram')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Connect Instagram'}));
    expect(await screen.findByRole('dialog', {name: 'How would you like to connect your Instagram account?'})).toBeTruthy();
  });

  it('closing the network list does not ask for confirmation', async () => {
    const {user} = await openGrid();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('an instagram login channel offers to link a facebook page, which reconnects that card through facebook', async () => {
    channels = [makeChannel({id: 'ig1', platform: 'INSTAGRAM', displayName: 'Studio IG', username: 'studio_ig', metaLogin: 'INSTAGRAM'})];
    const user = userEvent.setup();
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await user.click(await screen.findByRole('button', {name: 'Link to a Facebook Page'}));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', {name: 'Connect through Facebook'}));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', `${base}/instagram/connect`, {accountId: 'ig1', method: 'UNIFIED'}));
  });

  it('an empty workspace shows only the empty state with a connect button', async () => {
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    expect(await screen.findByText('No channels connected')).toBeTruthy();
    expect(screen.queryByLabelText('Search by name, @username or network')).toBeNull();
    expect(screen.getAllByRole('button', {name: 'Connect channel'}).length).toBeGreaterThanOrEqual(1);
  });
});

describe('channel list pagination', () => {
  const many = () => publish(Array.from({length: 60}, (_, index) => `Channel ${String(index + 1).padStart(2, '0')}`));
  const rows = () => screen.getAllByRole('listitem').filter(item => item.querySelector('p')).length;

  it('shows 25 channels at a time and loads the next page without repeating a channel', async () => {
    many();
    const user = userEvent.setup();
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await screen.findByText('Channel 01');
    expect(rows()).toBe(25);
    expect(screen.queryByText('Channel 26')).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Load more'}));
    expect(rows()).toBe(50);
    expect(screen.getByText('Channel 50')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Load more'}));
    expect(rows()).toBe(60);
    expect(new Set(names()).size).toBe(60);
    expect(screen.queryByRole('button', {name: 'Load more'})).toBeNull();
  });

  it('loads the next page by itself when the end of the list scrolls into view', async () => {
    many();
    let notify: (entries: {isIntersecting: boolean}[]) => void = () => undefined;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: {isIntersecting: boolean}[]) => void) { notify = callback; }
      observe() {}
      disconnect() {}
      unobserve() {}
    });
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await screen.findByText('Channel 01');
    expect(rows()).toBe(25);
    act(() => notify([{isIntersecting: false}]));
    expect(rows()).toBe(25);
    act(() => notify([{isIntersecting: true}]));
    await waitFor(() => expect(rows()).toBe(50));
  });

  it('a search covers channels that are not loaded yet, and clearing it starts from the first page again', async () => {
    many();
    const user = userEvent.setup();
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await screen.findByText('Channel 01');
    await user.click(screen.getByRole('button', {name: 'Load more'}));
    expect(rows()).toBe(50);
    const search = screen.getByLabelText('Search by name, @username or network');
    fireEvent.change(search, {target: {value: 'channel 57'}});
    expect(names()).toEqual(['Channel 57']);
    fireEvent.change(search, {target: {value: ''}});
    await waitFor(() => expect(rows()).toBe(25));
  });

  it('reordering a paged list still sends every channel of the workspace', async () => {
    many();
    const user = userEvent.setup();
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    await user.click(await screen.findByRole('button', {name: 'Move Channel 01 down'}));
    const put = mocks.fetch.mock.calls.find(call => call[0] === 'PUT')!;
    expect((put[2] as {ids: string[]}).ids).toHaveLength(60);
    expect((screen.getByRole('button', {name: 'Move Channel 25 down'}) as HTMLButtonElement).disabled).toBe(false);
  });

  it('translates the load more control', () => {
    expect((ptBR as Record<string, string>)['Load more']).toBe('Carregar mais');
  });
});
