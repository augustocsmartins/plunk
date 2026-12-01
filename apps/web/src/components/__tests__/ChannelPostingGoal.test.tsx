import type {SocialChannelDto} from '@plunk/types';
import {act, cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {generatePostingSchedule} from '@plunk/shared';

import ptBR from '../../lib/i18n/locales/pt-BR.json';
import {ChannelPostingGoalDialog, POSTING_DOCS_URL} from '../ChannelPostingGoalDialog';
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
let generated: Array<{mode: string; goal?: number}>;

const wrapper = ({children}: {children: ReactNode}) => (
  <SWRConfig value={{provider: () => new Map(), fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false}}>{children}</SWRConfig>
);

beforeEach(() => {
  generated = [];
  channels = [makeChannel({id: 'old', displayName: 'Old Channel'})];
  window.sessionStorage.clear();
  mocks.router.query = {tab: 'social'};
  mocks.router.replace.mockReset();
  mocks.router.replace.mockResolvedValue(true);
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path, body) => {
    if (method === 'GET' && path === base) return {success: true, data: channels};
    if (method === 'POST' && path.endsWith('/settings/generate')) {
      const input = body as {mode: string; goal?: number};
      generated.push(input);
      const id = path.slice(base.length + 1).split('/')[0]!;
      const schedule = generatePostingSchedule('TIKTOK', input.goal, () => 17);
      channels = channels.map(channel => (channel.id === id ? {...channel, postingGoal: input.goal ?? 3, postingSchedule: schedule} : channel));
      return {success: true, data: channels.find(channel => channel.id === id)};
    }
    if (method === 'GET' && path.endsWith('/settings')) return {success: true, data: {channel: channels[0], otherChannels: []}};
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderDialog(onClose = vi.fn(), onCustomize = vi.fn()) {
  const account = makeChannel({id: 'new', displayName: 'New Channel', postingGoal: 3});
  channels = [account];
  render(<ChannelPostingGoalDialog workspaceId="studio" account={account} onClose={onClose} onCustomize={onCustomize} onSaved={vi.fn()} />, {wrapper});
  return {onClose, onCustomize, user: userEvent.setup()};
}

describe('posting goal flow', () => {
  it('a newly created channel opens the goal flow and saves the chosen goal', async () => {
    const {user, onClose} = renderDialog();
    expect(screen.getByTestId('goal-flow')).toBeTruthy();
    expect(screen.getByText('How many times a week would you like to post?')).toBeTruthy();
    expect((screen.getByRole('radio', {name: /Build a presence/}) as HTMLInputElement).checked).toBe(true);

    await user.click(screen.getByRole('radio', {name: /Reach new heights/}));
    await user.click(screen.getByTestId('goal-next'));
    expect(await screen.findByTestId('goal-recommended')).toBeTruthy();
    expect(generated).toEqual([{mode: 'goal', goal: 5}]);
    expect(screen.getAllByTestId('goal-recommended-row')).toHaveLength(5);

    await user.click(screen.getByTestId('goal-done'));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('the option labels carry the weekly count and a custom goal uses the stepper', async () => {
    const {user} = renderDialog();
    expect(screen.getByTestId('goal-option-1').textContent).toContain('1x');
    expect(screen.getByTestId('goal-option-1').textContent).toContain('Keep it steady · 1 time/week');
    expect(screen.getByTestId('goal-option-3').textContent).toContain('Build a presence · 3 times/week');
    expect(screen.getByTestId('goal-option-5').textContent).toContain('Reach new heights · 5 times/week');
    await user.click(screen.getByRole('radio', {name: 'Choose your goal'}));
    expect(screen.getByTestId('goal-custom-value').textContent).toBe('6');
    await user.click(screen.getByTestId('goal-custom-increase'));
    expect(screen.getByTestId('goal-custom-value').textContent).toBe('7');
    await user.click(screen.getByTestId('goal-next'));
    await screen.findByTestId('goal-recommended');
    expect(generated).toEqual([{mode: 'goal', goal: 7}]);
  });

  it('a goal that cannot be saved says so and stays on the goal step', async () => {
    const {user} = renderDialog();
    mocks.fetch.mockImplementation(async () => { throw Object.assign(new Error('x'), {status: 500}); });
    await user.click(screen.getByTestId('goal-next'));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not save the posting goal. Please try again.');
    expect(screen.getByTestId('goal-flow')).toBeTruthy();
  });

  it('customize goes to the channel settings page', async () => {
    const {user, onCustomize} = renderDialog();
    await user.click(screen.getByTestId('goal-next'));
    await user.click(await screen.findByTestId('goal-customize'));
    expect(onCustomize).toHaveBeenCalledOnce();
  });

  it('the recommended-time help opens above its trigger and links to the docs', async () => {
    const {user} = renderDialog();
    await user.click(screen.getByTestId('goal-help'));
    const popover = await screen.findByTestId('goal-help-popover');
    expect(popover.getAttribute('data-side')).toBe('top');
    expect(within(popover).getByText(/based on Plunk data and industry trends/)).toBeTruthy();
    expect(screen.getByTestId('goal-help-learn-more').getAttribute('href')).toBe(POSTING_DOCS_URL);
    await user.click(screen.getByTestId('goal-help-close'));
    await waitFor(() => expect(screen.queryByTestId('goal-help-popover')).toBeNull());
    expect(screen.getByTestId('goal-flow')).toBeTruthy();
  });

  it('the recommended step bolds the times, orders its footer and shows no success toast', async () => {
    const {user} = renderDialog();
    await user.click(screen.getByTestId('goal-next'));
    const rows = await screen.findAllByTestId('goal-recommended-row');
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const bold = [...row.querySelectorAll('strong')].map(node => node.textContent);
      expect(bold).toHaveLength(2);
      expect(bold[0]).toMatch(/^\d{1,2}:00/);
      expect(row.textContent).toMatch(/ from .* to /);
    }
    const order = ['goal-change', 'goal-customize', 'goal-done'].map(id => screen.getByTestId(id));
    expect(order[0]!.compareDocumentPosition(order[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1]!.compareDocumentPosition(order[2]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('goal-learn-more').getAttribute('href')).toBe(POSTING_DOCS_URL);
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();

    await user.click(screen.getByTestId('goal-change'));
    expect(screen.getByTestId('goal-flow')).toBeTruthy();
    expect(screen.getByTestId('goal-option-3')).toBeTruthy();
  });

  it('connecting a channel fires a confetti burst that cleans up after itself', async () => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date']});
    vi.stubGlobal('matchMedia', (query: string) => ({matches: false, media: query, addEventListener() {}, removeEventListener() {}}));
    renderDialog();
    expect(document.querySelector('[data-testid="confetti-canvas"]')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(document.querySelector('[data-testid="confetti-canvas"]')).toBeNull();
    expect(screen.getByTestId('goal-flow')).toBeTruthy();
  });

  it('confetti stays off when the user prefers reduced motion', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({matches: query.includes('prefers-reduced-motion'), media: query, addEventListener() {}, removeEventListener() {}}));
    renderDialog();
    expect(document.querySelector('[data-testid="confetti-canvas"]')).toBeNull();
    expect(screen.getByTestId('goal-flow')).toBeTruthy();
  });
});

describe('the goal flow opens for the channel a connection created', () => {
  it('comes back from the network, finds the new channel and opens the flow', async () => {
    window.sessionStorage.setItem('plunk.social.known.studio', JSON.stringify(['old']));
    channels = [makeChannel({id: 'old', displayName: 'Old Channel'}), makeChannel({id: 'fresh', displayName: 'Fresh Channel', position: 1})];
    mocks.router.query = {tab: 'social', socialResult: 'connected', workspaceId: 'studio'};
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    expect(await screen.findByTestId('goal-flow')).toBeTruthy();
    expect(window.sessionStorage.getItem('plunk.social.known.studio')).toBeNull();
  });

  it('does not open it when the connection only refreshed a known channel', async () => {
    window.sessionStorage.setItem('plunk.social.known.studio', JSON.stringify(['old']));
    mocks.router.query = {tab: 'social', socialResult: 'connected', workspaceId: 'studio'};
    render(<SocialChannelsSettings workspaceId="studio" canManage />, {wrapper});
    expect(await screen.findByText('Instagram connected.')).toBeTruthy();
    expect(screen.queryByTestId('goal-flow')).toBeNull();
  });

  it('every string of the goal flow is translated to pt-BR', () => {
    for (const key of [
      'How many times a week would you like to post?', "We'll add posting times to your queue to match your goal.", 'Keep it steady', 'Build a presence', 'Reach new heights',
      'Choose your goal', 'Next', "What's a recommended time?", 'Got it', 'Learn more', 'These are your recommended times to post', 'Change goal', 'Customize',
      'Customize them, switch days off and more in the channel settings.', 'Reach and engagement depend on more than timing.', '{day} from {start} to {end}',
      'A recommended time is a posting time suggestion based on Plunk data and industry trends, when your audience is most likely to be active.',
      'Could not save the posting goal. Please try again.',
    ]) expect((ptBR as Record<string, string>)[key], key).toBeTruthy();
  });
});
