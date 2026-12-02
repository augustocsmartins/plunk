import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {account, dailySchedule, freeze, NOW, prisma, queuePost, rawPost, resetStorage, setup, slotsFrom, unfreeze} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {buildQueueTimeline, listFreeQueueSlots} = await import('../QueueTimeline.js');
const schedule = dailySchedule();
const until = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

beforeEach(() => {
  resetStorage();
  freeze();
});
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/Posts/BuildQueueTimelineTest.php and ListFreeQueueSlots.
describe('QueueTimeline', () => {
  it('an empty channel shows its slots grouped by day', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
    const days = await buildQueueTimeline(workspace.id, [ig.id], 'UTC', until(2));
    expect(days.map(day => day.date)).toEqual(['2030-03-10', '2030-03-11', '2030-03-12']);
    expect(days[0]!.items).toEqual([{type: 'slot', at: '2030-03-10T15:00:00.000Z', channelId: ig.id, postId: null}]);
    expect(days[1]!.items.map(item => item.at)).toEqual(['2030-03-11T09:00:00.000Z', '2030-03-11T15:00:00.000Z']);
  });

  it('a queued post replaces the slot it occupies', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const post = await queuePost(workspace.id, user.id, ig.id);
    const days = await buildQueueTimeline(workspace.id, [ig.id], 'UTC', until(1));
    expect(days[0]!.items[0]).toEqual({type: 'post', at: '2030-03-10T15:00:00.000Z', channelId: ig.id, postId: post.id});
    expect(days.flatMap(day => day.items).filter(item => item.at === '2030-03-10T15:00:00.000Z')).toHaveLength(1);
  });

  it('a custom post on a slot instant occupies that slot; one off the grid keeps its time and both slots remain', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const slots = slotsFrom(schedule, 3);
    await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: slots[0]});
    const off = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'queue', scheduledAt: new Date(slots[1]!.getTime() + 5 * 60_000)});
    const items = (await buildQueueTimeline(workspace.id, [ig.id], 'UTC', until(2))).flatMap(day => day.items);
    expect(items.filter(item => item.type === 'slot').map(item => item.at)).toContain(slots[1]!.toISOString());
    expect(items.find(item => item.postId === off.id)!.at).toBe(new Date(slots[1]!.getTime() + 5 * 60_000).toISOString());
    expect(items.some(item => item.type === 'slot' && item.at === slots[0]!.toISOString())).toBe(false);
    void user;
  });

  it('days are grouped in the display time zone', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id, {postingSchedule: dailySchedule(['23:30'])});
    const [utc] = await buildQueueTimeline(workspace.id, [ig.id], 'UTC', until(1));
    const [tokyo] = await buildQueueTimeline(workspace.id, [ig.id], 'Asia/Tokyo', until(1));
    expect(utc!.date).toBe('2030-03-10');
    expect(tokyo!.date).toBe('2030-03-11');
  });

  it('a channel without a schedule shows posts and no slots', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id, {postingSchedule: null});
    const post = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: until(1)});
    const items = (await buildQueueTimeline(workspace.id, [ig.id], 'UTC', until(3))).flatMap(day => day.items);
    expect(items).toEqual([{type: 'post', at: until(1).toISOString(), channelId: ig.id, postId: post.id}]);
  });

  it('a label filter returns only labelled posts and no slots', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const label = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'l', color: '#000000'}});
    const tagged = await queuePost(workspace.id, user.id, ig.id);
    const plain = await queuePost(workspace.id, user.id, ig.id);
    await prisma.postLabel.create({data: {postId: tagged.id, labelId: label.id}});
    const items = (await buildQueueTimeline(workspace.id, [ig.id], 'UTC', until(2), {labelIds: [label.id]})).flatMap(day => day.items);
    expect(items.map(item => item.postId)).toEqual([tagged.id]);
    const untagged = (await buildQueueTimeline(workspace.id, [ig.id], 'UTC', until(2), {untagged: true})).flatMap(day => day.items);
    expect(untagged.map(item => item.postId)).toEqual([plain.id]);
  });

  it('drafts and published posts never appear, nor do other channels, other workspaces or posts after until', async () => {
    const {workspace} = await setup();
    const [ig, other] = [await account(workspace.id, {postingSchedule: null}), await account(workspace.id, {postingSchedule: null})];
    const foreign = await setup();
    const foreignChannel = await account(foreign.workspace.id, {postingSchedule: null});
    const at = until(1);
    await rawPost(workspace.id, ig.id, {status: 'draft', scheduledAt: at});
    await rawPost(workspace.id, ig.id, {status: 'published', scheduledAt: at});
    await rawPost(workspace.id, other.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: at});
    await rawPost(foreign.workspace.id, foreignChannel.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: at});
    await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduleMode: 'custom', scheduledAt: until(10)});
    expect(await buildQueueTimeline(workspace.id, [ig.id, foreignChannel.id], 'UTC', until(3))).toEqual([]);
  });

  it('lists the next free slots, skipping held ones, stopping at the horizon and following the channel time zone', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id, {timezone: 'Asia/Tokyo', postingSchedule: dailySchedule(['09:00'])});
    const held = await queuePost(workspace.id, user.id, ig.id);
    const free = await listFreeQueueSlots(workspace.id, ig.id);
    expect(free).toHaveLength(30);
    expect(free.map(slot => slot.getTime())).not.toContain(held.scheduledAt!.getTime());
    expect(free[0]!.toISOString()).toBe('2030-03-12T00:00:00.000Z');
    const hourly = await account(workspace.id, {postingSchedule: dailySchedule(['06:00', '12:00', '18:00', '23:00'])});
    expect((await listFreeQueueSlots(workspace.id, hourly.id)).length).toBeLessThanOrEqual(30);
    const sparse = await account(workspace.id, {postingSchedule: dailySchedule([]).map(day => (day.day === 1 ? {...day, times: ['10:00']} : day)) as never});
    const slots = await listFreeQueueSlots(workspace.id, sparse.id);
    expect(slots.length).toBeLessThanOrEqual(13);
    expect(slots.at(-1)!.getTime()).toBeLessThanOrEqual(NOW.getTime() + 90 * 86_400_000);
  });
});
