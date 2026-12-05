/** The "Social networks" tab of Analytics, the channel insights, the post metrics band and the export download (TryPost `WorkspaceInsightsTest`, `ChannelInsightsTest`, `ChannelMetricsCardTest`, `InsightsChannelFilterTest`). */
import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import ptBR from '../../../../lib/i18n/locales/pt-BR.json';
import {bandMetrics, formatBandValue, PostMetricsBand} from '../../../publish/board/PostMetricsBand';
import {formatChange, formatMetric, metricLabel} from '../insightsFormat';
import {downloadInsightsExport, SocialInsightsTab} from '../SocialInsightsTab';

const mocks = vi.hoisted(() => ({fetch: vi.fn(), initial: {} as Record<string, unknown>, role: 'OWNER'}));
vi.mock('nuqs', async () => {
  const React = await import('react');
  const parser = (): Record<string, unknown> => {
    const p: Record<string, unknown> = {};
    p.withDefault = (value: unknown) => ({...p, default: value});
    return p;
  };
  return {
    parseAsString: parser(),
    parseAsBoolean: parser(),
    parseAsStringLiteral: () => parser(),
    parseAsArrayOf: () => parser(),
    useQueryStates: (shape: Record<string, {default?: unknown}>) => {
      const [state, set] = React.useState<Record<string, unknown>>(() => ({...Object.fromEntries(Object.entries(shape).map(([key, p]) => [key, p.default ?? null])), ...mocks.initial}));
      return [state, (patch: Record<string, unknown>) => set(current => ({...current, ...patch}))];
    },
  };
});
vi.mock('../../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../../lib/constants', () => ({API_URI: 'https://api.example.com'}));
vi.mock('../../../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: 'studio'}})}));
vi.mock('../../../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {ai: {enabled: false}}}})}));
vi.mock('../../../../lib/hooks/useUser', () => ({useUser: () => ({data: {id: 'u1'}})}));
vi.mock('next/link', () => ({default: ({children, href}: {children: ReactNode; href: string}) => <a href={href}>{children}</a>}));
vi.mock('recharts', async () => {
  const Passthrough = ({children}: {children?: ReactNode}) => <div>{children}</div>;
  return {Bar: Passthrough, BarChart: Passthrough, CartesianGrid: Passthrough, Line: Passthrough, LineChart: Passthrough, XAxis: Passthrough, YAxis: Passthrough, ResponsiveContainer: Passthrough, Tooltip: Passthrough, Legend: Passthrough};
});

const figure = (current: number | null, previous: number | null, change: number | null) => ({current, previous, change});
const metrics = Object.fromEntries(
  ['posts', 'reactions', 'comments', 'engagement_rate', 'reposts', 'impressions', 'clicks', 'views', 'shares', 'saves', 'follows_gained', 'reach', 'watch_time_minutes', 'average_watch_time_seconds'].map(key => [key, figure(null, null, null)]),
) as Record<string, ReturnType<typeof figure>>;
const post = (id: string, over: object = {}) => ({id, postId: null, accountKey: 'k1', platform: 'instagram', name: 'Acme', username: 'acme', avatarUrl: null, origin: 'external', contentType: 'reel', availability: 'available', publishedAt: '2026-12-01T10:00:00.000Z', permalink: `https://ig/${id}`, excerpt: `post ${id}`, thumbnailUrl: null, reactions: 12, comments: 3, views: 500, impressions: null, reach: 400, shares: 1, saves: 2, engagementRate: 4.5, collectedAt: null, ...over});
const channels = [
  {id: 'c1', key: 'k1', platform: 'instagram', name: 'Acme', username: 'acme', avatarUrl: null, status: 'CONNECTED', supported: true},
  {id: 'c2', key: 'k2', platform: 'threads', name: 'Acme Threads', username: 'acme', avatarUrl: null, status: 'CONNECTED', supported: true},
];
const report = (over: object = {}) => ({
  range: {preset: '30d', start: '2026-11-03', end: '2026-12-02', previousStart: '2026-10-04', previousEnd: '2026-11-02', timeZone: 'UTC'},
  summary: [
    {key: 'posts', figure: figure(12, 10, 20)},
    {key: 'followers', figure: figure(1500, 1400, 100)},
    {key: 'reactions', figure: figure(340, 400, -15)},
    {key: 'comments', figure: figure(null, null, null)},
    {key: 'engagement_rate', figure: figure(4.5, 4, 12.5)},
  ],
  followers: {currentTotal: 1500, previousTotal: 1400, currentNet: 100, previousNet: 50, accounts: [{key: 'k1', platform: 'instagram', name: 'Acme', username: 'acme', avatarUrl: null, followers: 1500, growth: 100, net: 100}], growthRate: []},
  posts: {resolution: 'daily', total: 2, accounts: [{key: 'k1', platform: 'instagram', name: 'Acme', username: 'acme', avatarUrl: null, count: 2}], buckets: [{start: '2026-12-01', end: '2026-12-01', total: 2, accounts: {k1: 2}}]},
  topPosts: {reactions: [post('a')], comments: [post('b')]},
  performance: [{key: 'k1', platform: 'instagram', name: 'Acme', username: 'acme', avatarUrl: null, metrics: {...metrics, posts: figure(2, 1, 100), reactions: figure(15, 10, 50), reach: figure(800, null, null)}}],
  channels,
  labels: [{id: 'l1', name: 'Launch', color: '#ff0000'}],
  sync: {status: 'idle', lastSuccessAt: '2026-12-02T08:00:00.000Z', metricsDays: 30},
  ...over,
});
const channelInsights = (over: object = {}) => ({
  range: report().range,
  channel: {id: 'c1', key: 'k1', platform: 'instagram', name: 'Acme', username: 'acme', avatarUrl: null, status: 'CONNECTED'},
  supported: true,
  missingPermissions: {},
  available: ['posts', 'followers', 'reach', 'reactions'],
  summary: [{key: 'posts', figure: figure(2, 1, 100)}, {key: 'followers', figure: figure(1500, 1400, 100)}, {key: 'reach', figure: figure(800, null, null)}, {key: 'reactions', figure: figure(15, 10, 50)}],
  contentTypes: ['reel'],
  sync: {status: 'idle', lastSuccessAt: null, metricsDays: 30},
  ...over,
});

const respond = (overrides: Record<string, unknown> = {}) =>
  mocks.fetch.mockImplementation(async (_method: string, path: string) => {
    const route = path.split('?')[0]!;
    if (route in overrides) return {success: true, data: overrides[route]};
    if (route.endsWith('/insights/activity')) return {success: true, data: {start: '2025-12-03', end: '2026-12-02', days: [{date: '2026-12-02', count: 1}], total: 1, maxCount: 1, currentStreak: 1, bestStreak: 1}};
    if (route.endsWith('/insights/series')) return {success: true, data: {resolution: 'daily', points: [{start: '2026-12-01', end: '2026-12-01', values: {posts: 2, followers: 1500}}]}};
    if (route.endsWith('/insights/publications')) return {success: true, data: {sort: 'reactions', posts: [post('p1'), post('p2', {reactions: 9})]}};
    if (route.endsWith('/insights')) return {success: true, data: route.includes('social-channels') ? channelInsights() : report()};
    return {success: true, data: {}};
  });

const withSwr = (ui: ReactNode) => <SWRConfig value={{provider: () => new Map(), fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false}}>{ui}</SWRConfig>;
const requested = () => mocks.fetch.mock.calls.map(call => String(call[1]));
const reportRequest = () => requested().find(path => path.startsWith('/workspaces/studio/insights?'))!;

beforeEach(() => {
  mocks.fetch.mockReset();
  mocks.initial = {};
  mocks.role = 'OWNER';
});
afterEach(cleanup);

describe('workspace view', () => {
  it('reads the report without a browser zone and shows the summary with its changes', async () => {
    respond();
    render(withSwr(<SocialInsightsTab />));
    expect((await screen.findAllByText('1,500')).length).toBeGreaterThan(0);
    expect(screen.getByText('+20%')).toBeTruthy();
    expect(screen.getByText('−15%')).toBeTruthy();
    expect(screen.getAllByText('+100').length).toBeGreaterThan(0);
    expect(screen.getByText('4.5%')).toBeTruthy();
    expect(reportRequest()).toBe('/workspaces/studio/insights?range=30d');
    expect(screen.getAllByText('No earlier data').length).toBeGreaterThan(0);
  });

  it('lists the top posts and the performance table with only the columns some channel has', async () => {
    respond();
    render(withSwr(<SocialInsightsTab />));
    expect(await screen.findByText('post a')).toBeTruthy();
    expect(screen.getByText('post b')).toBeTruthy();
    const table = screen.getByRole('table');
    const headers = Array.from(table.querySelectorAll('th')).map(th => th.textContent);
    expect(headers).toEqual(['Channel', 'Posts', 'Reactions', 'Reach']);
    expect(screen.getAllByText('Acme').length).toBeGreaterThan(0);
  });

  it('invites to connect a channel when there is none', async () => {
    respond({'/workspaces/studio/insights': report({channels: [], performance: []})});
    render(withSwr(<SocialInsightsTab />));
    expect(await screen.findByText(/Connect a channel to see how your posts perform/)).toBeTruthy();
  });

  it('explains how the numbers refresh', async () => {
    respond();
    const user = userEvent.setup();
    render(withSwr(<SocialInsightsTab />));
    await user.click(await screen.findByRole('button', {name: /Updated/}));
    expect(await screen.findByText(/update every day for up to 30 days/)).toBeTruthy();
    expect(screen.getByText('Followers are saved once a day.')).toBeTruthy();
  });

  it('keeps the labels filter only when the workspace has labels and sends the period it was given', async () => {
    mocks.initial = {period: '7d', labels: ['l1'], untagged: true};
    respond();
    render(withSwr(<SocialInsightsTab />));
    await screen.findAllByText('1,500');
    expect(reportRequest()).toContain('range=7d');
    expect(reportRequest()).toContain('labels=l1');
    expect(reportRequest()).toContain('untagged=1');
  });
});

describe('channel view', () => {
  it('reads the channel insights, the series, the ranked posts and the activity', async () => {
    mocks.initial = {channel: 'c1'};
    respond();
    render(withSwr(<SocialInsightsTab />));
    expect(await screen.findByText('post p1')).toBeTruthy();
    const paths = requested().map(path => path.split('?')[0]);
    expect(paths).toEqual(expect.arrayContaining([
      '/workspaces/studio/insights',
      '/workspaces/studio/social-channels/c1/insights',
      '/workspaces/studio/social-channels/c1/insights/series',
      '/workspaces/studio/social-channels/c1/insights/publications',
      '/workspaces/studio/insights/activity',
    ]));
    expect(requested().find(path => path.includes('/activity'))).toContain('channels=c1');
    expect(screen.getByText('Reach')).toBeTruthy();
  });

  it('reads the posts again when the sort changes', async () => {
    mocks.initial = {channel: 'c1'};
    respond();
    const user = userEvent.setup();
    render(withSwr(<SocialInsightsTab />));
    await screen.findByText('post p1');
    await user.click(screen.getByRole('radio', {name: 'Comments'}));
    await waitFor(() => expect(requested().some(path => path.includes('/publications') && path.includes('sort=comments'))).toBe(true));
  });

  it('says insights are not supported for Telegram and asks for nothing else', async () => {
    mocks.initial = {channel: 'tg'};
    respond({
      '/workspaces/studio/insights': report({channels: [...channels, {id: 'tg', key: 'k3', platform: 'telegram', name: 'Chat', username: null, avatarUrl: null, status: 'CONNECTED', supported: false}]}),
    });
    render(withSwr(<SocialInsightsTab />));
    expect(await screen.findByText('Insights are not supported for Telegram.')).toBeTruthy();
    expect(requested().some(path => path.includes('/series') || path.includes('/publications'))).toBe(false);
  });

  it('warns about a permission the channel lacks, with the reconnect link for an admin only', async () => {
    mocks.initial = {channel: 'c1'};
    const missing = {post_insights: {message: "To show this channel's insights, reconnect it and allow Plunk to read insights on {network}.", memberMessage: "To show this channel's insights, a workspace admin needs to reconnect it."}};
    mocks.fetch.mockImplementation(async (_m: string, path: string) => {
      const route = path.split('?')[0]!;
      if (route === '/workspaces/studio/members') return {data: [{userId: 'u1', role: mocks.role}]};
      return null;
    });
    respond({'/workspaces/studio/social-channels/c1/insights': channelInsights({missingPermissions: missing})});
    const base = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async (method: string, path: string) => (path.startsWith('/workspaces/studio/members') ? {data: [{userId: 'u1', role: mocks.role}]} : base(method, path)));
    render(withSwr(<SocialInsightsTab />));
    expect(await screen.findByText("To show this channel's insights, reconnect it and allow Plunk to read insights on Instagram.")).toBeTruthy();
    expect(await screen.findByText('Open channel settings')).toBeTruthy();
    cleanup();
    mocks.role = 'MEMBER';
    render(withSwr(<SocialInsightsTab />));
    expect(await screen.findByText("To show this channel's insights, a workspace admin needs to reconnect it.")).toBeTruthy();
    expect(screen.queryByText('Open channel settings')).toBeNull();
  });
});

describe('post metrics band', () => {
  const band = (data: object, platform = 'INSTAGRAM', contentType: string | null = 'instagram_feed') => {
    mocks.fetch.mockResolvedValue({data});
    return render(withSwr(<PostMetricsBand workspaceId="studio" postId="p1" platform={platform} contentType={contentType} />));
  };
  const m = (key: string, value: number, unit = 'count') => ({key, value, unit, availability: 'available'});

  it('shows the figures of its network in the fixed order and when they were read', async () => {
    band({status: 'available', reason: null, publicationId: 'x', collectedAt: '2026-12-02T08:00:00.000Z', metrics: [m('views', 100), m('reactions', 5), m('engagement_rate', 4.5, 'percent'), m('reach', 80), m('reposts', 3)]});
    expect(await screen.findByText('Reactions')).toBeTruthy();
    const labels = Array.from(screen.getByTestId('post-metrics-p1').querySelectorAll('dt')).map(dt => dt.textContent);
    expect(labels).toEqual(['Reactions', 'Engagement rate', 'Views', 'Reach']);
    expect(screen.getByText('4.5%')).toBeTruthy();
    expect(mocks.fetch.mock.calls[0]![1]).toBe('/workspaces/studio/posts/p1/metrics');
  });

  it('says it awaits metrics before the first read, and that Telegram has none', async () => {
    band({status: 'pending', reason: 'not_collected_yet', publicationId: null, collectedAt: null, metrics: []});
    expect(await screen.findByText('Awaiting metrics')).toBeTruthy();
    cleanup();
    band({status: 'unavailable', reason: 'platform_not_supported', publicationId: null, collectedAt: null, metrics: []}, 'TELEGRAM', 'telegram_post');
    expect(await screen.findByText('Metrics are not available for this network.')).toBeTruthy();
  });

  it('orders the metrics by network and type, never offering TikTok reach it does not collect', () => {
    expect(bandMetrics('FACEBOOK', 'facebook_post')).toEqual(['reactions', 'comments', 'engagement_rate', 'impressions', 'shares', 'clicks']);
    expect(bandMetrics('FACEBOOK', 'facebook_reel')).toContain('watch_time_milliseconds');
    expect(bandMetrics('INSTAGRAM', 'instagram_story')).toEqual(['views', 'reach', 'comments', 'engagement_rate', 'reactions']);
    expect(bandMetrics('INSTAGRAM', 'instagram_reel')).toContain('average_watch_time_milliseconds');
    expect(bandMetrics('THREADS', 'threads_post')).toContain('quotes');
    expect(bandMetrics('PINTEREST', 'pinterest_pin')[0]).toBe('saves');
    expect(bandMetrics('YOUTUBE', 'youtube_video')).toContain('subscribers_gained');
    expect(formatBandValue('watch_time_milliseconds', 180_000, 'milliseconds')).toBe('3 min');
    expect(formatBandValue('average_watch_time_milliseconds', 4500, 'milliseconds')).toBe('4.5 s');
  });
});

describe('formatting', () => {
  it('labels shares as reposts on Threads and formats figures', () => {
    expect(metricLabel('shares', 'threads')).toBe('Reposts');
    expect(metricLabel('shares', 'instagram')).toBe('Shares');
    expect(formatMetric('engagement_rate', 4.5)).toBe('4.5%');
    expect(formatMetric('reach', null)).toBe('—');
    expect(formatChange('followers', figure(10, 5, 5))).toEqual({label: '+5', tone: 'up'});
    expect(formatChange('reactions', figure(5, 10, -50))).toEqual({label: '−50%', tone: 'down'});
    expect(formatChange('reactions', figure(5, null, null))).toBeNull();
  });
});

describe('export', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('downloads a small export from the right route with the filters', async () => {
    const fetchMock = vi.fn(async () => new Response('title', {status: 200, headers: {'content-disposition': 'attachment; filename="plunk-insights-2026-12-02.csv"'}}));
    vi.stubGlobal('fetch', fetchMock);
    const url = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, {createObjectURL: url, revokeObjectURL: vi.fn()}));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await downloadInsightsExport('studio', 'c1', 'csv', 'range=7d');
    expect(fetchMock).toHaveBeenCalledWith('https://api.example.com/workspaces/studio/social-channels/c1/insights/export/csv?range=7d', expect.objectContaining({credentials: 'include'}));
    expect(click).toHaveBeenCalled();
    await downloadInsightsExport('studio', null, 'md', 'range=7d');
    expect((fetchMock.mock.calls[1] as unknown[])[0]).toBe('https://api.example.com/workspaces/studio/insights/export/md?range=7d');
  });

  it('follows a large export built by a job until it is ready', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({data: {id: 'e1', status: 'queued'}}), {status: 202})));
    mocks.fetch.mockResolvedValueOnce({data: {id: 'e1', status: 'queued', url: null}}).mockResolvedValueOnce({data: {id: 'e1', status: 'ready', url: 'https://cdn.example.com/e1.csv'}});
    const location = {href: ''};
    vi.stubGlobal('window', Object.assign(window, {location}));
    const done = downloadInsightsExport('studio', null, 'csv', 'range=30d');
    await vi.advanceTimersByTimeAsync(4100);
    await done;
    expect(mocks.fetch.mock.calls.map(call => call[1])).toEqual(['/workspaces/studio/insights/exports/e1', '/workspaces/studio/insights/exports/e1']);
    vi.useRealTimers();
  });
});

describe('translations', () => {
  it('has a pt-BR text for every string of the new screens', () => {
    const root = resolve(__dirname, '../../../../');
    const files = ['lib/hooks/useSocialInsights.ts', 'components/analytics/social/insightsFormat.ts', 'components/analytics/social/SocialCharts.tsx', 'components/analytics/social/SocialInsightsTab.tsx', 'components/analytics/social/WorkspaceInsights.tsx', 'components/analytics/social/ChannelInsightsView.tsx', 'components/publish/board/PostMetricsBand.tsx'];
    const missing: string[] = [];
    for (const file of files) {
      for (const match of readFileSync(resolve(root, file), 'utf8').matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) {
        const key = match[1]!.replace(/\\'/g, "'");
        if (!(key in ptBR)) missing.push(key);
      }
    }
    expect(missing).toEqual([]);
  });

  it('adds the new tab next to the email tabs without changing them', () => {
    const page = readFileSync(resolve(__dirname, '../../../../pages/analytics/index.tsx'), 'utf8');
    const tabs = [...page.matchAll(/\{value: '(\w+)', label: t\('([^']+)'\)\}/g)].map(match => [match[1], match[2]]);
    expect(tabs).toEqual([['overview', 'Overview'], ['deliverability', 'Deliverability'], ['engagement', 'Engagement'], ['audience', 'Audience'], ['social', 'Social networks']]);
    expect(ptBR['Social networks']).toBe('Redes sociais');
  });
});
