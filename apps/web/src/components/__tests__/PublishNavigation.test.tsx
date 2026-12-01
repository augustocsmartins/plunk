import {cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import CreateIdeasPage from '../../pages/create/ideas';
import CreateTemplatesPage from '../../pages/create/templates';
import PublishIndexPage from '../../pages/publish';
import {PublishPage} from '../publish/PublishPage';
import {DashboardLayout} from '../DashboardLayout';
import {installDomShims} from '../publish/__tests__/libraryFixtures';
import {openingCalendarView, publishHref, PUBLISH_VIEW_KEY, readPublishView, writePublishView} from '../../lib/publishView';
import {publishSearch, readPublishQuery} from '../../lib/publishFilters';

const mocks = vi.hoisted(() => ({
  router: {isReady: true, query: {} as Record<string, string | string[]>, pathname: '/publish/queue', asPath: '/publish/queue', push: vi.fn(), replace: vi.fn()},
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
  config: {features: {socialChannels: {enabled: true}, sponsor: {enabled: false}}} as {features: {socialChannels?: {enabled: boolean}; sponsor: {enabled: boolean}}},
}));

vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('next-seo', () => ({NextSeo: () => null}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../lib/hooks/useConfig', () => ({useConfig: () => ({data: mocks.config})}));
vi.mock('../../lib/hooks/useUser', () => ({useUser: () => ({data: {id: 'u1', email: 'ana@example.com'}})}));
vi.mock('../../lib/hooks/useLogout', () => ({useLogout: () => vi.fn()}));
vi.mock('../onboarding/OnboardingBanner', () => ({OnboardingBanner: () => null}));
vi.mock('../../lib/contexts/ActiveWorkspaceProvider', () => ({
  useActiveWorkspace: () => ({activeWorkspace: {id: 'studio', name: 'Studio'}, availableWorkspaces: [{id: 'studio', name: 'Studio'}], setActiveWorkspace: vi.fn()}),
}));

const wrapper = ({children}: {children: React.ReactNode}) => (
  <SWRConfig value={{provider: () => new Map(), fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false, dedupingInterval: 0}}>{children}</SWRConfig>
);

const pageData = {
  scope: 'all', tab: 'queue', labels: [{id: 'l1', name: 'Campaign', color: '#16a34a'}], filters: {labels: [], untagged: false, channels: []},
  counts: {queue: 3, drafts: 2, sent: 1}, posts: {data: [], nextCursor: null}, queue: {days: [], pending: [], publishing: [], queueDays: 7, maxQueueDays: 30},
};

/** What `GET publish/calendar` answers (a month with one day holding two posts is enough for the grid). */
const calendarData = {
  ...pageData, view: 'week', currentDay: '2026-12-01', currentWeekStart: '2026-11-30', currentMonth: '2026-12-01', displayTimezone: 'UTC', weekStartsOn: 'monday',
  posts: {}, filterAccounts: [], filters: {labels: [], untagged: false, channels: [], status: 'all', type: 'all'},
};

/** The first request for a Publish page (the page also asks for the workspaces and channels). */
const requested = (part: string): string => (mocks.fetch.mock.calls.map(call => call[1]).find(path => path.includes(part)) as string | undefined) ?? '';

beforeEach(() => {
  installDomShims();
  window.localStorage.clear();
  mocks.router.query = {};
  mocks.router.pathname = '/publish/queue';
  mocks.router.replace.mockReset();
  mocks.config = {features: {socialChannels: {enabled: true}, sponsor: {enabled: false}}};
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (_method: string, path: string) => ({success: true, data: path.includes('/publish/calendar') ? calendarData : pageData}));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Publish view memory', () => {
  it('opens the list until another view is used, and ignores a stored value that is not a view', () => {
    expect(readPublishView()).toBe('list');
    writePublishView('board');
    expect(readPublishView()).toBe('board');
    window.localStorage.setItem(PUBLISH_VIEW_KEY, 'grid');
    expect(readPublishView()).toBe('list');
  });

  it('builds the address of each view, with the calendar in days on a phone and the channel when there is one', () => {
    expect(publishHref('list')).toBe('/publish/queue');
    expect(publishHref('board')).toBe('/publish/board');
    expect(publishHref('calendar')).toBe('/publish/calendar?view=week');
    expect(publishHref('calendar', {phone: true})).toBe('/publish/calendar?view=days');
    expect(openingCalendarView(true)).toBe('days');
    expect(publishHref('list', {channelId: 'c 1'})).toBe('/publish/queue?channel=c%201');
    expect(publishHref('calendar', {channelId: 'c1'})).toBe('/publish/calendar?view=week&channel=c1');
  });

  it('reads the filters under both spellings of a list and writes the one the API reads', () => {
    expect(readPublishQuery({'labels[]': ['a', 'b'], untagged: '1', channel: 'c1'})).toEqual({labels: ['a', 'b'], untagged: true, channel: 'c1'});
    expect(readPublishQuery({labels: 'a'})).toEqual({labels: ['a'], untagged: false, channel: null});
    expect(decodeURIComponent(publishSearch({labels: ['a', 'b'], untagged: true, channel: 'c1'}, {tab: 'drafts'}, {withChannel: true}))).toBe('labels[]=a&labels[]=b&untagged=1&channel=c1&tab=drafts');
  });
});

describe('sidebar', () => {
  it('shows Create and Publish, and Publish opens the view used last', async () => {
    const {unmount} = render(<DashboardLayout><p>page</p></DashboardLayout>, {wrapper});
    await waitFor(() => expect(screen.getAllByTestId('nav-/publish').length).toBeGreaterThan(0));
    expect(screen.getAllByTestId('nav-/create')[0]!.getAttribute('href')).toBe('/create/ideas');
    expect(screen.getAllByTestId('nav-/publish')[0]!.getAttribute('href')).toBe('/publish/queue');
    unmount();
    writePublishView('calendar');
    render(<DashboardLayout><p>page</p></DashboardLayout>, {wrapper});
    await waitFor(() => expect(screen.getAllByTestId('nav-/publish')[0]!.getAttribute('href')).toBe('/publish/calendar?view=week'));
    expect(screen.getAllByTestId('sidebar-new-post')[0]!.getAttribute('href')).toBe('/publish/calendar?view=week&compose=1');
  });

  it('marks Publish active on every Publish route and Create on every Create route', () => {
    mocks.router.pathname = '/publish/board';
    const {unmount} = render(<DashboardLayout><p>page</p></DashboardLayout>, {wrapper});
    expect(screen.getAllByTestId('nav-/publish')[0]!.className).toContain('bg-neutral-100');
    expect(screen.getAllByTestId('nav-/create')[0]!.className).not.toContain('bg-neutral-100');
    unmount();
    mocks.router.pathname = '/create/templates';
    render(<DashboardLayout><p>page</p></DashboardLayout>, {wrapper});
    expect(screen.getAllByTestId('nav-/create')[0]!.className).toContain('bg-neutral-100');
  });

  it('keeps Create, Publish and the New post shortcut when social channels are off; only the Inbox needs Instagram', () => {
    mocks.config = {features: {socialChannels: {enabled: false}, sponsor: {enabled: false}}};
    render(<DashboardLayout><p>page</p></DashboardLayout>, {wrapper});
    expect(screen.getAllByTestId('nav-/publish').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('nav-/create').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('sidebar-new-post').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('nav-/inbox')).toBeNull();
  });
});

describe('Publish pages', () => {
  it('/publish goes to the remembered view and keeps the channel and filters', async () => {
    writePublishView('board');
    mocks.router.pathname = '/publish';
    mocks.router.query = {channel: 'c1', 'labels[]': 'l1', compose: '1'};
    render(<PublishIndexPage />, {wrapper});
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/publish/board?channel=c1&labels%5B%5D=l1&compose=1'));
  });

  it('loads the list of the workspace with the filters of the address and shows the tab counts', async () => {
    mocks.router.query = {'labels[]': 'l1', untagged: '1'};
    render(<PublishPage kind="drafts" />, {wrapper});
    await screen.findByTestId('publish-tab-queue');
    expect(screen.getByTestId('publish-tab-queue').textContent).toBe('Queue3');
    expect(screen.getByTestId('publish-tab-count-drafts').textContent).toBe('2');
    expect(screen.getByTestId('publish-tab-drafts').getAttribute('aria-selected')).toBe('true');
    const path = decodeURIComponent(requested('/publish/list'));
    expect(path).toContain('/workspaces/studio/publish/list?labels[]=l1&untagged=1&tab=drafts');
    expect(decodeURIComponent(screen.getByTestId('publish-tab-sent').getAttribute('href')!)).toBe('/publish/sent?labels[]=l1&untagged=1');
  });

  it('a channel page reads that channel and the calendar and board read their own data', async () => {
    mocks.router.query = {channel: 'c1'};
    const {unmount} = render(<PublishPage kind="queue" />, {wrapper});
    await screen.findByTestId('publish-tab-queue');
    expect(requested('/publish/list')).toContain('/workspaces/studio/social-channels/c1/publish/list?');
    unmount();
    mocks.fetch.mockClear();
    mocks.router.query = {view: 'month'};
    mocks.fetch.mockResolvedValue({success: true, data: {...calendarData, view: 'month'}});
    const calendar = render(<PublishPage kind="calendar" />, {wrapper});
    // The calendar is the real one (D7): the month grid of the data the page asked for.
    expect(await screen.findByTestId('calendar-month-grid')).toBeTruthy();
    expect(requested('/publish/calendar')).toContain('/workspaces/studio/publish/calendar?view=month');
    expect(screen.getAllByTestId(/^calendar-day-/).length).toBeGreaterThanOrEqual(28);
    calendar.unmount();
    mocks.fetch.mockClear();
    mocks.fetch.mockResolvedValue({success: true, data: {...pageData, group: 'status', groups: ['status', 'tag', 'channel'], hasChannels: true, displayTimezone: 'UTC', boardColumns: [{key: 'draft', type: 'status'}], columns: {draft: {total: 4, posts: {data: [], nextCursor: null}}}}});
    render(<PublishPage kind="board" />, {wrapper});
    // The board is the real one (D8): its column with the count the API sent.
    expect((await screen.findByTestId('board-column-count-draft')).textContent).toBe('4');
    expect(requested('/publish/board')).toContain('/workspaces/studio/publish/board?');
  });

  it('opening a view remembers it, and the label filter and New post write to the address', async () => {
    const user = userEvent.setup();
    mocks.router.pathname = '/publish/calendar';
    render(<PublishPage kind="calendar" />, {wrapper});
    await screen.findByTestId('publish-view-calendar');
    // Landing on a view does not remember it: only picking it in the view switch does (TryPost `rememberPublishView`).
    expect(readPublishView()).toBe('list');
    expect(screen.getByTestId('publish-view-calendar').getAttribute('aria-current')).toBe('page');
    await user.click(screen.getByTestId('publish-view-calendar'));
    expect(readPublishView()).toBe('calendar');
    expect(screen.getByTestId('publish-view-board').getAttribute('href')).toBe('/publish/board');
    await user.click(screen.getByTestId('posts-label-filter'));
    await user.click(await screen.findByTestId('posts-label-checkbox-l1'));
    expect(decodeURIComponent(mocks.router.replace.mock.calls.at(-1)![0])).toBe('/publish/calendar?labels[]=l1&view=week');
    // The calendar has its own New Post in its toolbar; the other views keep the one of the page header.
    expect(screen.queryByTestId('publish-new-post')).toBeNull();
    expect(await screen.findByTestId('calendar-new-post')).toBeTruthy();
    cleanup();
    mocks.router.pathname = '/publish/queue';
    render(<PublishPage kind="queue" />, {wrapper});
    await user.click(await screen.findByTestId('publish-new-post'));
    // New post opens the composer over the page, with the channel the page is on; the address does not change.
    expect(mocks.router.replace).not.toHaveBeenLastCalledWith({pathname: '/publish/queue', query: {compose: '1'}}, undefined, {shallow: true});
  });

  it('says so when the posts cannot be loaded', async () => {
    mocks.fetch.mockRejectedValue(new Error('boom'));
    render(<PublishPage kind="queue" />, {wrapper});
    expect(await screen.findByText('Could not load your posts. Try again.')).toBeTruthy();
  });

  it('the Create pages show the Ideas and Templates tabs', () => {
    const {unmount} = render(<CreateIdeasPage />, {wrapper});
    expect(screen.getByTestId('create-tab-ideas').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('create-tab-templates').getAttribute('href')).toBe('/create/templates');
    unmount();
    render(<CreateTemplatesPage />, {wrapper});
    expect(screen.getByTestId('create-tab-templates').getAttribute('aria-selected')).toBe('true');
    expect(within(screen.getByTestId('create-templates')).getByText('Your templates will appear here.')).toBeTruthy();
  });
});
