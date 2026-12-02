import {emptySchedule, scheduleWithTime} from '@plunk/shared';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {redis} from '../../database/redis.js';
import {jwt} from '../../middleware/auth.js';
import {account, buildApp, freeze, label, prisma, rawPost, setup, unfreeze} from '../../services/posts/__tests__/support';

const queryCounter = vi.hoisted(() => ({n: 0}));
vi.mock('../../database/prisma.js', async () => {
  const {PrismaClient} = await import('@prisma/client');
  const client = new PrismaClient({log: [{emit: 'event', level: 'query'}]});
  client.$on('query', () => void queryCounter.n++);
  return {prisma: client};
});

const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const NOW = new Date('2026-10-05T10:00:00Z');
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const days = (n: number) => hours(n * 24);

const noonSchedule = () => {
  let schedule = emptySchedule();
  for (const day of [0, 1, 2, 3, 4, 5, 6]) schedule = scheduleWithTime(schedule, day, '12:00');
  return schedule as never;
};

const list = (workspaceId: string, userId: string, query: Record<string, unknown> = {}, channelId?: string) =>
  request(app)
    .get(`/workspaces/${workspaceId}${channelId ? `/social-channels/${channelId}` : ''}/publish/list`)
    .query(query)
    .set('Cookie', cookie(userId));

const channelOf = (workspaceId: string, overrides: Record<string, unknown> = {}) => account(workspaceId, {postingGoal: 5, postingSchedule: noonSchedule(), ...overrides});
const make = (workspaceId: string, accountId: string, status: string, extra: Record<string, unknown> = {}) => rawPost(workspaceId, accountId, {status, ...extra});
const postIds = (body: {data: {posts: {data: Array<{id: string}>}}}) => body.data.posts.data.map(card => card.id);
const slotsAndPosts = (body: {data: {queue: {days: Array<{items: Array<{type: string}>}>}}}) => body.data.queue.days.flatMap(day => day.items);

beforeEach(() => freeze(NOW));
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/Posts/PublishPageTest.php and PostCardPrivacyTest.php (the Inertia props become the JSON `data`).
describe('GET publish/list', () => {
  it('the all-channels page defaults to the queue in the display zone with channel slots', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const res = await list(workspace.id, user.id, {tz: 'America/Sao_Paulo'});
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({scope: 'all', channel: null, tab: 'queue', displayTimezone: 'America/Sao_Paulo', queue: {queueDays: 14}});
    expect(res.body.data.filterAccounts).toHaveLength(1);
    expect(res.body.data.queue.days[0].items[0]).toEqual({type: 'slot', at: '2026-10-05T12:00:00.000Z', channelId: ig.id, postId: null});
    expect(res.body.data.posts.data).toEqual([]);
  });

  it('the channel page renders the channel scope with its goal and weekly count', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const res = await list(workspace.id, user.id, {}, ig.id);
    expect(res.body.data).toMatchObject({scope: 'channel', channel: {id: ig.id, postingGoal: 5, sentThisWeek: 0, hasPostingSchedule: true}});
    expect(res.body.data.queue.days[0].items[0].channelId).toBe(ig.id);
    expect(res.body.data.filterAccounts).toEqual([]);
  });

  it('the drafts tab returns only drafts and no queue, undated ones first', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const undated = await make(workspace.id, ig.id, 'draft', {scheduledAt: null});
    const dated = await make(workspace.id, ig.id, 'draft', {scheduledAt: days(1)});
    await make(workspace.id, ig.id, 'scheduled', {scheduledAt: days(1)});
    await make(workspace.id, ig.id, 'published', {publishedAt: days(-1)});
    const res = await list(workspace.id, user.id, {tab: 'drafts'});
    expect(res.body.data.tab).toBe('drafts');
    expect(res.body.data.queue).toBeUndefined();
    expect(postIds(res.body)).toEqual([undated.id, dated.id]);
    expect(res.body.data.posts.data[0]).toMatchObject({canDelete: true, socialAccount: {hasPostingSchedule: true}});
  });

  it('the sent tab returns settled posts newest first and a deleted-on-network post may be deleted', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const older = await make(workspace.id, ig.id, 'published', {publishedAt: days(-3), publishStatus: 'published'});
    const recent = await make(workspace.id, ig.id, 'published', {publishedAt: days(-1), publishStatus: 'published'});
    const failed = await make(workspace.id, ig.id, 'failed', {scheduledAt: days(-5), publishStatus: 'failed'});
    const gone = await make(workspace.id, ig.id, 'published', {publishedAt: hours(-1), publishStatus: 'deleted'});
    await make(workspace.id, ig.id, 'draft');
    const res = await list(workspace.id, user.id, {tab: 'sent'});
    expect(res.body.data.queue).toBeUndefined();
    expect(postIds(res.body)).toEqual([gone.id, recent.id, older.id, failed.id]);
    expect(res.body.data.posts.data.map((card: {canDelete: boolean}) => card.canDelete)).toEqual([true, false, false, false]);
  });

  it('the sent tab places a failed post at the time it was attempted, not when its row was last touched', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const older = await make(workspace.id, ig.id, 'published', {publishedAt: days(-3), updatedAt: days(-3)});
    const newer = await make(workspace.id, ig.id, 'published', {publishedAt: days(-1), updatedAt: NOW});
    const failed = await make(workspace.id, ig.id, 'failed', {scheduledAt: days(-2), updatedAt: NOW});
    const unscheduled = await make(workspace.id, ig.id, 'failed', {scheduledAt: null, createdAt: days(-21), updatedAt: NOW});
    expect(postIds((await list(workspace.id, user.id, {tab: 'sent'})).body)).toEqual([newer.id, failed.id, older.id, unscheduled.id]);
  });

  it('the sent tab lists failed posts with the published ones, never a publishing one', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const older = await make(workspace.id, ig.id, 'published', {publishedAt: days(-4)});
    const published = await make(workspace.id, ig.id, 'published', {publishedAt: days(-3)});
    const failed = await make(workspace.id, ig.id, 'failed', {scheduledAt: days(-2)});
    await make(workspace.id, ig.id, 'publishing', {scheduledAt: new Date(NOW.getTime() - 60_000)});
    await make(workspace.id, ig.id, 'scheduled', {scheduledAt: days(1)});
    const res = await list(workspace.id, user.id, {tab: 'sent'});
    expect(res.body.data.counts).toEqual({queue: 2, drafts: 0, sent: 3});
    expect(postIds(res.body)).toEqual([failed.id, published.id, older.id]);
    expect((await list(workspace.id, user.id, {tab: 'sent'}, ig.id)).body.data.posts.data).toHaveLength(3);
  });

  it('a focused failed post opens the sent tab and a focused publishing post the queue tab in its publishing group', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const failed = await make(workspace.id, ig.id, 'failed', {scheduledAt: days(-1)});
    const res = await list(workspace.id, user.id, {post: failed.id});
    expect(res.body.data.tab).toBe('sent');
    expect(postIds(res.body)).toEqual([failed.id]);
    expect(res.body.data.openPostDetails.id).toBe(failed.id);
    const publishing = await make(workspace.id, ig.id, 'publishing', {scheduledAt: new Date(NOW.getTime() - 60_000)});
    const queue = await list(workspace.id, user.id, {post: publishing.id});
    expect(queue.body.data.tab).toBe('queue');
    expect(queue.body.data.posts.data).toEqual([]);
    expect(queue.body.data.queue.publishing.map((card: {id: string}) => card.id)).toEqual([publishing.id]);
    expect((await list(workspace.id, user.id, {post: 'not-a-uuid'})).body.data.openPostDetails).toBeUndefined();
    expect((await list(workspace.id, user.id, {post: crypto.randomUUID()})).body.data.openPostDetails).toBeNull();
  });

  it('a publishing post waiting for a network limit carries its retry time to the card', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const retryAt = hours(1);
    const post = await make(workspace.id, ig.id, 'publishing', {scheduledAt: new Date(NOW.getTime() - 60_000), publishStatus: 'retrying', retryAt, errorMessage: 'Rate limit reached.'});
    const card = (await list(workspace.id, user.id)).body.data.queue.publishing[0];
    expect(card).toMatchObject({id: post.id, publishStatus: 'retrying', retryAt: retryAt.toISOString(), canDelete: false});
  });

  it('a failed card exposes only the category and the time of the failure', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    await make(workspace.id, ig.id, 'failed', {scheduledAt: days(-1), errorContext: {category: 'permission', failed_at: '2026-10-04T10:00:00Z', missing_scopes: ['x'], raw: 'secret'}});
    await make(workspace.id, ig.id, 'published', {publishedAt: days(-2), errorContext: {instagram_comment_skipped: true, media_warnings: ['a']}});
    const cards = (await list(workspace.id, user.id, {tab: 'sent'})).body.data.posts.data;
    expect(cards[0]).toMatchObject({failure: {category: 'permission', failedAt: '2026-10-04T10:00:00Z'}, instagramCommentSkipped: false});
    expect(JSON.stringify(cards[0])).not.toMatch(/secret|missing_scopes/);
    expect(cards[1]).toMatchObject({failure: null, instagramCommentSkipped: true});
  });

  it('a partial reload resolves only the props it asks for', async () => {
    const {workspace, user} = await setup();
    await channelOf(workspace.id);
    const res = await list(workspace.id, user.id, {only: 'queue,counts'});
    expect(Object.keys(res.body.data).sort()).toEqual(['channel', 'counts', 'displayTimezone', 'filters', 'queue', 'scope', 'tab']);
    const posts = await list(workspace.id, user.id, {only: ['posts']});
    expect(posts.body.data.posts).toBeDefined();
    expect(posts.body.data.counts).toBeUndefined();
    expect(posts.body.data.queue).toBeUndefined();
    expect(posts.body.data.hasData).toBeUndefined();
  });

  it.each([
    ['queue', 'queue'],
    ['drafts', 'drafts'],
    ['sent', 'sent'],
    ['draft', 'queue'],
    ['everything', 'queue'],
  ])('the tab value %s resolves to %s', async (requested, expected) => {
    const {workspace, user} = await setup();
    await channelOf(workspace.id);
    expect((await list(workspace.id, user.id, {tab: requested})).body.data.tab).toBe(expected);
  });

  it('counts follow the page scope', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const a = await channelOf(workspace.id);
    const b = await channelOf(workspace.id);
    const theirs = await channelOf(foreign.id);
    await make(workspace.id, a.id, 'scheduled', {scheduledAt: days(1)});
    await make(workspace.id, a.id, 'draft');
    await make(workspace.id, a.id, 'published', {publishedAt: days(-1)});
    await make(workspace.id, b.id, 'draft');
    await make(workspace.id, b.id, 'failed');
    await make(workspace.id, b.id, 'published', {publishedAt: days(-1)});
    await make(foreign.id, theirs.id, 'draft');
    expect((await list(workspace.id, user.id)).body.data.counts).toEqual({queue: 1, drafts: 2, sent: 3});
    expect((await list(workspace.id, user.id, {}, a.id)).body.data.counts).toEqual({queue: 1, drafts: 1, sent: 1});
    const filtered = await list(workspace.id, user.id, {channels: [b.id]});
    expect(filtered.body.data.counts).toEqual({queue: 0, drafts: 1, sent: 2});
    expect(filtered.body.data.filters.channels).toEqual([b.id]);
  });

  it('the queue no longer carries failed posts and lists publishing ones apart from the timeline', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    await make(workspace.id, ig.id, 'failed', {scheduledAt: days(-1)});
    const publishing = await make(workspace.id, ig.id, 'publishing', {scheduledAt: new Date(NOW.getTime() - 60_000)});
    await make(workspace.id, ig.id, 'published', {publishedAt: days(-1)});
    const res = await list(workspace.id, user.id);
    expect(res.body.data.counts.queue).toBe(1);
    expect(res.body.data.queue.needsAttention).toBeUndefined();
    expect(res.body.data.posts.data).toEqual([]);
    expect(res.body.data.queue.publishing.map((card: {id: string}) => card.id)).toEqual([publishing.id]);
  });

  it('publishing posts follow the queue scope and filters, oldest first', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const a = await channelOf(workspace.id);
    const b = await channelOf(workspace.id);
    const theirs = await channelOf(foreign.id);
    const tagged = await make(workspace.id, a.id, 'publishing', {scheduledAt: new Date(NOW.getTime() - 60_000)});
    const earlier = await make(workspace.id, a.id, 'publishing', {scheduledAt: new Date(NOW.getTime() - 300_000)});
    const elsewhere = await make(workspace.id, b.id, 'publishing', {scheduledAt: new Date(NOW.getTime() - 180_000)});
    await make(foreign.id, theirs.id, 'publishing', {scheduledAt: new Date(NOW.getTime() - 120_000)});
    const tag = await label(workspace.id, 'T', [tagged.id]);
    const ids = async (query: Record<string, unknown>, channelId?: string) => (await list(workspace.id, user.id, query, channelId)).body.data.queue.publishing.map((card: {id: string}) => card.id);
    expect(await ids({})).toEqual([earlier.id, elsewhere.id, tagged.id]);
    expect(await ids({channels: [b.id]})).toEqual([elsewhere.id]);
    expect(await ids({labels: [tag.id]})).toEqual([tagged.id]);
    expect(await ids({}, a.id)).toEqual([earlier.id, tagged.id]);
    expect((await list(workspace.id, user.id, {}, a.id)).body.data.counts.queue).toBe(2);
  });

  it('scheduled posts in the queue are sent as cards', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const post = await make(workspace.id, ig.id, 'scheduled', {scheduleMode: 'queue', scheduledAt: new Date('2026-10-06T12:00:00Z')});
    const res = await list(workspace.id, user.id);
    expect(postIds(res.body)).toEqual([post.id]);
    expect(res.body.data.posts.data[0]).toMatchObject({canDelete: true, scheduleMode: 'queue', socialAccount: {hasPostingSchedule: true}});
  });

  it('an invalid time zone and an oversized queue window fall back safely', async () => {
    const {workspace, user} = await setup();
    await channelOf(workspace.id);
    const wide = await list(workspace.id, user.id, {tz: 'Not/AZone', queue_days: 999});
    expect(wide.body.data.displayTimezone).toBe('UTC');
    expect(wide.body.data.queue).toMatchObject({queueDays: 90, maxQueueDays: 90});
    const narrow = await list(workspace.id, user.id, {tz: 'Asia/Tokyo', queue_days: 3});
    expect(narrow.body.data.displayTimezone).toBe('Asia/Tokyo');
    expect(narrow.body.data.queue.queueDays).toBe(14);
    expect((await list(workspace.id, user.id, {tz: 'Canada/East-Saskatchewan'})).body.data.displayTimezone).toBe('America/Regina');
  });

  describe('the weekly counts of the channel header', () => {
    it('follow the channel zone, even one stored with a legacy alias', async () => {
      const {workspace, user} = await setup();
      // Regina is UTC-6 all year: at NOW (Monday 10:00 UTC) it is Monday 04:00 there, and its week began Monday 06:00 UTC.
      const ig = await channelOf(workspace.id, {timezone: 'Canada/East-Saskatchewan'});
      await make(workspace.id, ig.id, 'published', {publishStatus: 'published', publishedAt: new Date('2026-10-05T05:00:00Z')});
      await make(workspace.id, ig.id, 'published', {publishStatus: 'published', publishedAt: new Date('2026-10-05T07:00:00Z')});
      await make(workspace.id, ig.id, 'scheduled', {scheduledAt: new Date('2026-10-05T12:00:00Z')});
      await make(workspace.id, ig.id, 'scheduled', {scheduledAt: new Date('2026-10-12T05:00:00Z')});
      await make(workspace.id, ig.id, 'scheduled', {scheduledAt: new Date('2026-10-12T07:00:00Z')});
      expect((await list(workspace.id, user.id, {}, ig.id)).body.data.channel).toMatchObject({sentThisWeek: 1, scheduledThisWeek: 2});
    });

    it('sent this week still counts a post the network deleted afterwards and imported posts', async () => {
      const {workspace, user} = await setup();
      const ig = await channelOf(workspace.id);
      for (const publishStatus of ['published', 'deleted']) await make(workspace.id, ig.id, 'published', {publishStatus, publishedAt: new Date(NOW.getTime() - 300_000)});
      await make(workspace.id, ig.id, 'published', {origin: 'network', userId: null, publishStatus: 'published', publishedAt: new Date(NOW.getTime() - 600_000)});
      expect((await list(workspace.id, user.id, {}, ig.id)).body.data.channel.sentThisWeek).toBe(3);
    });

    it.each([
      ['monday', 1],
      ['sunday', 2],
    ])("sent this week starts on the viewer's week start (%s) in the channel time zone", async (weekStartsOn, expected) => {
      const {workspace, user} = await setup();
      freeze(new Date('2026-09-30T15:00:00Z'));
      const ig = await channelOf(workspace.id, {timezone: 'America/Sao_Paulo'});
      await make(workspace.id, ig.id, 'published', {publishStatus: 'published', publishedAt: new Date('2026-09-28T03:30:00Z')});
      await make(workspace.id, ig.id, 'published', {publishStatus: 'published', publishedAt: new Date('2026-09-28T02:30:00Z')});
      expect((await list(workspace.id, user.id, {week_starts_on: weekStartsOn}, ig.id)).body.data.channel.sentThisWeek).toBe(expected);
    });

    it('scheduled this week counts the posts still to go out before the week ends in the channel zone', async () => {
      const {workspace, user} = await setup();
      freeze(new Date('2026-09-30T15:00:00Z'));
      const ig = await channelOf(workspace.id, {timezone: 'America/Sao_Paulo'});
      for (const at of ['2026-10-02T12:00:00Z', '2026-10-05T02:30:00Z', '2026-10-05T03:30:00Z']) await make(workspace.id, ig.id, 'scheduled', {scheduledAt: new Date(at)});
      await make(workspace.id, ig.id, 'draft');
      expect((await list(workspace.id, user.id, {}, ig.id)).body.data.channel.scheduledThisWeek).toBe(2);
    });
  });

  it('the publish page of another workspace channel is not found and a stranger is refused', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign, user: stranger} = await setup();
    const theirs = await channelOf(foreign.id);
    expect((await list(workspace.id, user.id, {}, theirs.id)).status).toBe(404);
    expect((await list(workspace.id, stranger.id)).status).toBe(404);
    expect((await request(app).get(`/workspaces/${workspace.id}/publish/list`)).status).toBe(401);
  });

  it.each(['queue', 'drafts', 'sent'])('the %s tab runs no n+1 queries as posts grow', async tab => {
    const {workspace, user} = await setup();
    const channels = [await channelOf(workspace.id), await channelOf(workspace.id), await channelOf(workspace.id, {postingSchedule: null})];
    let batch = 0;
    const seed = async (perStatus: number) => {
      for (const ig of channels) {
        for (let i = 1; i <= perStatus; i++) {
          const group = crypto.randomUUID();
          await make(workspace.id, ig.id, 'scheduled', {scheduleMode: 'custom', scheduledAt: days(2 + batch * 10 + i), postGroupId: group});
          await make(workspace.id, ig.id, 'draft');
          await make(workspace.id, ig.id, 'published', {publishedAt: days(-1 - batch * 10 - i), publishStatus: 'published'});
          await make(workspace.id, ig.id, 'publishing', {scheduledAt: new Date(NOW.getTime() - 60_000 - batch * 1000 - i)});
        }
      }
      batch++;
    };
    // Prisma delivers 'query' log events asynchronously, so the last ones of a request can land after the response;
    // wait until the counter stops moving, otherwise the count varies with machine speed (15 vs 16 on CI).
    const settled = async () => {
      for (let stable = 0, last = -1; stable < 5; await new Promise(resolve => setTimeout(resolve, 10))) {
        stable = queryCounter.n === last ? stable + 1 : 0;
        last = queryCounter.n;
      }
    };
    // The workspace membership lookup is cached in Redis (60s TTL): the first request pays one SELECT and later ones
    // none, and anything that evicts or expires the key between the two measurements adds or drops that query. Drop
    // the cache before every measurement so each one starts equally cold and the counts depend only on the post count.
    const queries = async () => {
      const keys = await redis.keys('membership:*');
      if (keys.length > 0) await redis.del(...keys);
      await settled();
      const before = queryCounter.n;
      expect((await list(workspace.id, user.id, {tab})).status).toBe(200);
      await settled();
      return queryCounter.n - before;
    };
    await seed(1);
    const small = await queries();
    await seed(4);
    expect(await queries()).toBe(small);
  });

  it('the label filter narrows lists, queue cards and the timeline but not the counts', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const tagged = await make(workspace.id, ig.id, 'draft');
    await make(workspace.id, ig.id, 'draft');
    const taggedFailed = await make(workspace.id, ig.id, 'failed');
    await make(workspace.id, ig.id, 'failed');
    const taggedQueued = await make(workspace.id, ig.id, 'scheduled', {scheduleMode: 'custom', scheduledAt: days(1)});
    await make(workspace.id, ig.id, 'scheduled', {scheduleMode: 'custom', scheduledAt: days(2)});
    const tag = await label(workspace.id, 'T', [tagged.id, taggedFailed.id, taggedQueued.id]);
    const drafts = await list(workspace.id, user.id, {tab: 'drafts', labels: [tag.id]});
    expect(drafts.body.data.filters.labels).toEqual([tag.id]);
    expect(drafts.body.data.counts).toEqual({queue: 2, drafts: 2, sent: 2});
    expect(postIds(drafts.body)).toEqual([tagged.id]);
    expect(postIds((await list(workspace.id, user.id, {labels: [tag.id]})).body)).toEqual([taggedQueued.id]);
    expect(postIds((await list(workspace.id, user.id, {tab: 'sent', labels: [tag.id]})).body)).toEqual([taggedFailed.id]);
  });

  it('untagged narrows to posts without labels and unions with selected labels', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const tagged = await make(workspace.id, ig.id, 'draft');
    const otherTagged = await make(workspace.id, ig.id, 'draft');
    const untagged = await make(workspace.id, ig.id, 'draft');
    const untaggedQueued = await make(workspace.id, ig.id, 'scheduled', {scheduleMode: 'custom', scheduledAt: days(1)});
    const taggedQueued = await make(workspace.id, ig.id, 'scheduled', {scheduleMode: 'custom', scheduledAt: days(2)});
    const tag = await label(workspace.id, 'A', [tagged.id, taggedQueued.id]);
    await label(workspace.id, 'B', [otherTagged.id]);
    expect(postIds((await list(workspace.id, user.id, {tab: 'drafts', untagged: 1})).body)).toEqual([untagged.id]);
    expect([...postIds((await list(workspace.id, user.id, {tab: 'drafts', untagged: 1, labels: [tag.id]})).body)].sort()).toEqual([tagged.id, untagged.id].sort());
    expect(postIds((await list(workspace.id, user.id, {untagged: 1})).body)).toEqual([untaggedQueued.id]);
    const all = await list(workspace.id, user.id, {tab: 'drafts'});
    expect(all.body.data.filters.untagged).toBe(false);
    expect(postIds(all.body)).toHaveLength(3);
  });

  it('several labels match any of them, a blank label is ignored and several channels are an OR', async () => {
    const {workspace, user} = await setup();
    const a = await channelOf(workspace.id);
    const b = await channelOf(workspace.id);
    const c = await channelOf(workspace.id);
    const one = await make(workspace.id, a.id, 'draft');
    const two = await make(workspace.id, b.id, 'draft');
    const none = await make(workspace.id, c.id, 'draft');
    const first = await label(workspace.id, 'A', [one.id]);
    const second = await label(workspace.id, 'B', [two.id]);
    const drafts = async (query: Record<string, unknown>) => (await list(workspace.id, user.id, {tab: 'drafts', ...query})).body;
    expect([...postIds(await drafts({labels: [first.id, second.id]}))].sort()).toEqual([one.id, two.id].sort());
    expect(postIds(await drafts({labels: ['']}))).toHaveLength(3);
    expect([...postIds(await drafts({channels: [a.id, c.id]}))].sort()).toEqual([one.id, none.id].sort());
    expect((await drafts({channels: [a.id, c.id]})).data.filters.channels).toEqual([a.id, c.id]);
  });

  it('a focused post opens whatever the filters, within the channel scope on a channel page and across channels on the all-channels page', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const a = await channelOf(workspace.id);
    const b = await channelOf(workspace.id);
    const theirs = await channelOf(foreign.id);
    const onB = await make(workspace.id, b.id, 'draft');
    const orphan = await make(workspace.id, a.id, 'scheduled', {scheduledAt: days(1), socialAccountId: null});
    const stolen = await make(foreign.id, theirs.id, 'draft');
    expect((await list(workspace.id, user.id, {post: onB.id, channels: [a.id]})).body.data.openPostDetails).toMatchObject({id: onB.id, contentType: 'instagram_feed'});
    expect((await list(workspace.id, user.id, {post: onB.id}, a.id)).body.data.openPostDetails).toBeNull();
    expect((await list(workspace.id, user.id, {post: stolen.id})).body.data.openPostDetails).toBeNull();
    const legacy = await list(workspace.id, user.id, {post: orphan.id});
    expect(legacy.body.data.openPostDetails).toMatchObject({id: orphan.id, socialAccount: null});
    expect(legacy.body.data.tab).toBe('queue');
  });

  it('a channel filter from another workspace yields no posts and zero counts', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const ig = await channelOf(workspace.id);
    const theirs = await channelOf(foreign.id);
    await make(workspace.id, ig.id, 'draft');
    await make(workspace.id, ig.id, 'failed');
    await make(workspace.id, ig.id, 'scheduled', {scheduledAt: days(1)});
    const res = await list(workspace.id, user.id, {channels: [theirs.id]});
    expect(res.body.data.counts).toEqual({queue: 0, drafts: 0, sent: 0});
    expect(res.body.data.queue.days).toEqual([]);
    expect(res.body.data.posts.data).toEqual([]);
    for (const tab of ['sent', 'drafts']) expect((await list(workspace.id, user.id, {tab, channels: [theirs.id]})).body.data.posts.data).toEqual([]);
  });

  it('drafts with the same schedule are ordered newest created first', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const older = await make(workspace.id, ig.id, 'draft', {scheduledAt: null, createdAt: hours(-1)});
    const newer = await make(workspace.id, ig.id, 'draft', {scheduledAt: null, createdAt: NOW});
    const datedOlder = await make(workspace.id, ig.id, 'draft', {scheduledAt: days(1), createdAt: hours(-1)});
    const datedNewer = await make(workspace.id, ig.id, 'draft', {scheduledAt: days(1), createdAt: NOW});
    expect(postIds((await list(workspace.id, user.id, {tab: 'drafts'})).body)).toEqual([newer.id, older.id, datedNewer.id, datedOlder.id]);
  });

  it('malformed ids in the query string are ignored', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    await make(workspace.id, ig.id, 'draft');
    const res = await list(workspace.id, user.id, {channels: ['foo'], labels: ['bar'], post: 'foo'});
    expect(res.status).toBe(200);
    expect(res.body.data.filters).toEqual({channels: [], labels: [], untagged: false});
    expect(res.body.data.counts.drafts).toBe(1);
    expect((await list(workspace.id, user.id, {tab: 'drafts', post: 'foo'})).body.data.posts.data).toHaveLength(1);
  });

  it('a queue with scheduled posts lists every one of them and no slots on the all-channels page', async () => {
    const {workspace, user} = await setup();
    const a = await channelOf(workspace.id);
    const b = await channelOf(workspace.id);
    const tomorrow = await make(workspace.id, a.id, 'scheduled', {scheduleMode: 'queue', scheduledAt: new Date('2026-10-06T12:00:00Z')});
    const later = await make(workspace.id, b.id, 'scheduled', {scheduleMode: 'custom', scheduledAt: days(20)});
    const far = await make(workspace.id, a.id, 'scheduled', {scheduleMode: 'custom', scheduledAt: days(120)});
    const all = await list(workspace.id, user.id);
    expect(all.body.data.counts.queue).toBe(3);
    expect(all.body.data.queue.days).toEqual([]);
    expect(postIds(all.body)).toEqual([tomorrow.id, later.id, far.id]);
    expect(all.body.data.posts.data[1].scheduleMode).toBe('custom');
    const channel = await list(workspace.id, user.id, {}, a.id);
    expect(channel.body.data.counts.queue).toBe(2);
    expect(slotsAndPosts(channel.body).length).toBeGreaterThan(0);
    expect(postIds(channel.body)).toEqual([tomorrow.id, far.id]);
  });

  it('a channel queue always interleaves its free posting times with its scheduled posts', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const queued = await make(workspace.id, ig.id, 'scheduled', {scheduleMode: 'queue', scheduledAt: new Date('2026-10-06T12:00:00Z')});
    const custom = await make(workspace.id, ig.id, 'scheduled', {scheduleMode: 'custom', scheduledAt: new Date('2026-10-07T12:00:00Z')});
    const res = await list(workspace.id, user.id, {}, ig.id);
    expect(postIds(res.body)).toEqual([queued.id, custom.id]);
    const queue = res.body.data.queue.days;
    expect(queue[0].items).toEqual([{type: 'slot', at: '2026-10-05T12:00:00.000Z', channelId: ig.id, postId: null}]);
    expect(queue[1].items).toEqual([{type: 'post', at: '2026-10-06T12:00:00.000Z', channelId: ig.id, postId: queued.id}]);
    expect(queue[2].items).toEqual([{type: 'post', at: '2026-10-07T12:00:00.000Z', channelId: ig.id, postId: custom.id}]);
    expect(queue[3].items[0].type).toBe('slot');
  });

  it('the scheduled queue paginates by cursor with the page size', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const posts = [];
    for (const day of [30, 60, 90]) posts.push(await make(workspace.id, ig.id, 'scheduled', {scheduleMode: 'custom', scheduledAt: days(day)}));
    const first = await list(workspace.id, user.id, {limit: 2, only: 'posts,queue'});
    expect(first.body.data.queue.days).toEqual([]);
    expect(postIds(first.body)).toEqual([posts[0]!.id, posts[1]!.id]);
    const second = await list(workspace.id, user.id, {limit: 2, only: 'posts', cursor: first.body.data.posts.nextCursor});
    expect(postIds(second.body)).toEqual([posts[2]!.id]);
    expect(second.body.data.posts.nextCursor).toBeNull();
    expect((await list(workspace.id, user.id, {only: 'posts', cursor: '%%%'})).status).toBe(400);
  });

  it('an empty queue shows the posting slots only inside the window', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    await make(workspace.id, ig.id, 'draft', {scheduledAt: days(1)});
    const res = await list(workspace.id, user.id);
    expect(res.body.data.counts.queue).toBe(0);
    const items = slotsAndPosts(res.body) as Array<{type: string; at: string}>;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every(item => item.type === 'slot' && new Date(item.at).getTime() <= days(14).getTime())).toBe(true);
    const wider = (slotsAndPosts((await list(workspace.id, user.id, {queue_days: 28})).body) as Array<{at: string}>).some(item => new Date(item.at).getTime() > days(20).getTime());
    expect(wider).toBe(true);
  });

  it('the channel filter decides between posts and slots per selection', async () => {
    const {workspace, user} = await setup();
    const a = await channelOf(workspace.id);
    const b = await channelOf(workspace.id);
    const scheduled = await make(workspace.id, b.id, 'scheduled', {scheduleMode: 'custom', scheduledAt: days(40)});
    const onB = await list(workspace.id, user.id, {channels: [b.id]});
    expect(onB.body.data.counts.queue).toBe(1);
    expect(onB.body.data.queue.days).toEqual([]);
    expect(postIds(onB.body)).toEqual([scheduled.id]);
    const onA = await list(workspace.id, user.id, {channels: [a.id]});
    expect(onA.body.data.counts.queue).toBe(0);
    expect(onA.body.data.posts.data).toEqual([]);
    const items = slotsAndPosts(onA.body) as Array<{type: string; channelId: string}>;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every(item => item.type === 'slot' && item.channelId === a.id)).toBe(true);
  });

  it('a label filter without matching scheduled posts shows neither posts nor slots', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    await make(workspace.id, ig.id, 'scheduled', {scheduleMode: 'custom', scheduledAt: days(3)});
    const tag = await label(workspace.id, 'T');
    const res = await list(workspace.id, user.id, {labels: [tag.id]});
    expect(res.body.data.posts.data).toEqual([]);
    expect(res.body.data.queue.days).toEqual([]);
  });

  it('the sent tab lists imported posts by publish time and counts them', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const own = await make(workspace.id, ig.id, 'published', {publishedAt: hours(-2), publishStatus: 'published'});
    const imported = await make(workspace.id, ig.id, 'published', {origin: 'network', userId: null, publishedAt: hours(-1), publishStatus: 'published'});
    const res = await list(workspace.id, user.id, {tab: 'sent'}, ig.id);
    expect(res.body.data.counts.sent).toBe(2);
    expect(postIds(res.body)).toEqual([imported.id, own.id]);
    expect(res.body.data.posts.data[0]).toMatchObject({origin: 'network', canDelete: false, author: null});
    expect(res.body.data.posts.data[1].origin).toBe('plunk');
  });

  it('the queue carries the pending queue requests holding a slot, and the slot is no free posting time', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const slot = new Date('2026-10-06T12:00:00Z');
    const holder = await make(workspace.id, ig.id, 'pending_approval', {scheduleMode: 'queue', scheduledAt: slot});
    await make(workspace.id, ig.id, 'pending_approval', {scheduleMode: 'queue', scheduledAt: null});
    await make(workspace.id, ig.id, 'pending_approval', {scheduleMode: 'custom', scheduledAt: hours(75)});
    const res = await list(workspace.id, user.id, {}, ig.id);
    expect(res.body.data.counts.queue).toBe(0);
    expect(res.body.data.queue.pending.map((card: {id: string}) => card.id)).toEqual([holder.id]);
    expect(res.body.data.queue.pending[0]).toMatchObject({status: 'pending_approval', scheduledAt: slot.toISOString(), socialAccountId: ig.id});
    expect((slotsAndPosts(res.body) as Array<{type: string; at: string}>).filter(item => item.type === 'slot').map(item => item.at)).not.toContain(slot.toISOString());
    const tag = await label(workspace.id, 'T');
    expect((await list(workspace.id, user.id, {labels: [tag.id]}, ig.id)).body.data.queue.pending).toEqual([]);
    await label(workspace.id, 'U', [holder.id]);
    const tagged = await prisma.postLabel.findFirstOrThrow({where: {postId: holder.id}});
    expect((await list(workspace.id, user.id, {labels: [tagged.labelId]}, ig.id)).body.data.queue.pending).toHaveLength(1);
  });

  it('hasData tells a first-use tab from a filtered one without results', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const other = await channelOf(workspace.id);
    const tag = await label(workspace.id, 'T');
    const hasData = async (query: Record<string, unknown>, channelId?: string) => (await list(workspace.id, user.id, query, channelId)).body.data.hasData;
    expect(await hasData({tab: 'drafts'})).toBe(false);
    await make(workspace.id, ig.id, 'draft');
    expect(await hasData({tab: 'drafts', labels: [tag.id]})).toBe(true);
    expect(await hasData({tab: 'drafts', channels: [other.id]})).toBe(true);
    expect(await hasData({tab: 'drafts'}, other.id)).toBe(false);
    expect(await hasData({tab: 'sent'})).toBe(false);
    expect(await hasData({tab: 'queue'})).toBe(false);
  });

  it('posting times count as queue data only through hasQueueSlots', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const bare = await channelOf(workspace.id, {postingSchedule: null});
    const flags = async (query: Record<string, unknown>, channelId?: string) => {
      const {hasData, hasQueueSlots} = (await list(workspace.id, user.id, query, channelId)).body.data;
      return {hasData, hasQueueSlots};
    };
    expect(await flags({tab: 'queue'})).toEqual({hasData: false, hasQueueSlots: true});
    expect(await flags({tab: 'queue'}, ig.id)).toEqual({hasData: false, hasQueueSlots: true});
    expect(await flags({tab: 'queue'}, bare.id)).toEqual({hasData: false, hasQueueSlots: false});
    expect(await flags({tab: 'drafts'}, ig.id)).toEqual({hasData: false, hasQueueSlots: false});
  });

  it('a tab without data sends an empty list', async () => {
    const {workspace, user} = await setup();
    await channelOf(workspace.id, {postingSchedule: null});
    for (const tab of ['queue', 'drafts', 'sent']) {
      const res = await list(workspace.id, user.id, {tab});
      expect(res.body.data).toMatchObject({hasData: false, posts: {data: [], nextCursor: null}});
    }
  });

  it('cards expose only the author id and e-mail, and the group size', async () => {
    const {workspace, user} = await setup();
    const ig = await channelOf(workspace.id);
    const group = crypto.randomUUID();
    await make(workspace.id, ig.id, 'draft', {userId: user.id, postGroupId: group});
    await make(workspace.id, ig.id, 'draft', {userId: user.id, postGroupId: group});
    const card = (await list(workspace.id, user.id, {tab: 'drafts'})).body.data.posts.data[0];
    expect(card.author).toEqual({id: user.id, email: user.email});
    expect(card.groupPostsCount).toBe(2);
    expect(JSON.stringify(card)).not.toMatch(/password|accessToken|refreshToken/);
    const filter = (await list(workspace.id, user.id)).body.data.filterAccounts[0];
    expect(filter).toMatchObject({id: ig.id, hasPostingSchedule: true});
    expect(filter.postingSchedule).toBeUndefined();
  });
});
