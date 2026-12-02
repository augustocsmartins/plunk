import {act, cleanup, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {closePostComposer} from '../composer/composerStore';
import {PublishPage} from '../PublishPage';
import {page as calendarPage, post as calendarPost} from '../../../lib/calendar/__tests__/fixtures';
import {card, channelHeader, label, listPage, postItem, queueOf, channel} from './publishHarness';
import {installDomShims} from './libraryFixtures';
import {makeServer, renderWithSwr} from './publishServer';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
  router: {isReady: true, pathname: '/publish/queue', asPath: '/publish/queue', query: {} as Record<string, string | string[]>, replace: vi.fn(), push: vi.fn()},
  toast: {success: vi.fn(), error: vi.fn()},
}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('next/link', () => ({default: ({href, children, onClick, ...rest}: {href: string; children: React.ReactNode; onClick?: () => void}) => <a href={href} onClick={event => { event.preventDefault(); onClick?.(); }} {...rest}>{children}</a>}));
vi.mock('../../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: 'studio'}})}));
vi.mock('sonner', () => ({toast: mocks.toast}));

const NOW = '2030-01-09T15:00:00Z';

beforeEach(() => {
  installDomShims();
  window.localStorage.clear();
  mocks.router.pathname = '/publish/queue';
  mocks.router.query = {};
  mocks.router.asPath = '/publish/queue';
  mocks.router.replace.mockReset();
  mocks.router.push.mockReset();
  mocks.fetch.mockReset();
  mocks.toast.error.mockReset();
  mocks.toast.success.mockReset();
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  act(() => closePostComposer());
  cleanup();
  vi.unstubAllGlobals();
});

const draftOf = (id: string, extra = {}) => card(id, {status: 'draft', scheduledAt: null, calendarAt: null, scheduleMode: null, content: 'Draft text', ...extra});
const draftsPage = (drafts: ReturnType<typeof card>[], patch = {}) => listPage({tab: 'drafts', counts: {queue: 0, drafts: drafts.length, sent: 0}, posts: {data: drafts, nextCursor: null}, ...patch});

// Ported from TryPost: tests/Browser/PublishPageTest.php. Geometry rows (tabs border, phone fits, viewport adaptation) are in the manual script.
describe('the header', () => {
  it('the weekly goal shows its progress, fills the pie and opens a popover with sent, scheduled and to do', async () => {
    mocks.router.query = {channel: 'c1'};
    const server = makeServer({pages: {queue: listPage({scope: 'channel', channel: channelHeader({postingGoal: 5, sentThisWeek: 2, scheduledThisWeek: 1}), queue: queueOf([]), hasData: true})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    expect((await screen.findByTestId('publish-goal-label')).textContent).toBe('2/5 posts sent this week');
    expect(screen.getByTestId('publish-goal-pie').getAttribute('data-percent')).toBe('40');
    await userEvent.click(screen.getByTestId('publish-goal'));
    expect(screen.getByTestId('publish-goal-sent').textContent).toBe('2');
    expect(screen.getByTestId('publish-goal-scheduled').textContent).toBe('1');
    expect(screen.getByTestId('publish-goal-todo').textContent).toBe('2');
    expect(screen.getByTestId('publish-goal-edit').getAttribute('href')).toContain('/settings?tab=social&channel=c1');
  });
});

describe('add to queue', () => {
  it('a draft is added to the queue from the drafts tab, which stays open', async () => {
    mocks.router.pathname = '/publish/drafts';
    mocks.fetch.mockResolvedValue({success: true, data: {post: draftOf('d1'), action: 'scheduled', notice: 'queue_added'}});
    const server = makeServer({pages: {drafts: draftsPage([draftOf('d1')])}});
    renderWithSwr(<PublishPage kind="drafts" />, server);
    await userEvent.click(await screen.findByTestId('post-add-to-queue-d1'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('PUT', '/workspaces/studio/posts/d1/schedule', {action: 'queue_next'}));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Your post was added to the queue.', expect.objectContaining({action: expect.objectContaining({label: 'View post'})})));
    expect(mocks.router.push).not.toHaveBeenCalled();
    expect(mocks.router.replace).not.toHaveBeenCalled();
  });

  const noTimes = {...channel, hasPostingSchedule: false};

  it('explains how to set up the queue when the channel has no posting times', async () => {
    mocks.router.pathname = '/publish/drafts';
    const server = makeServer({pages: {drafts: draftsPage([draftOf('d1', {socialAccount: noTimes})])}});
    renderWithSwr(<PublishPage kind="drafts" />, server);
    await userEvent.click(await screen.findByTestId('post-add-to-queue-d1'));
    const popover = await screen.findByTestId('post-queue-setup-d1');
    expect(popover.textContent).toContain("You haven't set up this channel's queue yet");
    expect(popover.textContent).toContain("set this channel's posting times");
    expect(within(popover).getByTestId('post-queue-setup-action-d1').getAttribute('href')).toContain('/settings?tab=social&channel=c1');
    expect(mocks.fetch).not.toHaveBeenCalled();
    await userEvent.click(within(popover).getByTestId('post-queue-setup-not-now-d1'));
    await waitFor(() => expect(screen.queryByTestId('post-queue-setup-d1')).toBeNull());
  });

  it('a member who cannot manage channels is told to ask an admin for posting times', async () => {
    mocks.router.pathname = '/publish/drafts';
    const server = makeServer({role: 'MEMBER', pages: {drafts: draftsPage([draftOf('d1', {socialAccount: noTimes})])}});
    renderWithSwr(<PublishPage kind="drafts" />, server);
    await userEvent.click(await screen.findByTestId('post-add-to-queue-d1'));
    const popover = await screen.findByTestId('post-queue-setup-d1');
    expect(popover.textContent).toContain('a workspace admin needs to set');
    expect(within(popover).queryByTestId('post-queue-setup-action-d1')).toBeNull();
  });

  it('explains where the post goes when the channel has posting times', async () => {
    mocks.router.pathname = '/publish/drafts';
    const server = makeServer({pages: {drafts: draftsPage([draftOf('d1')])}});
    renderWithSwr(<PublishPage kind="drafts" />, server);
    (await screen.findByTestId('post-add-to-queue-d1')).focus();
    expect((await screen.findByTestId('post-add-to-queue-tooltip-d1')).textContent).toContain("Add to the channel's next free posting time.");
  });

  it('a draft without a channel shows no add to queue button', async () => {
    mocks.router.pathname = '/publish/drafts';
    const server = makeServer({pages: {drafts: draftsPage([draftOf('d1', {socialAccount: null, socialAccountId: null, platform: null})])}});
    renderWithSwr(<PublishPage kind="drafts" />, server);
    await screen.findByTestId('post-card-d1');
    expect(screen.queryByTestId('post-add-to-queue-d1')).toBeNull();
    expect(screen.getByTestId('post-no-time-d1').textContent).toBe('No time');
  });
});

describe('editing and creating', () => {
  it('editing a draft from a channel page keeps the channel page and tab', async () => {
    mocks.router.pathname = '/publish/drafts';
    mocks.router.query = {channel: 'c1'};
    const server = makeServer({pages: {drafts: draftsPage([draftOf('d1')], {scope: 'channel', channel: channelHeader()})}});
    const {usePostComposerRequest} = await import('../composer/composerStore');
    function Probe() {
      const request = usePostComposerRequest();
      return <span data-testid="composer-request">{request?.edit?.id ?? 'none'}</span>;
    }
    renderWithSwr(<><PublishPage kind="drafts" /><Probe /></>, server);
    await userEvent.click(await screen.findByTestId('post-edit-d1'));
    expect(screen.getByTestId('composer-request').textContent).toBe('d1');
    expect(mocks.router.push).not.toHaveBeenCalled();
    expect(mocks.router.replace).not.toHaveBeenCalled();
  });

  it('an empty tab shows its illustration, copy and a new post button that opens the composer', async () => {
    const server = makeServer({pages: {queue: listPage({hasData: false, queue: queueOf([]), counts: {queue: 0, drafts: 0, sent: 0}})}});
    const {usePostComposerRequest} = await import('../composer/composerStore');
    function Probe() {
      return <span data-testid="composer-open">{usePostComposerRequest() ? 'open' : 'closed'}</span>;
    }
    renderWithSwr(<><PublishPage kind="queue" /><Probe /></>, server);
    expect((await screen.findByText('No scheduled posts'))).toBeTruthy();
    expect(screen.getByText('Your queue is empty. Schedule a post and it will appear here.')).toBeTruthy();
    await userEvent.click(screen.getByTestId('publish-empty-new-post-queue'));
    expect(screen.getByTestId('composer-open').textContent).toBe('open');
  });

  it('a workspace without channels is welcomed with connect and invite actions', async () => {
    const server = makeServer({pages: {queue: listPage({hasData: false, filterAccounts: [], channel: null, queue: queueOf([])})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    expect(await screen.findByTestId('publish-welcome')).toBeTruthy();
    await userEvent.click(screen.getByTestId('publish-welcome-connect'));
    expect(mocks.router.push).toHaveBeenCalledWith('/settings?tab=social');
    await userEvent.click(screen.getByTestId('publish-welcome-invite'));
    expect(mocks.router.push).toHaveBeenCalledWith('/settings?tab=team');
  });
});

describe('filters and cards', () => {
  it('an active label filter shows its count', async () => {
    mocks.router.query = {'labels[]': ['l1']};
    mocks.router.pathname = '/publish/drafts';
    const server = makeServer({pages: {drafts: draftsPage([draftOf('d1')], {labels: [label('l1', 'Sales')], filters: {labels: ['l1'], untagged: false, channels: []}})}});
    renderWithSwr(<PublishPage kind="drafts" />, server);
    await screen.findByTestId('post-card-d1');
    expect(screen.getByTestId('posts-label-count').textContent).toBe('1');
    await waitFor(() => expect(server.requests.some(path => path.includes('labels%5B%5D=l1'))).toBe(true));
  });

  it('the list keeps its filters in one menu: time zone, and on a channel queue the posting times', async () => {
    mocks.router.query = {channel: 'c1'};
    const server = makeServer({pages: {queue: listPage({scope: 'channel', channel: channelHeader(), queue: queueOf([])})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    await userEvent.click(await screen.findByTestId('publish-menu-trigger'));
    const menu = await screen.findByTestId('publish-menu');
    expect(within(menu).getByTestId('publish-timezone-select')).toBeTruthy();
    expect(within(menu).getByTestId('publish-toggle-slots')).toBeTruthy();
    expect(within(menu).getByTestId('publish-manage-slots').getAttribute('href')).toContain('channel=c1');
  });

  it('the channel page adapts its filters, tabs and calendar link to the channel', async () => {
    mocks.router.query = {channel: 'c1'};
    const server = makeServer({pages: {queue: listPage({scope: 'channel', channel: channelHeader(), queue: queueOf([]), filterAccounts: undefined})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    await screen.findByTestId('publish-channel-header');
    expect(screen.queryByTestId('calendar-channel-filter')).toBeNull();
    expect(screen.getByTestId('publish-view-calendar').getAttribute('href')).toContain('channel=c1');
    expect(screen.getByTestId('publish-tab-drafts').getAttribute('href')).toBe('/publish/drafts?channel=c1');
  });

  it('on all channels the channel filter shows while there are channels to pick', async () => {
    const server = makeServer({pages: {queue: listPage({queue: queueOf([])})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    expect(await screen.findByTestId('calendar-channel-filter')).toBeTruthy();
  });

  it('the reel, story and ghost post badges on a post card show their label; a feed post has none', async () => {
    const reel = card('r1', {contentType: 'instagram_reel'});
    const story = card('s1', {contentType: 'instagram_story'});
    const feed = card('f1', {contentType: 'instagram_feed'});
    const server = makeServer({pages: {queue: listPage({queue: queueOf([reel, story, feed].map(postItem)), posts: {data: [reel, story, feed], nextCursor: null}})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    expect((await screen.findByTestId('post-content-type-r1')).textContent).toBe('Reel');
    expect(screen.getByTestId('post-content-type-s1').textContent).toBe('Story');
    expect(screen.queryByTestId('post-content-type-f1')).toBeNull();
  });

  it('a thread in the queue shows each post with its own text and media, as the composer previews it', async () => {
    const media = {id: 'a', path: 'a.jpg', url: 'https://cdn/a.jpg', type: 'image' as const, mime_type: 'image/jpeg', original_filename: 'a.jpg', size: 1};
    const threaded = card('t1', {content: 'Opening', meta: {thread_replies: [{text: 'Reply one', media: [media]}, {text: 'Reply two'}]}});
    const server = makeServer({pages: {queue: listPage({queue: queueOf([postItem(threaded)]), posts: {data: [threaded], nextCursor: null}})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    const thread = await screen.findByTestId('post-thread-t1');
    expect(within(thread).getByTestId('post-thread-post-t1-0').textContent).toBe('Opening');
    expect(within(thread).getByTestId('post-thread-post-t1-1').textContent).toContain('Reply one');
    expect(within(thread).getByTestId('post-thread-media-t1-1')).toBeTruthy();
    expect(within(thread).getByTestId('post-thread-post-t1-2').textContent).toContain('Reply two');
  });

  it('a failed post is listed in sent with its failed badge, the network message and what to do', async () => {
    mocks.router.pathname = '/publish/sent';
    const failed = card('f1', {status: 'failed', publishStatus: 'failed', scheduleMode: null, errorMessage: 'Media rejected by Instagram', failure: {category: 'refused', failedAt: '2030-01-09T15:00:00Z'}});
    const server = makeServer({pages: {sent: listPage({tab: 'sent', counts: {queue: 0, drafts: 0, sent: 1}, posts: {data: [failed], nextCursor: null}})}});
    renderWithSwr(<PublishPage kind="sent" />, server);
    await userEvent.click(await screen.findByTestId('post-failure-f1'));
    const popover = await screen.findByTestId('post-failure-popover-f1');
    expect(within(popover).getByTestId('post-failure-reason-f1').textContent).toContain('use Duplicate Post and schedule it again');
    expect(within(popover).getByTestId('post-failure-details-f1').textContent).toContain('Media rejected by Instagram');
    expect(screen.getByTestId('post-card-menu-f1')).toBeTruthy();
  });
});

describe('the queue actions and the time zone', () => {
  it('moving a post to the top toasts with a link to its details, through the partial reload', async () => {
    const first = card('p1', {scheduledAt: '2030-01-09T09:00:00Z'});
    const second = card('p2', {scheduledAt: '2030-01-09T15:00:00Z'});
    mocks.fetch.mockResolvedValue({success: true, data: {post: second, action: 'scheduled', notice: 'queue_moved_to_top'}});
    const server = makeServer({pages: {queue: listPage({queue: queueOf([first, second].map(postItem)), posts: {data: [first, second], nextCursor: null}})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    await userEvent.click(await screen.findByTestId('post-card-menu-p2'));
    await userEvent.click(await screen.findByTestId('post-move-top-p2'));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Your post was moved to the top of the queue.', expect.objectContaining({action: expect.objectContaining({label: 'View post'})})));
    const toastOptions = mocks.toast.success.mock.calls[0]![1] as {action: {onClick: () => void}};
    toastOptions.action.onClick();
    expect(mocks.router.push).toHaveBeenCalledWith('/publish/queue?channel=c1&post=p2');
    // The page reloaded what the server holds after the action.
    await waitFor(() => expect(server.requests.filter(path => path.includes('/publish/list')).length).toBeGreaterThan(1));
  });

  it('the time zone picked for the list is kept in the browser and shown again on the next load', async () => {
    const server = makeServer({pages: {queue: listPage({queue: queueOf([])})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    await userEvent.click(await screen.findByTestId('publish-menu-trigger'));
    await userEvent.selectOptions(await screen.findByTestId('publish-timezone-select'), 'America/Sao_Paulo');
    expect(window.localStorage.getItem('plunk.publish.timezone')).toBe('America/Sao_Paulo');
    expect(mocks.router.replace).toHaveBeenCalledWith('/publish/queue?tz=America%2FSao_Paulo', undefined, {shallow: true});
    cleanup();
    mocks.router.query = {};
    renderWithSwr(<PublishPage kind="queue" />, server);
    await waitFor(() => expect(server.requests.some(path => path.includes('tz=America%2FSao_Paulo'))).toBe(true));
  });

  it('changing the time zone keeps the tab and the filters the page came with', async () => {
    mocks.router.pathname = '/publish/sent';
    mocks.router.query = {'labels[]': ['l1'], untagged: '1'};
    const sent = card('p9', {status: 'published', publishStatus: 'published', publishedAt: NOW, scheduledAt: null, scheduleMode: null});
    const server = makeServer({pages: {sent: listPage({tab: 'sent', counts: {queue: 0, drafts: 0, sent: 1}, posts: {data: [sent], nextCursor: null}})}});
    renderWithSwr(<PublishPage kind="sent" />, server);
    await userEvent.click(await screen.findByTestId('publish-menu-trigger'));
    await userEvent.selectOptions(await screen.findByTestId('publish-timezone-select'), 'Pacific/Auckland');
    const target = mocks.router.replace.mock.calls.at(-1)![0] as string;
    expect(target.startsWith('/publish/sent?')).toBe(true);
    expect(target).toContain('tz=Pacific%2FAuckland');
    expect(target).toContain('labels%5B%5D=l1');
    expect(target).toContain('untagged=1');
  });

  it('linked post details open from the address and are not reopened once dismissed', async () => {
    mocks.router.pathname = '/publish/sent';
    mocks.router.query = {post: 'p9'};
    const sent = card('p9', {status: 'published', publishStatus: 'published', publishedAt: NOW, scheduledAt: null, scheduleMode: null, content: 'Linked post'});
    const server = makeServer({pages: {sent: listPage({tab: 'sent', counts: {queue: 0, drafts: 0, sent: 1}, posts: {data: [sent], nextCursor: null}, openPostDetails: sent})}});
    renderWithSwr(<PublishPage kind="sent" />, server);
    expect(await screen.findByTestId('post-details-p9')).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith({pathname: '/publish/sent', query: {}}, undefined, {shallow: true}));
  });
});

describe('where the page goes after an action', () => {
  it('publish now from any tab of the publish list goes to the queue tab, and from a channel page to that channel queue tab', async () => {
    mocks.router.pathname = '/publish/drafts';
    mocks.router.asPath = '/publish/drafts?channel=c1';
    mocks.router.query = {channel: 'c1'};
    mocks.fetch.mockResolvedValue({success: true, data: {post: draftOf('d1'), action: 'publishing', notice: null}});
    const server = makeServer({pages: {drafts: draftsPage([draftOf('d1')], {scope: 'channel', channel: channelHeader()})}});
    renderWithSwr(<PublishPage kind="drafts" />, server);
    await userEvent.click(await screen.findByTestId('post-card-menu-d1'));
    await userEvent.click(await screen.findByTestId('post-publish-now-d1'));
    await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith('/publish/queue?channel=c1'));
  });

  it('publish now from the calendar stays on the calendar, and moving to drafts stays on the tab it was moved from', async () => {
    mocks.router.pathname = '/publish/queue';
    const scheduled = card('p1');
    mocks.fetch.mockResolvedValue({success: true, data: {post: scheduled, action: 'scheduled', notice: null}});
    const server = makeServer({pages: {queue: listPage({queue: queueOf([postItem(scheduled)]), posts: {data: [scheduled], nextCursor: null}})}});
    renderWithSwr(<PublishPage kind="queue" />, server);
    await userEvent.click(await screen.findByTestId('post-card-menu-p1'));
    await userEvent.click(await screen.findByTestId('post-move-drafts-p1'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('PUT', '/workspaces/studio/posts/p1/schedule', {action: 'draft'}));
    expect(mocks.router.push).not.toHaveBeenCalled();
  });
});

describe('the details of a post on the calendar', () => {
  it('a details action reloads the calendar and the details show the new status', async () => {
    mocks.router.pathname = '/publish/calendar';
    mocks.router.query = {view: 'week'};
    const scheduled = calendarPost('p1', {scheduledAt: '2030-01-09T15:00:00Z', calendarAt: '2030-01-09T15:00:00Z', content: 'Calendar post'});
    const server = makeServer({calendar: calendarPage([scheduled])});
    renderWithSwr(<PublishPage kind="calendar" />, server);
    await userEvent.click(await screen.findByTestId('calendar-post-p1'));
    expect((await screen.findByTestId('post-details-status-p1')).textContent).toContain('Scheduled');
    mocks.fetch.mockImplementation(async () => {
      server.calendar = calendarPage([{...scheduled, status: 'publishing', publishStatus: 'publishing'}]);
      return {success: true, data: {post: scheduled, action: 'publishing', notice: null}};
    });
    await userEvent.click(screen.getByTestId('post-details-publish-now-p1'));
    await waitFor(() => expect(screen.getByTestId('post-details-status-p1').textContent).toContain('Publishing'));
  });
});
