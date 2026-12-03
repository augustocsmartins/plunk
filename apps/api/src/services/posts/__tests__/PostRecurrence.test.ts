import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {approvalScene, fresh, mailbox, refused} from './approvalSupport';
import {account, freeze, NOW, prisma, rawPost, resetStorage, schedulePost, storage, unfreeze} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {setPublishDispatcher} = await import('../PublishDispatch.js');
const {setPostRecurrence, scheduleNextOccurrence} = await import('../PostRecurrence.js');
const {finalizePublication} = await import('../../publishing/PublicationState.js');
const {updatePost} = await import('../UpdatePost.js');
const {approvePost} = await import('../Approvals.js');
const {deletePost} = await import('../DeletePost.js');
const {toPostDto} = await import('../PostDto.js');

const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const days = (n: number) => hours(n * 24);
const rule = (interval = 1, frequency = 'day', times = 3) => ({interval, frequency, times});
const codes = (error: {errors?: Array<{code: string}>} | null) => (error?.errors ?? []).map(item => item.code);

beforeEach(() => {
  resetStorage();
  freeze();
  setPublishDispatcher(() => undefined);
  mailbox();
});
afterEach(unfreeze);

/** Settles a post the way the publisher does, then returns the posts of its channel other than itself, oldest first. */
async function settle(postId: string, outcome: 'published' | 'failed' = 'published') {
  await prisma.post.update({where: {id: postId}, data: {status: 'publishing', publishStatus: outcome, ...(outcome === 'published' ? {platformPostId: 'p1'} : {})}});
  await finalizePublication(postId);
}
const others = async (accountId: string, exceptId: string) => prisma.post.findMany({where: {socialAccountId: accountId, id: {not: exceptId}}, orderBy: {scheduledAt: 'asc'}});

// Ported from TryPost: tests/Feature/Posts/PostRecurrenceTest.php (Discord, a network outside the design, is left out).
describe('setting a recurrence', () => {
  it('a scheduled post can be made recurring', async () => {
    const {workspace, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: days(2).toISOString()});
    const updated = toPostDto(await setPostRecurrence(workspace.id, post.id, publisher.id, rule(2, 'week', 5)));
    expect(updated.recurrence).toEqual({interval: 2, frequency: 'week', remaining: 5, originAt: null, anchorAt: null});
  });

  it('a recurrence can be changed and stopped', async () => {
    const {workspace, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: days(2).toISOString()});
    await setPostRecurrence(workspace.id, post.id, publisher.id, rule());
    expect(toPostDto(await setPostRecurrence(workspace.id, post.id, publisher.id, rule(3, 'month', 7))).recurrence).toMatchObject({interval: 3, frequency: 'month', remaining: 7});
    expect(toPostDto(await setPostRecurrence(workspace.id, post.id, publisher.id, null)).recurrence).toBeNull();
  });

  it('the recurrence rule is validated', async () => {
    const {workspace, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: days(2).toISOString()});
    expect((await refused(setPostRecurrence(workspace.id, post.id, publisher.id, {}))) ?.errors?.map(item => item.field)).toEqual(['interval', 'frequency', 'times']);
    for (const bad of [rule(0), rule(366), rule(1, 'hour'), rule(1, 'day', 0), rule(1, 'day', 101), {...rule(), interval: 1.5}]) {
      expect(await refused(setPostRecurrence(workspace.id, post.id, publisher.id, bad)), JSON.stringify(bad)).toMatchObject({code: 422});
    }
    expect((await fresh(post.id)).recurrenceFrequency).toBeNull();
  });

  it('only scheduled posts can recur', async () => {
    const {workspace, publisher, ig} = await approvalScene();
    const draft = await schedulePost(workspace.id, publisher.id, ig.id, {status: 'draft'});
    const error = await refused(setPostRecurrence(workspace.id, draft.id, publisher.id, rule()));
    expect(error).toMatchObject({code: 422});
    expect(error?.errors?.[0]).toMatchObject({field: 'post', message: 'Only scheduled posts can repeat.'});
  });

  it('the last occurrence must stay before 2038', async () => {
    const {workspace, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: '2037-12-01T10:00:00Z'});
    expect(codes(await refused(setPostRecurrence(workspace.id, post.id, publisher.id, rule(1, 'month', 2))))).toEqual(['posts.recurrence.errors.too_far']);
    expect(toPostDto(await setPostRecurrence(workspace.id, post.id, publisher.id, rule(1, 'day', 30))).recurrence?.remaining).toBe(30);
  });

  it('a member who needs approval cannot change a recurrence', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: days(2).toISOString()});
    expect(await refused(setPostRecurrence(workspace.id, post.id, requester.id, rule()))).toMatchObject({code: 403});
  });

  it('a member who needs approval can stop a recurrence', async () => {
    const {workspace, requester, publisher, ig} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: days(2).toISOString()});
    await setPostRecurrence(workspace.id, post.id, publisher.id, rule());
    expect(toPostDto(await setPostRecurrence(workspace.id, post.id, requester.id, null)).recurrence).toBeNull();
  });

  it('a user outside the workspace cannot change or stop a recurrence', async () => {
    const {workspace, publisher, ig} = await approvalScene();
    const stranger = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: days(2).toISOString()});
    await setPostRecurrence(workspace.id, post.id, publisher.id, rule());
    expect(await refused(setPostRecurrence(workspace.id, post.id, stranger.publisher.id, rule()))).toMatchObject({code: 403});
    expect(await refused(setPostRecurrence(workspace.id, post.id, stranger.publisher.id, null))).toMatchObject({code: 403});
    expect((await fresh(post.id)).recurrenceFrequency).toBe('day');
  });

  it('a post of another workspace is not found', async () => {
    const {workspace, publisher, ig} = await approvalScene();
    const other = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: days(2).toISOString()});
    expect(await refused(setPostRecurrence(other.workspace.id, post.id, other.publisher.id, rule()))).toMatchObject({code: 404});
  });

  it('the 2038 ceiling is checked in the channel time zone', async () => {
    const {workspace, publisher} = await approvalScene();
    const utc = await account(workspace.id, {username: 'utc', platformUserId: 'ig-utc', timezone: 'UTC'});
    const samoa = await account(workspace.id, {username: 'samoa', platformUserId: 'ig-samoa', timezone: 'Pacific/Pago_Pago'});
    const at = '2037-12-01T08:00:00Z';
    const inUtc = await schedulePost(workspace.id, publisher.id, utc.id, {scheduled_at: at});
    const inSamoa = await schedulePost(workspace.id, publisher.id, samoa.id, {scheduled_at: at});
    expect(await refused(setPostRecurrence(workspace.id, inUtc.id, publisher.id, rule(1, 'month', 1)))).toMatchObject({code: 422});
    expect(toPostDto(await setPostRecurrence(workspace.id, inSamoa.id, publisher.id, rule(1, 'month', 1))).recurrence).not.toBeNull();
  });
});

describe('the next occurrence', () => {
  async function recurring(options: {at?: Date; timezone?: string; interval?: number; frequency?: string; times?: number; author?: 'publisher' | 'owner'} = {}) {
    const scene = await approvalScene();
    const channel = options.timezone ? await account(scene.workspace.id, {username: 'tz', platformUserId: `ig-${options.timezone}`, timezone: options.timezone}) : scene.ig;
    const author = options.author === 'owner' ? scene.owner : scene.publisher;
    const post = await schedulePost(scene.workspace.id, author.id, channel.id, {scheduled_at: (options.at ?? days(2)).toISOString()});
    await setPostRecurrence(scene.workspace.id, post.id, author.id, rule(options.interval ?? 1, options.frequency ?? 'day', options.times ?? 3));
    return {...scene, channel, post, author};
  }

  it('publishing a recurring post schedules exactly one next occurrence', async () => {
    const {channel, post, workspace, author} = await recurring();
    await settle(post.id);
    const [next, ...rest] = await others(channel.id, post.id);
    expect(rest).toEqual([]);
    expect(next).toMatchObject({status: 'scheduled', scheduleMode: 'custom', scheduledAt: days(3), recurrenceRemaining: 2, recurrenceInterval: 1, recurrenceFrequency: 'day', recurrenceOriginAt: days(2), userId: author.id, workspaceId: workspace.id});
    expect(next!.postGroupId).not.toBe(post.postGroupId);
    expect((await fresh(post.id)).recurrenceFrequency).toBeNull();
    expect((await fresh(post.id)).status).toBe('published');
  });

  it('the interval multiplies the step', async () => {
    const {channel, post} = await recurring({interval: 3, frequency: 'week'});
    await settle(post.id);
    expect((await others(channel.id, post.id))[0]!.scheduledAt).toEqual(days(2 + 21));
  });

  it.each(['America/New_York', 'US/Eastern'])('the series follows the channel time zone across daylight saving changes (%s, a legacy alias included)', async timezone => {
    const {channel, post} = await recurring({at: new Date('2030-11-02T13:00:00Z'), timezone});
    await settle(post.id);
    expect((await others(channel.id, post.id))[0]!.scheduledAt?.toISOString()).toBe('2030-11-03T14:00:00.000Z');
  });

  it('the last occurrence carries no rule and ends the series', async () => {
    const {channel, post} = await recurring({times: 1});
    await settle(post.id);
    const [last] = await others(channel.id, post.id);
    expect(last).toMatchObject({status: 'scheduled', scheduledAt: days(3), recurrenceFrequency: null, recurrenceRemaining: null, recurrenceOriginAt: null});
    await settle(last!.id);
    expect(await others(channel.id, post.id)).toHaveLength(1);
  });

  it('a retried settlement never creates a second occurrence', async () => {
    const {channel, post} = await recurring();
    await settle(post.id);
    await scheduleNextOccurrence(post.id);
    await finalizePublication(post.id);
    expect(await others(channel.id, post.id)).toHaveLength(1);
  });

  it('a failed post hands its recurrence to the next occurrence', async () => {
    const {channel, post} = await recurring();
    await settle(post.id, 'failed');
    expect((await fresh(post.id)).status).toBe('failed');
    expect(await others(channel.id, post.id)).toHaveLength(1);
  });

  it('retrying a failed occurrence never creates a second next occurrence', async () => {
    const {channel, post} = await recurring();
    await settle(post.id, 'failed');
    await settle(post.id, 'published');
    expect(await others(channel.id, post.id)).toHaveLength(1);
  });

  it('a failure while scheduling the next occurrence keeps the rule for a later settlement', async () => {
    const {channel, post} = await recurring();
    storage.failCopy = true;
    await settle(post.id);
    expect(await others(channel.id, post.id)).toHaveLength(0);
    expect((await fresh(post.id)).recurrenceFrequency).toBe('day');
    storage.failCopy = false;
    await scheduleNextOccurrence(post.id);
    expect(await others(channel.id, post.id)).toHaveLength(1);
  });

  it('an anchor in the past catches up and consumes the skipped occurrences', async () => {
    const {workspace, ig, publisher} = await approvalScene();
    const post = await rawPost(workspace.id, ig.id, {status: 'publishing', publishStatus: 'published', userId: publisher.id, scheduledAt: new Date(NOW.getTime() - 2.5 * 86_400_000), recurrenceInterval: 1, recurrenceFrequency: 'day', recurrenceRemaining: 10});
    await finalizePublication(post.id);
    const [next] = await others(ig.id, post.id);
    expect(next).toMatchObject({scheduledAt: new Date(NOW.getTime() + 0.5 * 86_400_000), recurrenceRemaining: 7});
  });

  it('a catch-up past the remaining occurrences ends the series', async () => {
    const {workspace, ig, publisher} = await approvalScene();
    const post = await rawPost(workspace.id, ig.id, {status: 'publishing', publishStatus: 'published', userId: publisher.id, scheduledAt: new Date(NOW.getTime() - 5 * 86_400_000), recurrenceInterval: 1, recurrenceFrequency: 'day', recurrenceRemaining: 2});
    await finalizePublication(post.id);
    expect(await others(ig.id, post.id)).toHaveLength(0);
    expect((await fresh(post.id)).recurrenceFrequency).toBeNull();
  });

  it('publishing now keeps the rhythm of the original time, from the composer and from an approval', async () => {
    const {workspace, ig, publisher, requester} = await approvalScene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: days(2).toISOString()});
    await setPostRecurrence(workspace.id, post.id, publisher.id, rule());
    const now = await updatePost(workspace.id, post.id, {status: 'publishing'}, publisher.id);
    expect(now.post).toMatchObject({scheduledAt: NOW, recurrenceAnchorAt: days(2)});
    await settle(post.id);
    expect((await others(ig.id, post.id))[0]!.scheduledAt).toEqual(days(3));

    const second = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: days(10).toISOString()});
    await setPostRecurrence(workspace.id, second.id, publisher.id, rule());
    await updatePost(workspace.id, second.id, {content: 'edit'}, requester.id);
    expect((await fresh(second.id)).recurrenceFrequency).toBe('day');
    await approvePost(workspace.id, second.id, publisher.id, {publish_now: true});
    expect((await fresh(second.id)).recurrenceAnchorAt).toEqual(days(10));
    await settle(second.id);
    expect((await prisma.post.findMany({where: {scheduledAt: days(11)}})).length).toBe(1);
  });

  it('a monthly series keeps the day of the month it started on', async () => {
    const {channel, post} = await recurring({at: new Date('2031-01-31T10:00:00Z'), frequency: 'month', times: 3});
    await settle(post.id);
    const [feb] = await others(channel.id, post.id);
    expect(feb!.scheduledAt?.toISOString()).toBe('2031-02-28T10:00:00.000Z');
    await settle(feb!.id);
    const [, mar] = await others(channel.id, post.id);
    expect(mar!.scheduledAt?.toISOString()).toBe('2031-03-31T10:00:00.000Z');
  });

  it('a yearly series that starts on a leap day returns to it in leap years', async () => {
    const {channel, post} = await recurring({at: new Date('2032-02-29T10:00:00Z'), frequency: 'year', times: 5});
    let current = post.id;
    for (let i = 0; i < 4; i++) {
      await settle(current);
      current = (await prisma.post.findMany({where: {socialAccountId: channel.id, status: 'scheduled'}, orderBy: {scheduledAt: 'desc'}, take: 1}))[0]!.id;
    }
    expect((await others(channel.id, post.id)).map(row => row.scheduledAt?.toISOString().slice(0, 10))).toEqual(['2033-02-28', '2034-02-28', '2035-02-28', '2036-02-29']);
  });

  it('rescheduling an occurrence off the series moves the series to the new time', async () => {
    const {channel, post, workspace, publisher} = await recurring({times: 4});
    await settle(post.id);
    const [copy] = await others(channel.id, post.id);
    const moved = hours(24 * 3 + 5);
    await updatePost(workspace.id, copy!.id, {status: 'scheduled', scheduled_at: moved.toISOString()}, publisher.id);
    await settle(copy!.id);
    const next = (await others(channel.id, post.id)).find(row => row.id !== copy!.id)!;
    expect(next).toMatchObject({scheduledAt: new Date(moved.getTime() + 86_400_000), recurrenceOriginAt: moved});
  });

  it('moving a recurring post to drafts clears its recurrence', async () => {
    const {post, workspace, publisher} = await recurring();
    await updatePost(workspace.id, post.id, {status: 'draft'}, publisher.id);
    expect(await fresh(post.id)).toMatchObject({status: 'draft', recurrenceFrequency: null, recurrenceInterval: null, recurrenceRemaining: null});
  });

  it('editing a recurring post or its time keeps the rule', async () => {
    const {post, workspace, publisher} = await recurring();
    await updatePost(workspace.id, post.id, {content: 'new text'}, publisher.id);
    await updatePost(workspace.id, post.id, {status: 'scheduled', scheduled_at: days(4).toISOString()}, publisher.id);
    expect(await fresh(post.id)).toMatchObject({content: 'new text', scheduledAt: days(4), recurrenceFrequency: 'day', recurrenceRemaining: 3});
  });

  it('deleting a recurring post ends the series', async () => {
    const {post, workspace, channel} = await recurring();
    await deletePost(workspace.id, post.id);
    expect(await scheduleNextOccurrence(post.id)).toBeNull();
    expect(await prisma.post.count({where: {socialAccountId: channel.id}})).toBe(0);
  });

  it('occurrences of an approved series are scheduled without approval, even for an author who now needs it', async () => {
    const {post, workspace, publisher, channel} = await recurring();
    await prisma.membership.update({where: {userId_workspaceId: {userId: publisher.id, workspaceId: workspace.id}}, data: {requiresApproval: true}});
    await settle(post.id);
    expect((await others(channel.id, post.id))[0]!.status).toBe('scheduled');
  });

  it('the next occurrence does not inherit the reactions of the published one', async () => {
    const {post, channel} = await recurring();
    await prisma.post.update({where: {id: post.id}, data: {meta: {reactions: {'👍': 3}} as never}});
    await settle(post.id);
    expect(((await others(channel.id, post.id))[0]!.meta as Record<string, unknown>).reactions).toBeUndefined();
  });

  it('an author who left the workspace hands the next occurrence to the workspace owner', async () => {
    const {post, workspace, publisher, owner, channel} = await recurring();
    await prisma.membership.delete({where: {userId_workspaceId: {userId: publisher.id, workspaceId: workspace.id}}});
    await settle(post.id);
    expect((await others(channel.id, post.id))[0]!.userId).toBe(owner.id);
  });

  it('the next occurrence keeps the settings of its post, a poll included', async () => {
    const {workspace, ig, publisher} = await approvalScene();
    const poll = {options: ['Yes', 'No'], duration_minutes: 60};
    const post = await rawPost(workspace.id, ig.id, {status: 'publishing', publishStatus: 'published', userId: publisher.id, scheduledAt: days(2), meta: {poll} as never, recurrenceInterval: 1, recurrenceFrequency: 'day', recurrenceRemaining: 2});
    await finalizePublication(post.id);
    expect((await others(ig.id, post.id))[0]!.meta).toMatchObject({poll: {options: poll.options}});
  });
});
