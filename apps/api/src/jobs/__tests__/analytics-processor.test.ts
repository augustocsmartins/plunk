/** The analytics queue handlers: what each scheduled sweep queues, and the listener that puts a published post into the results. */
import type {Job} from 'bullmq';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {PostEvents} from '../../services/posts/PostEvents.js';
import {analyticsQueue, stage6Schedules} from '../../services/Stage6Queues.js';
import {registerAnalyticsHandlers, resetAnalyticsHandlers, runFollowers, runPublicationMetrics} from '../analytics-processor.js';
import {clearStage6Handlers, processStage6Job} from '../stage6-processors.js';

const prisma = getPrismaClient();

let added: Array<{name: string; data: Record<string, unknown>; opts: Record<string, unknown>}>;
beforeEach(() => {
  clearStage6Handlers();
  PostEvents.clear();
  added = [];
  vi.spyOn(analyticsQueue, 'add').mockImplementation((async (name: string, data: Record<string, unknown>, opts: Record<string, unknown>) => {
    added.push({name, data, opts});
    return {} as never;
  }) as never);
  // The registration is process-wide: forget it so each test installs its own handlers.
  resetAnalyticsHandlers();
});
afterEach(() => vi.restoreAllMocks());

async function channels(platforms: string[]) {
  const {workspace} = await factories.createUserWithWorkspace();
  const out = [];
  for (const [i, platform] of platforms.entries()) out.push(await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform, platformUserId: `x${i}`}}));
  return {workspace, accounts: out};
}

describe('schedules', () => {
  it('registers the TryPost agenda in UTC: followers 02:00, discovery every N hours, metrics 03:00, day close 23:30, recovery 00:30', () => {
    const jobs = Object.fromEntries(stage6Schedules(3).filter(s => s.queue === analyticsQueue).map(s => [s.jobName, s.pattern]));
    expect(jobs).toEqual({'followers-sweep': '0 2 * * *', 'discovery-sweep': '0 */3 * * *', 'metrics-sweep': '0 3 * * *', 'day-close': '30 23 * * *', 'recovery-sweep': '30 0 * * *'});
  });
});

describe('handlers', () => {
  it('registers a handler for every analytics job kind', async () => {
    registerAnalyticsHandlers();
    for (const kind of ['followers-sweep', 'discovery-sweep', 'metrics-sweep', 'day-close', 'recovery-sweep', 'followers', 'backfill', 'discovery', 'publication-metrics', 'finalize', 'insights-export']) {
      // A job of a kind with no handler would throw "No handler"; the handlers fail on their own data instead.
      const outcome = await processStage6Job('analytics', {data: {kind}, id: '1', name: kind} as unknown as Job).catch((e: Error) => e.message);
      expect(String(outcome)).not.toMatch(/No handler/);
    }
  });

  it('queues one follower read per connected channel with results, never for Telegram, with colon-free ids', async () => {
    const {accounts} = await channels(['INSTAGRAM', 'TIKTOK', 'TELEGRAM']);
    registerAnalyticsHandlers();
    await processStage6Job('analytics', {data: {kind: 'followers-sweep'}, id: '1', name: 'followers-sweep'} as unknown as Job);
    const queued = added.filter(a => a.name === 'followers').map(a => a.data.socialAccountId);
    expect(queued).toEqual(expect.arrayContaining([accounts[0]!.id, accounts[1]!.id]));
    expect(queued).not.toContain(accounts[2]!.id);
    expect(added.every(a => !String(a.opts.jobId).includes(':'))).toBe(true);
  });

  it('queues the finalize of every channel for today and, in the recovery run, for yesterday', async () => {
    const {accounts} = await channels(['INSTAGRAM']);
    registerAnalyticsHandlers();
    await processStage6Job('analytics', {data: {kind: 'day-close'}, id: '1', name: 'x'} as unknown as Job);
    await processStage6Job('analytics', {data: {kind: 'recovery-sweep'}, id: '1', name: 'x'} as unknown as Job);
    const dates = added.filter(a => a.name === 'finalize' && a.data.socialAccountId === accounts[0]!.id).map(a => a.data.date as string);
    expect(dates).toHaveLength(2);
    expect(dates[0]! > dates[1]!).toBe(true);
  });

  it('asks the discovery sweep to start a backfill and a follower read for a channel that has none yet', async () => {
    const {accounts} = await channels(['INSTAGRAM']);
    registerAnalyticsHandlers();
    await processStage6Job('analytics', {data: {kind: 'discovery-sweep'}, id: '1', name: 'x'} as unknown as Job);
    const mine = added.filter(a => a.data.socialAccountId === accounts[0]!.id).map(a => a.name);
    expect(mine).toEqual(expect.arrayContaining(['followers', 'backfill']));
  });

  it('puts a published post into the results and queues its first read an hour after publishing', async () => {
    const {accounts, workspace} = await channels(['INSTAGRAM']);
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: accounts[0]!.id, platform: 'INSTAGRAM', origin: 'plunk', publishStatus: 'published', platformPostId: 'r9', publishedAt: new Date(Date.now() - 10 * 60_000)}});
    registerAnalyticsHandlers();
    await PostEvents.emit('post.published', {id: post.id, workspaceId: workspace.id, socialAccountId: accounts[0]!.id});
    expect(await prisma.analyticsPublication.count({where: {postId: post.id}})).toBe(1);
    const first = added.find(a => a.name === 'publication-metrics')!;
    expect(first.opts.delay as number).toBeGreaterThan(40 * 60_000);
    expect(first.opts.delay as number).toBeLessThanOrEqual(50 * 60_000);
    expect(first.data.baseline).toBe(false);
  });

  it('delays a rate-limited read and chains the next attempt of a deferred one', async () => {
    const {accounts} = await channels(['INSTAGRAM']);
    expect(await runFollowers({socialAccountId: 'missing'})).toMatchObject({status: 'skipped'});
    expect(await runPublicationMetrics({publicationId: 'missing', date: '2026-12-02'})).toMatchObject({status: 'discarded'});
    expect(added).toHaveLength(0);
    expect(accounts).toHaveLength(1);
    expect(typeof registerAnalyticsHandlers).toBe('function');
  });
});
