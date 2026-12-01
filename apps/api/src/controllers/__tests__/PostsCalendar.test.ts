import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {jwt} from '../../middleware/auth.js';
import {account, buildApp, freeze, label, prisma, rawPost, setup, unfreeze} from '../../services/posts/__tests__/support';
import {emptySchedule, scheduleWithTime} from '@plunk/shared';

const queryCounter = vi.hoisted(() => ({n: 0}));
vi.mock('../../database/prisma.js', async () => {
  const {PrismaClient} = await import('@prisma/client');
  const client = new PrismaClient({log: [{emit: 'event', level: 'query'}]});
  client.$on('query', () => void queryCounter.n++);
  return {prisma: client};
});

const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const MONDAY = new Date('2026-10-05T10:00:00Z');
const SP = 'America/Sao_Paulo';

const calendar = (workspaceId: string, userId: string, query: Record<string, unknown> = {}, channelId?: string) =>
  request(app)
    .get(`/workspaces/${workspaceId}${channelId ? `/social-channels/${channelId}` : ''}/publish/calendar`)
    .query(query)
    .set('Cookie', cookie(userId));

const at = (value: string) => new Date(`${value.replace(' ', 'T')}:00Z`);
const post = (workspaceId: string, accountId: string, scheduledAt: string | null, content: string, status = 'scheduled', extra: Record<string, unknown> = {}) =>
  rawPost(workspaceId, accountId, {status, content, scheduledAt: scheduledAt ? at(scheduledAt) : null, ...extra});
const contents = (days: Record<string, Array<{content?: string | null}>>) => Object.values(days).flat().map(card => card.content).sort();

beforeEach(() => freeze(MONDAY));
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/Posts/CalendarPageTest.php (the Inertia props become the JSON `data`).
describe('GET publish/calendar', () => {
  it('buckets posts into days of the display time zone', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    await post(workspace.id, ig.id, '2026-10-07 01:30', 'Late evening in Sao Paulo');
    const res = await calendar(workspace.id, user.id, {tz: SP});
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({displayTimezone: SP, currentWeekStart: '2026-10-05', view: 'week'});
    expect(res.body.data.posts['2026-10-06']).toHaveLength(1);
    expect(res.body.data.posts['2026-10-07']).toBeUndefined();
  });

  it('a week that starts on Sunday moves the week boundaries', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    await post(workspace.id, ig.id, '2026-10-04 15:00', 'Sunday noon in Sao Paulo');
    await post(workspace.id, ig.id, '2026-10-11 15:00', 'Next Sunday');
    const res = await calendar(workspace.id, user.id, {tz: SP, week_starts_on: 'sunday'});
    expect(res.body.data.currentWeekStart).toBe('2026-10-04');
    expect(res.body.data.posts['2026-10-04']).toHaveLength(1);
    expect(res.body.data.posts['2026-10-11']).toBeUndefined();
  });

  it('a month grid that starts on Sunday reaches back to the Sunday before the first', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    await post(workspace.id, ig.id, '2026-09-27 15:00', 'Sunday before October');
    const sunday = await calendar(workspace.id, user.id, {view: 'month', tz: SP, week_starts_on: 'sunday'});
    expect(sunday.body.data.currentMonth).toBe('2026-10-01');
    expect(sunday.body.data.posts['2026-09-27']).toHaveLength(1);
    const monday = await calendar(workspace.id, user.id, {view: 'month', tz: SP, week_starts_on: 'monday'});
    expect(monday.body.data.posts['2026-09-27']).toBeUndefined();
  });

  it('the tz query re-buckets the calendar and moves the range boundaries', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    await post(workspace.id, ig.id, '2026-10-07 01:30', 'Crosses midnight');
    await post(workspace.id, ig.id, '2026-10-05 02:00', 'Sunday night in Sao Paulo');
    const sp = await calendar(workspace.id, user.id, {tz: SP});
    expect(sp.body.data.posts['2026-10-04']).toBeUndefined();
    expect(sp.body.data.posts['2026-10-05']).toBeUndefined();
    const tokyo = await calendar(workspace.id, user.id, {tz: 'Asia/Tokyo'});
    expect(tokyo.body.data.displayTimezone).toBe('Asia/Tokyo');
    expect(tokyo.body.data.posts['2026-10-05']).toHaveLength(1);
    expect(tokyo.body.data.posts['2026-10-05'][0].content).toBe('Sunday night in Sao Paulo');
    expect(tokyo.body.data.posts['2026-10-07']).toHaveLength(1);
  });

  it('a legacy tz alias shows its canonical zone and an unknown tz falls back', async () => {
    const {workspace, user} = await setup();
    expect((await calendar(workspace.id, user.id, {view: 'month', tz: 'Canada/East-Saskatchewan'})).body.data.displayTimezone).toBe('America/Regina');
    const unknown = await calendar(workspace.id, user.id, {view: 'month', tz: 'Mars/Olympus'});
    expect(unknown.body.data).toMatchObject({displayTimezone: 'UTC', currentMonth: '2026-10-01'});
    const list = await request(app).get(`/workspaces/${workspace.id}/publish/calendar?tz=Asia/Tokyo&tz=UTC`).set('Cookie', cookie(user.id));
    expect(list.body.data.displayTimezone).toBe('UTC');
  });

  it('the three days view starts on the requested day and covers three days of the display time zone', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    await post(workspace.id, ig.id, '2026-10-08 15:00', 'First day');
    await post(workspace.id, ig.id, '2026-10-11 02:30', 'Still the third day in Sao Paulo');
    await post(workspace.id, ig.id, '2026-10-11 03:30', 'Fourth day in Sao Paulo');
    await post(workspace.id, ig.id, '2026-10-07 15:00', 'Day before');
    const res = await calendar(workspace.id, user.id, {view: 'days', day: '2026-10-08', tz: SP});
    expect(res.body.data).toMatchObject({view: 'days', currentDay: '2026-10-08'});
    expect(res.body.data.posts['2026-10-08']).toHaveLength(1);
    expect(res.body.data.posts['2026-10-10']).toHaveLength(1);
    expect(res.body.data.posts['2026-10-07']).toBeUndefined();
    expect(res.body.data.posts['2026-10-11']).toBeUndefined();
    const channel = await calendar(workspace.id, user.id, {view: 'days'}, ig.id);
    expect(channel.body.data).toMatchObject({view: 'days', currentDay: '2026-10-05'});
  });

  it('the day view no longer exists', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    expect((await calendar(workspace.id, user.id, {view: 'day'})).status).toBe(404);
    expect((await calendar(workspace.id, user.id, {view: 'day'}, ig.id)).status).toBe(404);
  });

  it('calendar posts carry the timeline card fields', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id, {postingSchedule: null});
    const tagged = await post(workspace.id, ig.id, '2026-10-06 15:00', 'Card fields', 'scheduled', {userId: user.id});
    const tag = await label(workspace.id, 'Launch', [tagged.id]);
    await post(workspace.id, ig.id, '2026-10-05 08:00', 'Sent card', 'published', {publishedAt: at('2026-10-05 08:00')});
    const res = await calendar(workspace.id, user.id);
    const card = res.body.data.posts['2026-10-06'][0];
    expect(card).toMatchObject({type: 'post', content: 'Card fields', labels: [{id: tag.id, name: 'Launch'}], canDelete: true, author: {id: user.id, email: user.email}, calendarAt: '2026-10-06T15:00:00.000Z', groupPostsCount: 1});
    expect(card.socialAccount).toMatchObject({id: ig.id, hasPostingSchedule: false});
    expect(res.body.data.posts['2026-10-05'][0]).toMatchObject({content: 'Sent card', canDelete: false});
  });

  it('cards expose only the author id and e-mail and never channel credentials (PostCardPrivacyTest)', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    await post(workspace.id, ig.id, '2026-10-06 15:00', 'Private', 'scheduled', {userId: user.id});
    const card = (await calendar(workspace.id, user.id)).body.data.posts['2026-10-06'][0];
    expect(Object.keys(card.author).sort()).toEqual(['email', 'id']);
    expect(Object.keys(card.socialAccount).sort()).toEqual(['avatarUrl', 'displayName', 'hasPostingSchedule', 'id', 'platform', 'status', 'timezone', 'username']);
    expect(JSON.stringify(card)).not.toMatch(/accessToken|refreshToken|password|postingSchedule/);
  });

  it('filters by channels and ignores ids that are not uuids', async () => {
    const {workspace, user} = await setup();
    const a = await account(workspace.id);
    const b = await account(workspace.id);
    await post(workspace.id, a.id, '2026-10-06 15:00', 'A post');
    await post(workspace.id, b.id, '2026-10-06 16:00', 'B post');
    const res = await calendar(workspace.id, user.id, {channels: [b.id, 'nope']});
    expect(res.body.data).toMatchObject({scope: 'all'});
    expect(res.body.data.filters.channels).toEqual([b.id]);
    expect(res.body.data.filterAccounts).toHaveLength(2);
    expect(res.body.data.posts['2026-10-06']).toHaveLength(1);
    expect(res.body.data.posts['2026-10-06'][0]).toMatchObject({content: 'B post', socialAccountId: b.id});
  });

  it('filters by labels, and untagged unions with them', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const tagged = await post(workspace.id, ig.id, '2026-10-06 15:00', 'Tagged');
    await post(workspace.id, ig.id, '2026-10-06 16:00', 'Untagged');
    const other = await post(workspace.id, ig.id, '2026-10-06 17:00', 'Other');
    const tag = await label(workspace.id, 'A', [tagged.id]);
    await label(workspace.id, 'B', [other.id]);
    const res = await calendar(workspace.id, user.id, {labels: [tag.id]});
    expect(res.body.data.filters.labels).toEqual([tag.id]);
    expect(res.body.data.labels).toHaveLength(2);
    expect(contents(res.body.data.posts)).toEqual(['Tagged']);
    expect(contents((await calendar(workspace.id, user.id, {untagged: '1'})).body.data.posts)).toEqual(['Untagged']);
    expect(contents((await calendar(workspace.id, user.id, {untagged: '1', labels: tag.id})).body.data.posts)).toEqual(['Tagged', 'Untagged']);
  });

  it('the channel calendar shows only that channel and its header', async () => {
    const {workspace, user} = await setup();
    const a = await account(workspace.id, {postingGoal: 5});
    const b = await account(workspace.id);
    await post(workspace.id, a.id, '2026-10-06 15:00', 'A post');
    await post(workspace.id, b.id, '2026-10-06 16:00', 'B post');
    const res = await calendar(workspace.id, user.id, {view: 'month', channels: [b.id]}, a.id);
    expect(res.body.data).toMatchObject({scope: 'channel', view: 'month', channel: {id: a.id, postingGoal: 5, hasGrid: true, sentThisWeek: 0, scheduledThisWeek: 1}});
    expect(res.body.data.filters.channels).toEqual([]);
    expect(res.body.data.filterAccounts).toEqual([]);
    expect(contents(res.body.data.posts)).toEqual(['A post']);
  });

  it('the channel calendar of another workspace is not found', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const theirs = await account(foreign.id);
    expect((await calendar(workspace.id, user.id, {}, theirs.id)).status).toBe(404);
  });

  it('a user outside the workspace is refused', async () => {
    const {workspace} = await setup();
    const {user: stranger} = await setup();
    expect((await calendar(workspace.id, stranger.id)).status).toBe(404);
    expect((await request(app).get(`/workspaces/${workspace.id}/publish/calendar`)).status).toBe(401);
  });

  it('the status filter narrows the calendar to drafts, scheduled or sent posts', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    await post(workspace.id, ig.id, '2026-10-06 15:00', 'Scheduled post');
    await post(workspace.id, ig.id, '2026-10-06 16:00', 'Dated draft', 'draft');
    await post(workspace.id, ig.id, '2026-10-05 09:00', 'Published post', 'published', {publishedAt: at('2026-10-05 09:00')});
    await post(workspace.id, ig.id, '2026-10-05 09:45', 'Failed post', 'failed');
    await post(workspace.id, ig.id, '2026-10-05 09:55', 'Publishing post', 'publishing');
    const flat = async (status?: string) => contents((await calendar(workspace.id, user.id, status ? {status} : {})).body.data.posts);
    expect(await flat()).toHaveLength(5);
    expect(await flat('drafts')).toEqual(['Dated draft']);
    expect(await flat('scheduled')).toEqual(['Publishing post', 'Scheduled post']);
    expect(await flat('sent')).toEqual(['Failed post', 'Published post']);
    expect(await flat('bogus')).toHaveLength(5);
    expect((await calendar(workspace.id, user.id, {status: 'sent'})).body.data.filters.status).toBe('sent');
    expect((await calendar(workspace.id, user.id, {status: 'bogus'})).body.data.filters.status).toBe('all');
  });

  it('undated drafts load only when the panel is open and follow the scope and labels', async () => {
    const {workspace, user} = await setup();
    const a = await account(workspace.id);
    const b = await account(workspace.id);
    const first = await post(workspace.id, a.id, null, 'A undated', 'draft', {createdAt: at('2026-10-01 10:00')});
    await post(workspace.id, a.id, null, 'A undated 2', 'draft', {createdAt: at('2026-10-01 11:00')});
    await post(workspace.id, b.id, null, 'B undated', 'draft', {createdAt: at('2026-10-01 12:00')});
    await post(workspace.id, a.id, '2026-10-06 15:00', 'Dated draft', 'draft');
    await post(workspace.id, a.id, '2026-10-06 16:00', 'Scheduled post');
    const tag = await label(workspace.id, 'T', [first.id]);
    const month = (await calendar(workspace.id, user.id, {view: 'month'})).body.data;
    expect(month.undatedDrafts).toBeUndefined();
    expect(contents(month.posts)).toEqual(['Dated draft', 'Scheduled post']);
    const undated = async (query: Record<string, unknown>, channelId?: string) =>
      (await calendar(workspace.id, user.id, {...query, undated: 1}, channelId)).body.data.undatedDrafts.data.map((card: {content: string}) => card.content);
    expect(await undated({view: 'month'})).toEqual(['B undated', 'A undated 2', 'A undated']);
    expect(await undated({channels: [b.id]})).toEqual(['B undated']);
    expect(await undated({labels: [tag.id]})).toEqual(['A undated']);
    expect(await undated({view: 'month'}, a.id)).toEqual(['A undated 2', 'A undated']);
  });

  it('undated drafts are paginated by cursor', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    for (const hour of [10, 11, 12]) await post(workspace.id, ig.id, null, `Undated ${hour}`, 'draft', {createdAt: at(`2026-10-01 ${hour}:00`)});
    const first = (await calendar(workspace.id, user.id, {undated: 1, limit: 2})).body.data.undatedDrafts;
    expect(first.data.map((card: {content: string}) => card.content)).toEqual(['Undated 12', 'Undated 11']);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = (await calendar(workspace.id, user.id, {undated: 1, limit: 2, undated_cursor: first.nextCursor})).body.data.undatedDrafts;
    expect(second.data.map((card: {content: string}) => card.content)).toEqual(['Undated 10']);
    expect(second.nextCursor).toBeNull();
    expect((await calendar(workspace.id, user.id, {undated: 1, undated_cursor: 'garbage'})).status).toBe(400);
  });

  it('posting slots past the queue window still show, marked as not taking a queued post', async () => {
    const {workspace, user} = await setup();
    let schedule = emptySchedule();
    for (const day of [0, 1, 2, 3, 4, 5, 6]) schedule = scheduleWithTime(schedule, day, '09:00');
    await account(workspace.id, {postingSchedule: schedule as never});
    const res = await calendar(workspace.id, user.id, {view: 'month', month: '2027-01-01', slots: 1, tz: 'UTC'});
    expect(res.body.data.slots['2027-01-03'][0].queueable).toBe(true);
    expect(res.body.data.slots['2027-01-04'][0].queueable).toBe(false);
    expect(res.body.data.slots['2027-01-31'][0].queueable).toBe(false);
  });

  it('posting slots load only when enabled, cover the visible range and follow the display time zone', async () => {
    const {workspace, user} = await setup();
    let schedule = emptySchedule();
    for (const [day, time] of [[1, '06:00'], [1, '09:00'], [2, '09:00'], [3, '23:30']] as const) schedule = scheduleWithTime(schedule, day, time);
    const ig = await account(workspace.id, {timezone: SP, postingSchedule: schedule as never});
    const other = await account(workspace.id, {postingSchedule: null});
    await post(workspace.id, ig.id, '2026-10-06 12:00', 'Queued post', 'scheduled', {scheduleMode: 'queue'});
    expect((await calendar(workspace.id, user.id, {tz: SP})).body.data.slots).toBeUndefined();
    const slots = (await calendar(workspace.id, user.id, {tz: SP, slots: 1})).body.data.slots;
    expect(slots).toEqual({
      '2026-10-05': [{at: '2026-10-05T12:00:00.000Z', channelId: ig.id, queueable: true}],
      '2026-10-07': [{at: '2026-10-08T02:30:00.000Z', channelId: ig.id, queueable: true}],
    });
    const utc = (await calendar(workspace.id, user.id, {tz: 'UTC', slots: 1})).body.data.slots;
    expect(Object.keys(utc)).toEqual(['2026-10-05', '2026-10-08']);
    const nextWeek = (await calendar(workspace.id, user.id, {tz: SP, slots: 1, week: '2026-10-12'})).body.data.slots;
    expect(nextWeek['2026-10-12']).toHaveLength(2);
    expect(nextWeek['2026-10-13']).toHaveLength(1);
    expect(nextWeek['2026-10-14']).toHaveLength(1);
    expect((await calendar(workspace.id, user.id, {tz: SP, slots: 1, week: '2026-09-28'})).body.data.slots).toEqual({});
    expect((await calendar(workspace.id, user.id, {tz: SP, slots: 1, channels: [other.id]})).body.data.slots).toEqual({});
    expect((await calendar(workspace.id, user.id, {tz: SP, slots: 1, status: 'sent'})).body.data.slots).toEqual({});
    const channel = (await calendar(workspace.id, user.id, {tz: SP, slots: 1, view: 'month'}, ig.id)).body.data.slots;
    expect(channel['2026-10-05']).toHaveLength(1);
    expect(channel['2026-10-06']).toBeUndefined();
  });

  it('shows no free posting time when a label filter is on (queue slots only without a label filter)', async () => {
    const {workspace, user} = await setup();
    await account(workspace.id);
    const tag = await label(workspace.id, 'T');
    expect(Object.keys((await calendar(workspace.id, user.id, {slots: 1})).body.data.slots).length).toBeGreaterThan(0);
    expect((await calendar(workspace.id, user.id, {slots: 1, labels: tag.id})).body.data.slots).toEqual({});
    expect((await calendar(workspace.id, user.id, {slots: 1, untagged: 1})).body.data.slots).toEqual({});
  });

  it('an imported post sits on the day it was published', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const imported = await post(workspace.id, ig.id, null, 'Imported', 'published', {origin: 'network', publishedAt: at('2026-10-07 14:20')});
    const res = await calendar(workspace.id, user.id);
    expect(res.body.data.posts['2026-10-07']).toHaveLength(1);
    expect(res.body.data.posts['2026-10-07'][0]).toMatchObject({id: imported.id, calendarAt: '2026-10-07T14:20:00.000Z', origin: 'network'});
  });

  it('a sent post is placed by its publish time and a scheduled one by its schedule', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const sent = await post(workspace.id, ig.id, '2026-10-06 12:00', 'Sent late', 'published', {publishedAt: at('2026-10-08 09:00')});
    const planned = await post(workspace.id, ig.id, '2026-10-09 15:00', 'Planned');
    const res = await calendar(workspace.id, user.id);
    expect(res.body.data.posts['2026-10-06']).toBeUndefined();
    expect(res.body.data.posts['2026-10-08'][0].id).toBe(sent.id);
    expect(res.body.data.posts['2026-10-09'][0]).toMatchObject({id: planned.id, calendarAt: '2026-10-09T15:00:00.000Z'});
  });

  it('never shows another workspace posts, channels or labels', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const theirs = await account(foreign.id);
    await post(foreign.id, theirs.id, '2026-10-06 15:00', 'Theirs');
    await label(foreign.id, 'Theirs');
    const res = await calendar(workspace.id, user.id, {channels: [theirs.id], slots: 1});
    expect(res.body.data.posts).toEqual({});
    expect(res.body.data.labels).toEqual([]);
    expect(res.body.data.filterAccounts).toEqual([]);
  });

  it('keeps the number of queries flat as posts grow (calendar query count does not grow with the posts)', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const counted = async (): Promise<number> => {
      const before = queryCounter.n;
      await calendar(workspace.id, user.id);
      return queryCounter.n - before;
    };
    for (let i = 0; i < 2; i++) await post(workspace.id, ig.id, `2026-10-06 1${i}:00`, `Few ${i}`, 'scheduled', {postGroupId: crypto.randomUUID()});
    await counted();
    const few = await counted();
    for (let i = 0; i < 12; i++) await post(workspace.id, ig.id, `2026-10-07 1${i % 10}:00`, `Many ${i}`, 'scheduled', {postGroupId: crypto.randomUUID()});
    expect(await counted()).toBe(few);
  });
});

describe('GET publish/calendar with e-mail campaigns (decision D8: read-only cards, no TryPost equivalent)', () => {
  const campaign = (workspaceId: string, data: Record<string, unknown>) =>
    prisma.campaign.create({data: {workspaceId, name: 'Newsletter', subject: 'Hello', body: '<p>x</p>', from: 'a@b.co', ...data} as never});

  it('lists scheduled and sent campaigns on their day with a type marker', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    await post(workspace.id, ig.id, '2026-10-06 15:00', 'A post');
    const scheduled = await campaign(workspace.id, {status: 'SCHEDULED', scheduledFor: at('2026-10-06 12:00')});
    const sent = await campaign(workspace.id, {status: 'SENT', scheduledFor: at('2026-10-01 12:00'), sentAt: at('2026-10-07 09:00')});
    await campaign(workspace.id, {status: 'CANCELLED', scheduledFor: at('2026-10-06 13:00')});
    await campaign(workspace.id, {status: 'SCHEDULED', scheduledFor: at('2026-10-06 14:00'), archived: true});
    await campaign(workspace.id, {status: 'DRAFT'});
    const res = await calendar(workspace.id, user.id);
    const day = res.body.data.posts['2026-10-06'];
    expect(day.map((card: {type: string}) => card.type)).toEqual(['campaign', 'post']);
    expect(day[0]).toMatchObject({id: scheduled.id, status: 'SCHEDULED', name: 'Newsletter', calendarAt: '2026-10-06T12:00:00.000Z'});
    expect(res.body.data.posts['2026-10-07'][0]).toMatchObject({id: sent.id, type: 'campaign', status: 'SENT', calendarAt: '2026-10-07T09:00:00.000Z'});
    expect(Object.values(res.body.data.posts).flat()).toHaveLength(3);
  });

  it('the type filter and the status filter narrow campaigns; a channel or label filter leaves them out', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    await post(workspace.id, ig.id, '2026-10-06 15:00', 'A post');
    await campaign(workspace.id, {status: 'SCHEDULED', scheduledFor: at('2026-10-06 12:00')});
    await campaign(workspace.id, {status: 'SENT', sentAt: at('2026-10-07 09:00')});
    const types = async (query: Record<string, unknown>, channelId?: string) => Object.values((await calendar(workspace.id, user.id, query, channelId)).body.data.posts).flat().map(card => (card as {type: string}).type).sort();
    expect(await types({type: 'post'})).toEqual(['post']);
    expect(await types({type: 'campaign'})).toEqual(['campaign', 'campaign']);
    expect(await types({status: 'sent'})).toEqual(['campaign']);
    expect(await types({status: 'scheduled'})).toEqual(['campaign', 'post']);
    expect(await types({status: 'drafts'})).toEqual([]);
    expect(await types({channels: ig.id})).toEqual(['post']);
    expect(await types({}, ig.id)).toEqual(['post']);
    expect(await types({untagged: 1})).toEqual(['post']);
    expect((await calendar(workspace.id, user.id, {type: 'campaign', slots: 1})).body.data.slots).toEqual({});
  });
});
