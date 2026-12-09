/**
 * OpenReply `__tests__/tracking.test.ts` (12 cases, task B1) against the Plunk services, plus the SQL aggregations the
 * dashboard uses. Case 1 (extract a destination URL from a free-text message) has no Plunk equivalent: links are configured
 * explicitly per button, so there is no URL to extract.
 */
import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {API_URI} from '../../../app/constants.js';
import {buildInstagramTrackedUrl, renderInstagramMessageWithTracking} from '../../social/InstagramTrackedLinkService.js';
import {
  calculateCtr,
  countUniqueClicks,
  countUniqueClicksBy,
  dayWindows,
  listDmLogs,
  loadDashboardStats,
  loadWorkflowReportStats,
  normalizeTopKeywords,
  resolveTimeZone,
  summarizeDmStatuses,
  zonedWindows,
} from '../LinkStats.js';

const base = API_URI.replace(/\/+$/, '');
const prisma = getPrismaClient();

describe('tracked link messages', () => {
  const link = {slug: 'abc123', destinationUrl: 'https://example.com/guide'};

  it('renders tracked URLs with username personalization', () => {
    expect(renderInstagramMessageWithTracking({message: 'Hey {username}, grab it here: {link}', username: 'Maya', primaryLink: link})).toBe(`Hey Maya, grab it here: ${base}/r/abc123`);
  });

  it('can replace a raw destination URL when the placeholder is missing', () => {
    expect(renderInstagramMessageWithTracking({message: 'Link: https://example.com/guide', primaryLink: link})).toBe(`Link: ${base}/r/abc123`);
  });

  it('matches normalized root URLs with or without trailing slash', () => {
    const root = {slug: 'abc123', destinationUrl: 'https://example.com/'};
    expect(renderInstagramMessageWithTracking({message: 'Link: https://example.com', primaryLink: root})).toBe(`Link: ${base}/r/abc123`);
    expect(renderInstagramMessageWithTracking({message: 'Link: https://example.com/', primaryLink: root})).toBe(`Link: ${base}/r/abc123`);
  });

  it('builds redirect URLs from the API base URL', () => {
    expect(buildInstagramTrackedUrl('abc123')).toBe(`${base}/r/abc123`);
  });

  it('adds a recipient token to tracked URLs and messages', () => {
    const url = buildInstagramTrackedUrl('abc123', '17841400000000001');
    expect(url.startsWith(`${base}/r/abc123?r=`)).toBe(true);
    expect(renderInstagramMessageWithTracking({message: 'Grab it here: {link}', primaryLink: link, recipientId: '17841400000000001'})).toBe(`Grab it here: ${url}`);
  });

  it('derives a stable, URL-safe token that hides the recipient ID', () => {
    const token = (id: string) => new URL(buildInstagramTrackedUrl('abc123', id)).searchParams.get('r')!;
    expect(token('17841400000000001')).toBe(token('17841400000000001'));
    expect(token('17841400000000001')).not.toBe(token('17841400000000002'));
    expect(token('17841400000000001')).not.toContain('17841400000000001');
    expect(token('17841400000000001')).toMatch(/^[A-Za-z0-9_.-]+$/);
  });
});

describe('campaign analytics helpers', () => {
  it('summarizes DM status rows', () => {
    expect(summarizeDmStatuses([{status: 'SENT', _count: 20}, {status: 'FAILED', _count: 2}, {status: 'SKIPPED_RATE_LIMIT', _count: 3}, {status: 'SKIPPED_PLAN_LIMIT', _count: 1}, {status: 'PENDING', _count: 9}])).toEqual({sent: 20, skipped: 4, failed: 2});
    expect(summarizeDmStatuses([{status: 'SENT', _count: {_all: 5}}])).toEqual({sent: 5, skipped: 0, failed: 0});
  });

  it('calculates CTR and handles empty send volume', () => {
    expect(calculateCtr(5, 20)).toBe(25);
    expect(calculateCtr(2, 3)).toBe(66.7);
    expect(calculateCtr(5, 0)).toBe(0);
    expect(calculateCtr(50, 20)).toBe(100);
  });

  it('normalizes top keywords by count', () => {
    expect(normalizeTopKeywords([{matchedKeyword: 'PRICE', _count: 3}, {matchedKeyword: null, _count: 9}, {matchedKeyword: 'LINK', _count: 7}])).toEqual([{keyword: 'LINK', count: 7}, {keyword: 'PRICE', count: 3}]);
    expect(normalizeTopKeywords(Array.from({length: 8}, (_, i) => ({matchedKeyword: `K${i}`, _count: 1})))).toHaveLength(5);
  });

  it('counts each person once per campaign', () => {
    const row = (id: string, workflowId: string, recipientHash: string | null, ipHash: string | null) => ({id, workflowId, recipientHash, ipHash});
    const rows = [
      row('c1', 'a', 'person_1', 'wifi'),
      row('c2', 'a', 'person_1', 'mobile'),
      row('c3', 'a', null, 'ip_x'),
      row('c4', 'a', null, 'ip_x'),
      row('c5', 'a', null, null),
      row('c6', 'a', null, null),
      row('c7', 'b', 'person_1', 'wifi'),
    ];
    expect(countUniqueClicks(rows)).toBe(5);
    expect(countUniqueClicksBy(rows, r => r.workflowId)).toEqual(new Map([['a', 4], ['b', 1]]));
  });
});

describe('time windows in the workspace zone', () => {
  it('starts the day, the 7-day window and the month at local midnight', () => {
    const now = new Date('2026-12-02T01:30:00Z'); // still Dec 1 in Sao Paulo (UTC-3)
    const w = zonedWindows(now, 'America/Sao_Paulo');
    expect(w.todayStart.toISOString()).toBe('2026-12-01T03:00:00.000Z');
    expect(w.weekStart.toISOString()).toBe('2026-11-24T03:00:00.000Z');
    expect(w.monthStart.toISOString()).toBe('2026-12-01T03:00:00.000Z');
    expect(zonedWindows(now, 'UTC').todayStart.toISOString()).toBe('2026-12-02T00:00:00.000Z');
  });

  it('draws seven consecutive local days ending today', () => {
    const days = dayWindows(new Date('2026-12-02T01:30:00Z'), 'America/Sao_Paulo', 7);
    expect(days).toHaveLength(7);
    expect(days[6]!.start.toISOString()).toBe('2026-12-01T03:00:00.000Z');
    expect(days[0]!.start.toISOString()).toBe('2026-11-25T03:00:00.000Z');
    expect(days[0]!.label).toBe('2026-11-25');
    for (let i = 1; i < 7; i++) expect(days[i]!.start.getTime()).toBe(days[i - 1]!.end.getTime());
  });

  it('prefers a valid requested zone, then the workspace zone, then UTC', () => {
    expect(resolveTimeZone('Asia/Tokyo', 'America/Sao_Paulo')).toBe('Asia/Tokyo');
    expect(resolveTimeZone('nope', 'America/Sao_Paulo')).toBe('America/Sao_Paulo');
    expect(resolveTimeZone(undefined, 'bad')).toBe('UTC');
  });
});

async function scene() {
  const {workspace} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '1784', username: 'acme'}});
  const other = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '1785', username: 'beta'}});
  const mk = (name: string, accountId: string, enabled = true) => prisma.workflow.create({data: {workspaceId: workspace.id, name, triggerType: 'INSTAGRAM', enabled, triggerConfig: {socialAccountId: accountId}}});
  const wf = await mk('Product link', account.id);
  const wf2 = await mk('Other', other.id, false);
  const tl = await prisma.trackedLink.create({data: {workspaceId: workspace.id, workflowId: wf.id, socialAccountId: account.id, slug: `slug-${Math.random().toString(36).slice(2)}`, destinationUrl: 'https://www.example.com/product'}});
  let n = 0;
  const log = (workflowId: string, accountId: string, status: string, createdAt: Date, keyword: string | null = null) =>
    prisma.dmLog.create({data: {workspaceId: workspace.id, workflowId, socialAccountId: accountId, commenterId: `u${n}`, commentText: `c${n}`, commentId: `cm${n++}`, status: status as never, matchedKeyword: keyword, createdAt}});
  const click = (recipientHash: string | null, ipHash: string | null, createdAt: Date, workflowId = wf.id, trackedLinkId = tl.id) =>
    prisma.linkClick.create({data: {workspaceId: workspace.id, workflowId, socialAccountId: account.id, trackedLinkId, recipientHash, ipHash, createdAt}});
  return {workspace, account, other, wf, wf2, tl, log, click};
}

describe('dashboard stats', () => {
  const now = new Date('2026-12-15T15:00:00Z');
  const at = (iso: string) => new Date(iso);

  it('counts sends in the workspace zone windows, unique clicks and top keywords', async () => {
    const s = await scene();
    await prisma.workspace.update({where: {id: s.workspace.id}, data: {timezone: 'America/Sao_Paulo'}});
    await s.log(s.wf.id, s.account.id, 'SENT', at('2026-12-15T13:00:00Z'), 'LINK');
    await s.log(s.wf.id, s.account.id, 'SENT', at('2026-12-15T02:00:00Z'), 'LINK'); // 23:00 on the 14th locally: not today
    await s.log(s.wf.id, s.account.id, 'SENT', at('2026-12-10T12:00:00Z'), 'SHOP');
    await s.log(s.wf.id, s.account.id, 'FAILED', at('2026-12-12T12:00:00Z'));
    await s.log(s.wf.id, s.account.id, 'SKIPPED_RATE_LIMIT', at('2026-12-12T12:00:00Z'));
    await s.log(s.wf.id, s.account.id, 'SENT', at('2026-11-20T12:00:00Z'), 'LINK');
    await s.click('p1', 'ip1', at('2026-12-14T12:00:00Z'));
    await s.click('p1', 'ip2', at('2026-12-14T13:00:00Z'));
    await s.click(null, 'ip3', at('2026-12-02T12:00:00Z'));
    await s.click(null, 'ip4', at('2026-11-02T12:00:00Z'));

    const stats = await loadDashboardStats({workspaceId: s.workspace.id}, {now, timeZone: null});
    expect(stats).toMatchObject({
      timeZone: 'America/Sao_Paulo',
      totalAutomations: 2,
      activeAutomations: 1,
      dmsSentToday: 1,
      dmsSentWeek: 3,
      dmsSentMonth: 3,
      dmsSkippedMonth: 1,
      dmsFailedMonth: 1,
      totalDMs: 4,
      clicksThisMonth: 2,
      totalClicks: 3,
      contactsCount: 6,
    });
    expect(stats.ctrThisMonth).toBe(66.7);
    expect(stats.topKeywords).toEqual([{keyword: 'LINK', count: 3}, {keyword: 'SHOP', count: 1}]);
    expect(stats.dailyDMs).toHaveLength(7);
    expect(stats.dailyDMs.at(-1)).toEqual({date: '2026-12-15', count: 1});
    expect(stats.recentLogs).toHaveLength(6);
    expect(stats.recentLogs[0]).toMatchObject({status: 'SENT', workflow: {name: 'Product link'}, socialAccount: {username: 'acme'}});
  });

  it('filters by channel and never leaks another workspace', async () => {
    const s = await scene();
    const t = await scene();
    await s.log(s.wf.id, s.account.id, 'SENT', at('2026-12-15T13:00:00Z'));
    await s.log(s.wf2.id, s.other.id, 'SENT', at('2026-12-15T13:00:00Z'));
    await t.log(t.wf.id, t.account.id, 'SENT', at('2026-12-15T13:00:00Z'));

    expect((await loadDashboardStats({workspaceId: s.workspace.id}, {now, timeZone: 'UTC'})).totalDMs).toBe(2);
    const one = await loadDashboardStats({workspaceId: s.workspace.id, socialAccountId: s.other.id}, {now, timeZone: 'UTC'});
    expect(one).toMatchObject({totalDMs: 1, totalAutomations: 1, activeAutomations: 0});
  });

  it('caches the totals for the cache window', async () => {
    const s = await scene();
    await s.log(s.wf.id, s.account.id, 'SENT', at('2026-12-15T13:00:00Z'));
    const first = await loadDashboardStats({workspaceId: s.workspace.id}, {now, timeZone: 'UTC'});
    await s.log(s.wf.id, s.account.id, 'SENT', at('2026-12-15T14:00:00Z'));
    expect((await loadDashboardStats({workspaceId: s.workspace.id}, {now, timeZone: 'UTC'})).dmsSentToday).toBe(first.dmsSentToday);
    expect((await loadDashboardStats({workspaceId: s.workspace.id}, {now, timeZone: 'UTC', fresh: true})).dmsSentToday).toBe(2);
  });
});

describe('dm logs', () => {
  it('pages by cursor, newest first, without a total, filtered by status, channel and workflow', async () => {
    const s = await scene();
    for (let i = 0; i < 5; i++) await s.log(s.wf.id, s.account.id, i % 2 ? 'FAILED' : 'SENT', new Date(Date.UTC(2026, 11, 1, 10, i)));
    await s.log(s.wf2.id, s.other.id, 'SENT', new Date(Date.UTC(2026, 11, 1, 11, 0)));
    const scope = {workspaceId: s.workspace.id};

    const first = await listDmLogs(scope, {limit: 2});
    expect(first.logs).toHaveLength(2);
    expect(first.logs[0]!.socialAccount.username).toBe('beta');
    expect(first.nextCursor).not.toBeNull();
    expect(first).not.toHaveProperty('total');
    const second = await listDmLogs(scope, {limit: 2, cursor: first.nextCursor});
    const third = await listDmLogs(scope, {limit: 2, cursor: second.nextCursor});
    const ids = [...first.logs, ...second.logs, ...third.logs].map(l => l.id);
    expect(new Set(ids).size).toBe(6);
    expect(third.nextCursor).toBeNull();

    expect((await listDmLogs(scope, {status: 'FAILED'})).logs).toHaveLength(2);
    expect((await listDmLogs({...scope, socialAccountId: s.other.id})).logs).toHaveLength(1);
    expect((await listDmLogs({...scope, workflowId: s.wf.id})).logs).toHaveLength(5);
    expect((await listDmLogs(scope, {limit: 500})).logs).toHaveLength(6);
  });

  it('breaks ties on the same instant by id and ignores a malformed cursor', async () => {
    const s = await scene();
    const same = new Date('2026-12-01T10:00:00Z');
    for (let i = 0; i < 3; i++) await s.log(s.wf.id, s.account.id, 'SENT', same);
    const a = await listDmLogs({workspaceId: s.workspace.id}, {limit: 2});
    const b = await listDmLogs({workspaceId: s.workspace.id}, {limit: 2, cursor: a.nextCursor});
    expect(new Set([...a.logs, ...b.logs].map(l => l.id)).size).toBe(3);
    expect((await listDmLogs({workspaceId: s.workspace.id}, {cursor: '%%%'})).logs).toHaveLength(3);
  });
});

describe('workflow report numbers', () => {
  it('reports sends, unique clicks per link, keywords and seven days for one workflow', async () => {
    const s = await scene();
    const now = new Date('2026-12-15T15:00:00Z');
    await s.log(s.wf.id, s.account.id, 'SENT', new Date('2026-12-15T10:00:00Z'), 'LINK');
    await s.log(s.wf.id, s.account.id, 'SENT', new Date('2026-12-14T10:00:00Z'), 'LINK');
    await s.log(s.wf.id, s.account.id, 'FAILED', new Date('2026-12-14T10:00:00Z'));
    await s.log(s.wf.id, s.account.id, 'SKIPPED_DEDUP', new Date('2026-12-14T10:00:00Z'));
    await s.log(s.wf2.id, s.other.id, 'SENT', new Date('2026-12-14T10:00:00Z'), 'OTHER');
    await s.click('r1', 'i1', new Date('2026-12-15T11:00:00Z'));
    await s.click('r1', 'i2', new Date('2026-12-15T12:00:00Z'));
    await s.click(null, 'legacy', new Date('2026-12-14T12:00:00Z'));

    const report = await loadWorkflowReportStats({workspaceId: s.workspace.id, workflowId: s.wf.id}, {now, timeZone: 'UTC'});
    expect(report.metrics).toMatchObject({sent: 2, skipped: 1, failed: 1, clicks: 2, ctr: 100});
    expect(report.metrics.latestSentAt?.toISOString()).toBe('2026-12-15T10:00:00.000Z');
    expect(report.topKeywords).toEqual([{keyword: 'LINK', count: 2}]);
    expect(report.clicksByLink).toEqual({[s.tl.id]: 2});
    expect(report.daily).toHaveLength(7);
    expect(report.daily.at(-1)).toEqual({date: '2026-12-15', sent: 1, clicks: 1});
    expect(report.daily.at(-2)).toEqual({date: '2026-12-14', sent: 1, clicks: 1});
  });
});
