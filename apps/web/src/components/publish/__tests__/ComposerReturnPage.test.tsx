import type {ComposerDataDto, SocialChannelDto} from '@plunk/types';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SWRConfig} from 'swr';
import {describe, expect, it, vi} from 'vitest';

import {closePostComposer, openPostComposer} from '../composer/composerStore';
import {GlobalPostComposer, composerAccounts} from '../composer/GlobalPostComposer';
import {installDomShims} from './libraryFixtures';
import {afterEach, beforeEach} from 'vitest';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
  swr: vi.fn<(path: string) => Promise<unknown>>(),
  router: {isReady: true, pathname: '/publish/calendar', query: {} as Record<string, string>, replace: vi.fn(), push: vi.fn(), asPath: '/publish/calendar?view=week', back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}},
  channels: [] as unknown[],
  ai: false,
}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('../../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: 'studio'}})}));
vi.mock('../../../lib/hooks/useUser', () => ({useUser: () => ({data: {id: 'u1'}})}));
vi.mock('../../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {ai: {enabled: mocks.ai}}}})}));
vi.mock('../../../lib/hooks/useSocialChannels', () => ({useSocialChannels: () => ({channels: mocks.channels})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

const channel = (id: string, position: number, extra: Partial<SocialChannelDto> = {}) =>
  ({id, platform: 'INSTAGRAM', platformUserId: id, username: id, displayName: `Channel ${id}`, avatarUrl: null, status: 'CONNECTED', position, metaLogin: 'INSTAGRAM', ...extra}) as unknown as SocialChannelDto;
type Signatures = NonNullable<ComposerDataDto['composer']>['signatures'];
const bundle = (timezone = 'America/Sao_Paulo', signatures: Signatures = []): ComposerDataDto => ({
  composerKey: 'k',
  composer: {
    accounts: Object.fromEntries(['a', 'b'].map(id => [id, {timezone, postingSchedule: null, hasPostingSchedule: true, live: true, platformConfig: {platform: 'INSTAGRAM', contentTypes: ['instagram_feed'], maxContentLength: 2200, maxHashtags: 5, altTextMaxLength: 1000, missingPermissions: {}}}])),
    labels: [],
    signatures,
  },
});

function mount() {
  return render(
    <SWRConfig value={{provider: () => new Map(), dedupingInterval: 0, fetcher: (path: string) => mocks.swr(path)}}>
      <GlobalPostComposer />
    </SWRConfig>,
  );
}

beforeEach(() => {
  installDomShims();
  window.localStorage.clear();
  mocks.channels = [channel('b', 2), channel('a', 1), channel('gone', 3, {status: 'DISCONNECTED' as never})];
  mocks.router.query = {};
  mocks.router.replace.mockReset();
  mocks.swr.mockReset();
  mocks.swr.mockResolvedValue({success: true, data: bundle()});
  mocks.fetch.mockReset();
  mocks.ai = false;
});
afterEach(() => {
  act(() => closePostComposer());
  vi.unstubAllGlobals();
});

// Ported from TryPost: tests/Browser/ComposerReturnPageTest.php and ComposerSharedDataTest.php, and the global opening of PostComposerDialogTest.php.
describe('global post composer', () => {
  it('the composer opens only on request and its channels come in the workspace order, without disconnected ones', async () => {
    mount();
    expect(screen.queryByTestId('post-composer-dialog')).toBeNull();
    act(() => openPostComposer());
    expect(await screen.findByTestId('post-composer-dialog')).toBeTruthy();
    await userEvent.click(screen.getByTestId('composer-add-account'));
    await waitFor(() => expect(screen.getAllByTestId(/^composer-account-option-/).map(node => node.getAttribute('data-testid'))).toEqual(['composer-account-option-a', 'composer-account-option-b']));
  });

  it('new post buttons open the global dialog without changing the page URL', async () => {
    mount();
    act(() => openPostComposer());
    await screen.findByTestId('post-composer-dialog');
    expect(mocks.router.replace).not.toHaveBeenCalled();
    expect(mocks.router.push).not.toHaveBeenCalled();
  });

  it('a post started from the sidebar stays on the page it was started from, also after closing', async () => {
    mount();
    act(() => openPostComposer());
    await screen.findByTestId('post-composer-dialog');
    await userEvent.click(screen.getByTestId('composer-close'));
    await waitFor(() => expect(screen.queryByTestId('post-composer-dialog')).toBeNull());
    expect(mocks.router.push).not.toHaveBeenCalled();
    expect(mocks.router.replace).not.toHaveBeenCalled();
  });

  it('?compose=1 opens the composer and takes only that parameter off the address', async () => {
    mocks.router.query = {compose: '1', channel: 'a', view: 'week'};
    mount();
    expect(await screen.findByTestId('post-composer-dialog')).toBeTruthy();
    expect(mocks.router.replace).toHaveBeenCalledWith({pathname: '/publish/calendar', query: {channel: 'a', view: 'week'}}, undefined, {shallow: true});
  });

  it('scheduling a post from a free calendar slot opens on that day and channel, and saving stays on the calendar', async () => {
    mocks.fetch.mockResolvedValue({success: true, data: []});
    mount();
    act(() => openPostComposer({date: '2099-01-05T09:00', socialAccountIds: ['a'], queueSlot: '2099-01-05T12:00:00.000Z'}));
    await screen.findByTestId('composer-account-a');
    const user = userEvent.setup();
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    expect((screen.getByTestId('composer-schedule-date') as HTMLInputElement).value).toBe('2099-01-05');
    await user.click(screen.getByTestId('composer-schedule-picker-back'));
    await user.keyboard('{Escape}');
    await user.click(screen.getByTestId('composer-save-draft'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/posts', expect.objectContaining({status: 'draft', destinations: [expect.objectContaining({social_account_id: 'a'})]})));
    await waitFor(() => expect(screen.queryByTestId('post-composer-dialog')).toBeNull());
    expect(mocks.router.push).not.toHaveBeenCalled();
  });

  it('a save the server refuses keeps the composer open with its message', async () => {
    mocks.fetch.mockRejectedValue(new Error('The queue is being updated. Please try again.'));
    mount();
    act(() => openPostComposer({socialAccountIds: ['a']}));
    await screen.findByTestId('composer-account-a');
    await userEvent.click(screen.getByTestId('composer-save-draft'));
    expect((await screen.findByTestId('composer-errors')).textContent).toBe('The queue is being updated. Please try again.');
    expect(screen.getByTestId('post-composer-dialog')).toBeTruthy();
  });

  it('create another reopens a fresh composer after saving a draft', async () => {
    mocks.fetch.mockResolvedValue({success: true, data: []});
    mount();
    act(() => openPostComposer({socialAccountIds: ['a']}));
    await screen.findByTestId('composer-account-a');
    const user = userEvent.setup();
    await user.type(screen.getByTestId('composer-caption-a'), 'First');
    await user.click(screen.getByTestId('composer-create-another'));
    await user.click(screen.getByTestId('composer-save-draft'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('composer-account-a')).toBeNull());
    expect(screen.getByTestId('post-composer-dialog')).toBeTruthy();
    expect((screen.getByTestId('composer-base-content') as HTMLTextAreaElement).value).toBe('');
  });

  it('the AI assistant button follows ai.enabled of the config', async () => {
    mocks.ai = true;
    const on = mount();
    act(() => openPostComposer());
    await screen.findByTestId('post-composer-dialog');
    // D6 adds the panel: the button is there when the server has an AI key and the Templates button too.
    expect(screen.getByTestId('composer-ai-assistant')).toBeTruthy();
    expect(screen.getByTestId('composer-templates-toggle')).toBeTruthy();
    act(() => closePostComposer());
    on.unmount();
    mocks.ai = false;
    mount();
    act(() => openPostComposer());
    await screen.findByTestId('post-composer-dialog');
    expect(screen.queryByTestId('composer-ai-assistant')).toBeNull();
  });
});

describe('composer data', () => {
  it('maps a channel to its composer account with the zone, posting times and limits of the bundle', () => {
    const accounts = composerAccounts([channel('b', 2), channel('a', 1, {metaLogin: 'UNIFIED'} as never), channel('x', 3)], bundle('Asia/Tokyo').composer);
    expect(accounts.map(account => account.id)).toEqual(['a', 'b']);
    expect(accounts[0]).toMatchObject({platform: 'INSTAGRAM', timezone: 'Asia/Tokyo', has_posting_schedule: true, live: true, meta_login: 'FACEBOOK', max_content_length: 2200, max_hashtags: 5, content_types: ['instagram_feed']});
    expect(accounts[1]!.meta_login).toBe('INSTAGRAM');
    expect(composerAccounts([channel('a', 1)], null)).toEqual([]);
  });

  it('the next composer open shows a channel time zone the user just changed without a page visit', async () => {
    mount();
    act(() => openPostComposer({socialAccountIds: ['a']}));
    await screen.findByTestId('composer-account-a');
    act(() => closePostComposer());
    await waitFor(() => expect(screen.queryByTestId('post-composer-dialog')).toBeNull());
    mocks.swr.mockResolvedValue({success: true, data: bundle('Asia/Tokyo')});
    act(() => openPostComposer({socialAccountIds: ['a']}));
    await screen.findByTestId('composer-account-a');
    // The first dialog was torn down while open, so Radix may still hold the page's pointer lock.
    fireEvent.click(screen.getByTestId('composer-schedule-trigger'));
    fireEvent.click(await screen.findByTestId('composer-schedule-custom'));
    expect(screen.getByTestId('composer-schedule-timezone').textContent).toBe('Asia/Tokyo');
    expect(mocks.swr.mock.calls.filter(([path]) => path === '/workspaces/studio/composer').length).toBeGreaterThanOrEqual(2);
  });

  it('a signature created in the composer is there when the composer opens again', async () => {
    mocks.swr.mockResolvedValue({success: true, data: bundle('America/Sao_Paulo', [{id: 's1', name: 'Existing', content: 'bye'}])});
    mount();
    act(() => openPostComposer({socialAccountIds: ['a']}));
    const user = userEvent.setup();
    await screen.findByTestId('composer-account-a');
    await user.click(screen.getByTestId('composer-a-signature'));
    expect(screen.getByTestId('composer-a-signature-option-s1').textContent).toContain('Existing');
  });
});
