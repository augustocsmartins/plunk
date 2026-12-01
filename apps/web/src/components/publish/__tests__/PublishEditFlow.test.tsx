import type {ComposerDataDto, PostDto, SocialChannelDto} from '@plunk/types';
import {act, cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {closePostComposer, openPostComposer} from '../composer/composerStore';
import {GlobalPostComposer, announceQueued, editStart, metaForUpdate} from '../composer/GlobalPostComposer';
import {composerAccounts} from '../composer/GlobalPostComposer';
import {card} from './publishHarness';
import {installDomShims} from './libraryFixtures';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
  swr: vi.fn<(path: string) => Promise<unknown>>(),
  router: {isReady: true, pathname: '/publish/queue', query: {} as Record<string, string>, replace: vi.fn(), push: vi.fn(), asPath: '/publish/queue', back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}},
  channels: [] as unknown[],
  toast: {success: vi.fn(), error: vi.fn()},
}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('../../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: 'studio'}})}));
vi.mock('../../../lib/hooks/useUser', () => ({useUser: () => ({data: {id: 'u1'}})}));
vi.mock('../../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {ai: {enabled: false}}}})}));
vi.mock('../../../lib/hooks/useSocialChannels', () => ({useSocialChannels: () => ({channels: mocks.channels})}));
vi.mock('sonner', () => ({toast: mocks.toast}));

const channel = (id: string, position: number) => ({id, platform: 'INSTAGRAM', platformUserId: id, username: id, displayName: `Channel ${id}`, avatarUrl: null, status: 'CONNECTED', position, metaLogin: 'INSTAGRAM'}) as unknown as SocialChannelDto;
const bundle = (): ComposerDataDto => ({
  composerKey: 'k',
  composer: {
    accounts: Object.fromEntries(['a', 'b'].map(id => [id, {timezone: 'UTC', postingSchedule: null, hasPostingSchedule: true, live: true, platformConfig: {platform: 'INSTAGRAM', contentTypes: ['instagram_feed'], maxContentLength: 2200, maxHashtags: 5, altTextMaxLength: 1000, missingPermissions: {}}}])),
    labels: [],
    signatures: [],
  },
});
const mount = () => render(<SWRConfig value={{provider: () => new Map(), dedupingInterval: 0, fetcher: (path: string) => mocks.swr(path)}}><GlobalPostComposer /></SWRConfig>);
const dto = (id: string, extra: Partial<PostDto> = {}): PostDto => card(id, {socialAccountId: 'a', content: 'Saved text', status: 'draft', scheduledAt: null, scheduleMode: null, ...extra}) as PostDto;
const uuid = '6f1f3c1e-5a3b-4a52-9c1c-0d1f0a2b3c4d';

beforeEach(() => {
  installDomShims();
  window.localStorage.clear();
  mocks.channels = [channel('b', 2), channel('a', 1)];
  mocks.router.pathname = '/publish/queue';
  mocks.router.asPath = '/publish/queue';
  mocks.router.query = {};
  mocks.router.replace.mockReset();
  mocks.router.push.mockReset();
  mocks.swr.mockReset();
  mocks.swr.mockResolvedValue({success: true, data: bundle()});
  mocks.fetch.mockReset();
  mocks.toast.success.mockReset();
  mocks.toast.error.mockReset();
});
afterEach(() => {
  act(() => closePostComposer());
  cleanup();
  vi.unstubAllGlobals();
});

// Ported from TryPost: PostControllerTest (edit and update flows), ComposerReturnPageTest, ComposerUnsavedChangesTest and PublishBoardTest rows 575, 593 and 1548.
describe('editing a saved post', () => {
  it('a draft opens in the composer with its text, and saving it sends a PUT and stays on the page', async () => {
    mocks.router.pathname = '/publish/drafts';
    mocks.router.asPath = '/publish/drafts';
    mocks.fetch.mockResolvedValue({success: true, data: {post: dto('p1'), action: null}});
    mount();
    act(() => openPostComposer({edit: dto('p1')}));
    expect(await screen.findByTestId('post-composer-dialog')).toBeTruthy();
    expect((await screen.findByTestId('composer-caption-a') as HTMLTextAreaElement).value).toBe('Saved text');
    await userEvent.click(await screen.findByTestId('composer-save-draft'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('PUT', '/workspaces/studio/posts/p1', expect.objectContaining({status: 'draft', content: 'Saved text'})));
    await waitFor(() => expect(screen.queryByTestId('post-composer-dialog')).toBeNull());
    expect(mocks.router.replace).not.toHaveBeenCalled();
    expect(mocks.router.push).not.toHaveBeenCalled();
  });

  it('moving a scheduled post to drafts from the editor goes to the drafts tab', async () => {
    mocks.fetch.mockResolvedValue({success: true, data: {post: dto('p1'), action: null}});
    mount();
    act(() => openPostComposer({edit: dto('p1', {status: 'scheduled', scheduledAt: '2099-01-05T12:00:00Z', scheduleMode: 'custom'})}));
    await userEvent.click(await screen.findByTestId('composer-save-draft'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('PUT', '/workspaces/studio/posts/p1', expect.objectContaining({status: 'draft'})));
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/publish/drafts'));
  });

  it('saving a draft from a channel page goes to that channel drafts tab', async () => {
    mocks.router.pathname = '/publish/queue';
    mocks.router.query = {channel: 'a'};
    mocks.fetch.mockResolvedValue({success: true, data: {post: dto('p1'), action: null}});
    mount();
    act(() => openPostComposer({edit: dto('p1', {status: 'scheduled', scheduledAt: '2099-01-05T12:00:00Z', scheduleMode: 'custom'})}));
    await userEvent.click(await screen.findByTestId('composer-save-draft'));
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/publish/drafts?channel=a'));
  });

  it('saving a draft from the calendar stays on the calendar', async () => {
    mocks.router.pathname = '/publish/calendar';
    mocks.router.asPath = '/publish/calendar?view=week';
    mocks.router.query = {view: 'week'};
    mocks.fetch.mockResolvedValue({success: true, data: {post: dto('p1'), action: null}});
    mount();
    act(() => openPostComposer({edit: dto('p1')}));
    await userEvent.click(await screen.findByTestId('composer-save-draft'));
    await waitFor(() => expect(screen.queryByTestId('post-composer-dialog')).toBeNull());
    expect(mocks.router.replace).not.toHaveBeenCalled();
  });

  it('a new draft from the publish list goes to the drafts tab', async () => {
    mocks.fetch.mockResolvedValue({success: true, data: []});
    mount();
    act(() => openPostComposer({socialAccountIds: ['a']}));
    await userEvent.click(await screen.findByTestId('composer-save-draft'));
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/publish/drafts'));
  });

  it('a post saved away from the publish pages stays where it was', async () => {
    mocks.router.pathname = '/analytics';
    mocks.router.asPath = '/analytics?range=7d';
    mocks.router.query = {range: '7d'};
    mocks.fetch.mockResolvedValue({success: true, data: []});
    mount();
    act(() => openPostComposer({socialAccountIds: ['a']}));
    await userEvent.click(await screen.findByTestId('composer-save-draft'));
    await waitFor(() => expect(screen.queryByTestId('post-composer-dialog')).toBeNull());
    expect(mocks.router.replace).not.toHaveBeenCalled();
  });

  it('adding to the queue toasts that the post was added, with a link to its details; several channels say how many', () => {
    const notify = vi.fn();
    const onView = vi.fn();
    const t = (key: string, vars?: Record<string, string | number>) => key.replace('{count}', String(vars?.count ?? ''));
    announceQueued({count: 1, editing: false, first: dto('n1', {status: 'scheduled'}), t, notify, onView});
    expect(notify).toHaveBeenLastCalledWith('Your post was added to the queue.', {action: {label: 'View post', onClick: expect.any(Function)}});
    (notify.mock.calls[0]![1] as {action: {onClick: () => void}}).action.onClick();
    expect(onView).toHaveBeenCalledWith(expect.objectContaining({id: 'n1'}));
    announceQueued({count: 3, editing: false, first: dto('n1'), t, notify, onView});
    expect(notify.mock.calls[1]![0]).toBe('Your 3 posts were added to the queue.');
    announceQueued({count: 1, editing: true, first: null, t, notify, onView});
    expect(notify).toHaveBeenLastCalledWith('Your post was added to the queue.', undefined);
  });

  it('a draft toasts nothing', async () => {
    mocks.fetch.mockResolvedValue({success: true, data: [dto('n1')]});
    mount();
    act(() => openPostComposer({socialAccountIds: ['a']}));
    await userEvent.click(await screen.findByTestId('composer-save-draft'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });
});

describe('opening an edit', () => {
  it('?edit=<id> loads the post, opens it and takes the parameter off the address', async () => {
    mocks.router.query = {edit: uuid, channel: 'a'};
    mocks.fetch.mockResolvedValue({success: true, data: dto(uuid)});
    mount();
    expect(await screen.findByTestId('post-composer-dialog')).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledWith('GET', `/workspaces/studio/posts/${uuid}`);
    expect(mocks.router.replace).toHaveBeenCalledWith({pathname: '/publish/queue', query: {channel: 'a'}}, undefined, {shallow: true});
  });

  it('a malformed edit id is ignored instead of failing the page', async () => {
    mocks.router.query = {edit: 'not-an-id'};
    mount();
    await act(async () => undefined);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(screen.queryByTestId('post-composer-dialog')).toBeNull();
  });

  it('a post that can no longer be edited opens its details instead', async () => {
    mocks.router.query = {edit: uuid};
    mocks.fetch.mockResolvedValue({success: true, data: dto(uuid, {status: 'published', socialAccountId: 'a'})});
    mount();
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith(`/publish/sent?channel=a&post=${uuid}`));
    expect(screen.queryByTestId('post-composer-dialog')).toBeNull();
  });

  it('a scheduled post whose channel is gone does not open the composer', async () => {
    mount();
    act(() => openPostComposer({edit: dto('p1', {status: 'scheduled', scheduledAt: '2099-01-05T12:00:00Z', socialAccountId: 'gone'})}));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("This post's channel is no longer connected."));
    expect(screen.queryByTestId('post-composer-dialog')).toBeNull();
  });

  it('a draft whose channel is gone opens in the composer and is recovered onto a new channel, keeping its text and labels', async () => {
    const accounts = composerAccounts([channel('a', 1)], bundle().composer);
    const start = editStart(dto('p1', {socialAccountId: 'gone', labelIds: ['l1'], content: 'Keep me'}), accounts);
    expect(start.gone).toBe(false);
    expect(start.initialPost).toBeNull();
    expect(start.initialDraft).toEqual(expect.objectContaining({content: 'Keep me', label_ids: ['l1']}));
    mocks.fetch.mockResolvedValue({success: true, data: []});
    mount();
    act(() => openPostComposer({edit: dto('p1', {socialAccountId: null as never, content: 'Keep me'})}));
    await screen.findByTestId('post-composer-dialog');
    await userEvent.click(await screen.findByTestId('composer-add-account'));
    await userEvent.click(await screen.findByTestId('composer-account-option-a'));
    await userEvent.click(await screen.findByTestId('composer-save-draft'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/posts', expect.objectContaining({content: 'Keep me'})));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('DELETE', '/workspaces/studio/posts/p1'));
  });

  it('?compose=1 and its date open the composer on that day and leave the other parameters', async () => {
    mocks.router.pathname = '/publish/calendar';
    mocks.router.query = {compose: '1', date: '2099-01-05', view: 'week'};
    mount();
    expect(await screen.findByTestId('post-composer-dialog')).toBeTruthy();
    expect(mocks.router.replace).toHaveBeenCalledWith({pathname: '/publish/calendar', query: {view: 'week'}}, undefined, {shallow: true});
  });

  it('compose on the board opens the composer there and closing it stays on the board with its grouping', async () => {
    mocks.router.pathname = '/publish/board';
    mocks.router.asPath = '/publish/board?group=tag';
    mocks.router.query = {compose: '1', group: 'tag'};
    mount();
    await screen.findByTestId('post-composer-dialog');
    expect(mocks.router.replace).toHaveBeenCalledWith({pathname: '/publish/board', query: {group: 'tag'}}, undefined, {shallow: true});
    mocks.router.replace.mockClear();
    await userEvent.click(screen.getByTestId('composer-close'));
    await waitFor(() => expect(screen.queryByTestId('post-composer-dialog')).toBeNull());
    expect(mocks.router.replace).not.toHaveBeenCalled();
    expect(mocks.router.push).not.toHaveBeenCalled();
  });

  it('editing a post from its board card lands back on the board after closing', async () => {
    mocks.router.pathname = '/publish/board';
    mocks.router.asPath = '/publish/board';
    mount();
    act(() => openPostComposer({edit: dto('p1')}));
    await userEvent.click(await screen.findByTestId('composer-close'));
    await waitFor(() => expect(screen.queryByTestId('post-composer-dialog')).toBeNull());
    expect(mocks.router.replace).not.toHaveBeenCalled();
    expect(mocks.router.push).not.toHaveBeenCalled();
  });

  it('editing a post from its board card lands back on the board after saving', async () => {
    mocks.router.pathname = '/publish/board';
    mocks.router.asPath = '/publish/board';
    mocks.fetch.mockResolvedValue({success: true, data: {post: dto('p1'), action: null}});
    mount();
    act(() => openPostComposer({edit: dto('p1')}));
    await userEvent.click(await screen.findByTestId('composer-save-draft'));
    await waitFor(() => expect(screen.queryByTestId('post-composer-dialog')).toBeNull());
    expect(mocks.router.replace).not.toHaveBeenCalled();
    expect(mocks.router.push).not.toHaveBeenCalled();
  });
});

describe('leaving an edited post', () => {
  it('a save that fails keeps the edited post open and still asks before closing, then saves once fixed', async () => {
    mocks.fetch.mockRejectedValueOnce(new Error('The queue is being updated. Please try again.')).mockResolvedValue({success: true, data: {post: dto('p1'), action: null}});
    mount();
    act(() => openPostComposer({edit: dto('p1')}));
    const user = userEvent.setup();
    await user.type(await screen.findByTestId('composer-caption-a'), ' more');
    await user.click(screen.getByTestId('composer-save-draft'));
    expect((await screen.findByTestId('composer-errors')).textContent).toBe('The queue is being updated. Please try again.');
    await user.click(screen.getByTestId('composer-close'));
    expect(await screen.findByTestId('composer-unsaved-dialog')).toBeTruthy();
    await user.click(screen.getByTestId('composer-unsaved-cancel'));
    await user.click(screen.getByTestId('composer-save-draft'));
    await waitFor(() => expect(screen.queryByTestId('post-composer-dialog')).toBeNull());
  });

  it('closing an edited post that changed asks first', async () => {
    mount();
    act(() => openPostComposer({edit: dto('p1')}));
    await userEvent.type(await screen.findByTestId('composer-caption-a'), ' changed');
    await userEvent.click(screen.getByTestId('composer-close'));
    expect(await screen.findByTestId('composer-unsaved-dialog')).toBeTruthy();
    expect(screen.getByTestId('post-composer-dialog')).toBeTruthy();
  });
});

describe('what an edit sends', () => {
  it('replies the editor did not touch are left out, and removed ones go as null', () => {
    expect(metaForUpdate({thread_replies: [{text: 'a'}], first: 1}, {thread_replies: [{text: 'a'}], first: 2})).toEqual({first: 2});
    expect(metaForUpdate({thread_replies: [{text: 'a'}]}, {first: 2})).toEqual({first: 2, thread_replies: null});
    expect(metaForUpdate({}, {thread_replies: [{text: 'b'}]})).toEqual({thread_replies: [{text: 'b'}]});
  });
});
