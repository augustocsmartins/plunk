/** TryPost `FetchRssFeedTest`: the fetch job, its backoff and the poll sweep. */
import {describe, expect, it, vi} from 'vitest';

import {RSS_FEEDS_MAX_BACKOFF_MINUTES, RSS_FEEDS_POLL_INTERVAL_MINUTES} from '../../../app/constants.js';
import {registerRssHandlers, resetRssHandlers} from '../../../jobs/rss-processor.js';
import {processStage6Job} from '../../../jobs/stage6-processors.js';
import {stage6Schedules} from '../../Stage6Queues.js';
import {pollFeeds, recordFetchFailure, runFeedFetch} from '../RssFeeds.js';
import {makeFeed, prisma, recordRssQueue, rssBody, scene, useFeedNet} from './support';

const {net} = useFeedNet();
const URL1 = 'https://example.com/feed.xml';
const minutesAhead = (date: Date | null) => Math.round((date!.getTime() - Date.now()) / 60_000);

async function feedAt(over: Record<string, unknown> = {}) {
  const {workspace} = await scene();
  return makeFeed(workspace.id, {url: URL1, ...over});
}
const reload = (id: string) => prisma.rssFeed.findUniqueOrThrow({where: {id}});

describe('the feed fetch', () => {
  it('a successful fetch stores items and schedules the next one in 8 hours', async () => {
    recordRssQueue();
    net().routes.set(URL1, {body: rssBody('Fresh')});
    const feed = await feedAt({consecutiveFailures: 3, lastError: 'unreachable'});
    await runFeedFetch(feed.id);
    const after = await reload(feed.id);
    expect(after).toMatchObject({title: 'Fresh', consecutiveFailures: 0, lastError: null});
    expect(after.lastSucceededAt).not.toBeNull();
    expect(minutesAhead(after.nextFetchAt)).toBe(RSS_FEEDS_POLL_INTERVAL_MINUTES);
    expect(await prisma.rssFeedItem.count({where: {feedId: feed.id}})).toBe(1);
  });

  it('failures back off 8, 16 then 24 hours at most', async () => {
    const feed = await feedAt();
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      await recordFetchFailure(feed.id, 'unreachable');
      waits.push(minutesAhead((await reload(feed.id)).nextFetchAt));
    }
    expect(waits).toEqual([480, 960, 1440, 1440]);
    expect(RSS_FEEDS_MAX_BACKOFF_MINUTES).toBe(1440);
  });

  it('a body that is not a feed records not_a_feed', async () => {
    net().routes.set(URL1, {body: '<html></html>'});
    const feed = await feedAt();
    await runFeedFetch(feed.id);
    expect(await reload(feed.id)).toMatchObject({lastError: 'not_a_feed', consecutiveFailures: 1});
  });

  it('an unexpected failure records unreachable and backs off', async () => {
    net().routes.set(URL1, new Error('boom'));
    const feed = await feedAt();
    await runFeedFetch(feed.id);
    expect(await reload(feed.id)).toMatchObject({lastError: 'unreachable', consecutiveFailures: 1});
  });

  it('failures stop counting at the smallint ceiling', async () => {
    const feed = await feedAt({consecutiveFailures: 32767});
    await recordFetchFailure(feed.id, 'unreachable');
    expect((await reload(feed.id)).consecutiveFailures).toBe(32767);
  });

  it('a job whose feed was deleted is dropped', async () => {
    const feed = await feedAt();
    await prisma.rssFeed.delete({where: {id: feed.id}});
    await expect(runFeedFetch(feed.id)).resolves.toBeUndefined();
  });

  it('the poll queues only due feeds, once, with a job id that keeps a second poll from queuing it again', async () => {
    const queued = recordRssQueue();
    const due = await feedAt({nextFetchAt: null});
    await pollFeeds();
    const mine = queued.filter(job => job.data.feedId === due.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.opts.jobId).toBe(`rss-fetch-${due.id}`);
  });

  it('the sweep runs every five minutes on the rss queue and its handlers are registered', async () => {
    const sweep = stage6Schedules().find(schedule => schedule.jobId === 'rss-poll-repeatable')!;
    expect(sweep.pattern).toBe('*/5 * * * *');
    expect(sweep.queue.name).toBe('rss');
    resetRssHandlers();
    registerRssHandlers();
    const queued = recordRssQueue();
    const due = await feedAt({nextFetchAt: null});
    await processStage6Job('rss', {data: {kind: 'poll-sweep'}} as never);
    expect(queued.some(job => job.data.feedId === due.id)).toBe(true);
    vi.restoreAllMocks();
  });
});
