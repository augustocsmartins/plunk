import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import ptBR from '../../../../lib/i18n/locales/pt-BR.json';
import DmLogs from '../../../../pages/workflows/dm-logs';
import Report from '../../../../pages/reports/[slug]';
import {InstagramWorkflowStats} from '../InstagramWorkflowStats';

const mocks = vi.hoisted(() => ({fetch: vi.fn(), query: {} as Record<string, string>, seo: vi.fn()}));
vi.mock('../../../DashboardLayout', () => ({DashboardLayout: ({children}: {children: ReactNode}) => children}));
vi.mock('next-seo', () => ({NextSeo: (props: object) => (mocks.seo(props), null)}));
vi.mock('next/router', () => ({useRouter: () => ({isReady: true, query: mocks.query})}));
vi.mock('../../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: 'studio'}})}));
vi.mock('../../../../lib/hooks/useSocialChannels', () => ({
  useSocialChannels: () => ({channels: [{id: 'a1', platform: 'INSTAGRAM', username: 'acme'}, {id: 'a2', platform: 'INSTAGRAM', username: 'beta'}]}),
}));

const daily = Array.from({length: 7}, (_, i) => ({date: `2026-12-${String(9 + i).padStart(2, '0')}`, sent: i, clicks: i > 3 ? 1 : 0}));
const metrics = {sent: 20, skipped: 2, failed: 1, clicks: 12, ctr: 60, latestSentAt: '2026-12-15T12:00:00.000Z'};
const share = {reportShareSlug: null as string | null, reportShareEnabled: true, reportUrl: null as string | null};
const row = (id: string, status = 'SENT') => ({id, commenterId: `ig-${id}-123456`, commenterName: `user${id}`, commentText: `comment ${id}`, matchedKeyword: null, status, errorMessage: null, createdAt: '2026-12-15T12:00:00.000Z', workflow: {id: 'w', name: 'Drop'}, socialAccount: {id: 'a1', username: 'acme'}});

const provider = () => new Map();
const withSwr = (ui: ReactNode) => <SWRConfig value={{provider, fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false}}>{ui}</SWRConfig>;

beforeEach(() => {
  mocks.fetch.mockReset();
  mocks.seo.mockReset();
  mocks.query = {};
});
afterEach(cleanup);

describe('InstagramWorkflowStats', () => {
  const stats = () => ({data: {timeZone: 'UTC', metrics, topKeywords: [{keyword: 'LINK', count: 14}], clicksByLink: {}, daily, share: {...share}}});

  it('shows the numbers, the keywords and the seven days', async () => {
    mocks.fetch.mockResolvedValue(stats());
    render(withSwr(<InstagramWorkflowStats workspaceId="studio" workflowId="w1" />));
    expect(await screen.findByText('DMs sent')).toBeTruthy();
    expect(screen.getByText('20')).toBeTruthy();
    expect(screen.getByText('60%')).toBeTruthy();
    expect(screen.getByText('LINK')).toBeTruthy();
    expect(screen.getByRole('img', {name: 'Last 7 Days'})).toBeTruthy();
    expect(mocks.fetch.mock.calls[0]![1]).toMatch(/^\/workspaces\/studio\/instagram\/workflows\/w1\/stats(\?tz=.+)?$/);
  });

  it('turns the public report on and offers the link', async () => {
    mocks.fetch.mockImplementation(async (method: string) =>
      method === 'PUT' ? {data: {reportShareSlug: 'abc123abc123', reportShareEnabled: true, reportUrl: 'https://app.example.com/reports/abc123abc123'}} : stats(),
    );
    const user = userEvent.setup();
    render(withSwr(<InstagramWorkflowStats workspaceId="studio" workflowId="w1" />));
    await user.click(await screen.findByRole('switch', {name: 'Share report'}));
    expect(await screen.findByText('https://app.example.com/reports/abc123abc123')).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledWith('PUT', '/workspaces/studio/instagram/workflows/w1/report-share', {enabled: true});
  });
});

describe('DM logs page', () => {
  it('lists 20 per page, filters by status and loads older rows by cursor', async () => {
    mocks.fetch.mockImplementation(async (_m: string, path: string) => {
      const query = new URL(path, 'http://x').searchParams;
      if (query.get('cursor')) return {data: {logs: [row('3')], nextCursor: null}};
      if (query.get('status') === 'FAILED') return {data: {logs: [row('9', 'FAILED')], nextCursor: null}};
      return {data: {logs: [row('1'), row('2')], nextCursor: 'next'}};
    });
    const user = userEvent.setup();
    render(<DmLogs />);
    expect(await screen.findByText('@user1')).toBeTruthy();
    expect(mocks.fetch.mock.calls[0]![1]).toContain('limit=20');
    await user.click(screen.getByRole('button', {name: 'Show older'}));
    expect(await screen.findByText('@user3')).toBeTruthy();
    expect(screen.getByText('@user1')).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Show older'})).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Failed'}));
    await waitFor(() => expect(screen.queryByText('@user1')).toBeNull());
    expect(await screen.findByText('@user9')).toBeTruthy();
    expect(screen.queryByText(/of \d+/)).toBeNull();
  });

  it('shows the empty state and filters by account', async () => {
    mocks.fetch.mockResolvedValue({data: {logs: [], nextCursor: null}});
    const user = userEvent.setup();
    render(<DmLogs />);
    expect(await screen.findByText('No logs found')).toBeTruthy();
    await user.selectOptions(screen.getByRole('combobox', {name: 'Account'}), 'a2');
    await waitFor(() => expect(mocks.fetch.mock.calls.at(-1)![1]).toContain('socialAccountId=a2'));
  });
});

describe('public report page', () => {
  const report = {
    shareSlug: 's', reportUrl: 'u', generatedAt: '2026-12-15T12:00:00.000Z', branded: false,
    workspace: {name: 'Acme Studio'},
    campaign: {name: 'Product Link Drop', goal: 'Product link request', keywords: ['LINK'], commentScope: 'POST', isActive: true, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', instagramUsername: 'acme'},
    metrics, topKeywords: [{keyword: 'LINK', count: 14}], daily, trackedLinks: [{destinationHost: 'example.com', clicks: 12}],
  };

  it('renders the report without login, marked noindex and without any log text', async () => {
    mocks.query = {slug: 'abc123abc123'};
    mocks.fetch.mockResolvedValue({data: report});
    render(withSwr(<Report />));
    expect(await screen.findByRole('heading', {name: 'Product Link Drop'})).toBeTruthy();
    expect(screen.getByText('Acme Studio')).toBeTruthy();
    expect(screen.getByText('example.com')).toBeTruthy();
    expect(screen.getByText('Active campaign')).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledWith('GET', '/public/reports/abc123abc123');
    expect(mocks.seo.mock.calls.some(([props]) => props.noindex === true && props.nofollow === true)).toBe(true);
    expect(screen.queryByText(/Powered by/)).toBeNull();
  });

  it('says the report was not found', async () => {
    mocks.query = {slug: 'gone'};
    mocks.fetch.mockRejectedValue(new Error('Not found'));
    render(withSwr(<Report />));
    expect(await screen.findByText('Report Not Found')).toBeTruthy();
  });
});

describe('Portuguese texts', () => {
  it.each(['DM logs', 'Show older', 'Share report', 'Client report', 'DMs sent', 'Top Keywords', 'Report Not Found', 'Last 7 Days', 'Skipped'])('translates "%s"', key => {
    expect((ptBR as Record<string, string>)[key]).toBeTruthy();
  });
});
