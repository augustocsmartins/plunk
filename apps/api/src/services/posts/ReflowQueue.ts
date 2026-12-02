import {hasSlotAt, localTimeToUtc, type PostingSchedule, scheduleFromArray, slotCount, slotsAfter, zoneOffsetMinutes} from '@plunk/shared';

import {postValidation} from './PostErrors.js';
import {type Db, lockChannels} from './QueueLock.js';
import {occupyingSlotsOnWhere, pendingQueueRequestsOnWhere, queuedOnWhere, queueCutoff} from './PostScopes.js';

export interface QueueChannel {
  id: string;
  workspaceId: string;
  timezone: string;
  schedule: PostingSchedule | null;
}

export type QueuePositionValue = 'next' | 'top';

/** The weekly schedule of a stored channel, or null when it is empty or malformed. */
export function readSchedule(value: unknown): PostingSchedule | null {
  try {
    return Array.isArray(value) ? scheduleFromArray(value) : null;
  } catch {
    return null;
  }
}

/** `SocialAccount::hasPostingSchedule()`: at least one slot ahead. */
export const hasPostingSchedule = (channel: Pick<QueueChannel, 'schedule'>): boolean => channel.schedule !== null && slotCount(channel.schedule) > 0;

export async function loadQueueChannel(tx: Db, channelId: string, workspaceId?: string): Promise<QueueChannel | null> {
  const account = await tx.socialAccount.findFirst({
    where: {id: channelId, ...(workspaceId ? {workspaceId} : {})},
    select: {id: true, workspaceId: true, timezone: true, postingSchedule: true},
  });
  return account ? {id: account.id, workspaceId: account.workspaceId, timezone: account.timezone, schedule: readSchedule(account.postingSchedule)} : null;
}

/** The same local wall-clock time, in another zone (the time zone change rule). */
export function sameLocalClock(at: Date, from: string, to: string): Date {
  const local = new Date(at.getTime() + zoneOffsetMinutes(at.getTime(), from) * 60_000);
  return new Date(localTimeToUtc(local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate(), local.getUTCHours(), local.getUTCMinutes(), to));
}

type Attributes = {scheduledAt?: Date; scheduleMode?: 'queue' | 'custom'};

/** Writes only while the post still holds its queue slot (a scheduler claim or a user edit in between wins). */
async function updateIfHolding(tx: Db, post: {id: string; status: string}, data: Attributes): Promise<boolean> {
  const where = post.status === 'scheduled' ? {id: post.id, status: 'scheduled' as const, scheduleMode: 'queue' as const} : {id: post.id, status: 'pending_approval' as const, scheduleMode: 'queue' as const};
  return (await tx.post.updateMany({where, data})).count === 1;
}

export async function updateIfScheduled(tx: Db, postId: string, data: Attributes): Promise<boolean> {
  return (await tx.post.updateMany({where: {id: postId, status: 'scheduled', scheduleMode: 'queue'}, data})).count === 1;
}

/**
 * Queue slots (TryPost rule of 2026-10-02): a queued post keeps its slot while that slot still exists in the posting
 * schedule; nothing packs the queue. `next` takes the first free slot, `top` takes the first slot and shifts the run of
 * queued posts behind it up to the first gap, and only posts whose slot vanished are re-placed into the first free
 * slots. On a time zone change every queued post first tries the slot at its same local clock time in the new zone.
 * A post without a slot left becomes custom at its time. The caller holds the channel lock ({@link lockChannels}).
 */
export async function reflowLocked(
  tx: Db,
  channelId: string,
  options: {insertId?: string | null; position?: QueuePositionValue; previousTimezone?: string | null; now?: Date} = {},
): Promise<void> {
  const channel = await loadQueueChannel(tx, channelId);
  if (!channel) return;
  const insertId = options.insertId ?? null;
  const position = options.position ?? 'next';
  const after = queueCutoff(options.now);
  const schedule = channel.schedule;
  const timezone = channel.timezone;
  const select = {id: true, status: true, scheduledAt: true} as const;

  let queued = await tx.post.findMany({
    where: {...queuedOnWhere(channel.id, after), ...(insertId ? {id: {not: insertId}} : {})},
    select,
    orderBy: [{scheduledAt: 'asc'}, {id: 'asc'}],
  });
  const timezoneChanged = options.previousTimezone != null && options.previousTimezone !== timezone;
  if (timezoneChanged) {
    const pending = await tx.post.findMany({where: pendingQueueRequestsOnWhere(channel.id, after), select});
    queued = [...queued, ...pending].sort((a, b) => a.scheduledAt!.getTime() - b.scheduledAt!.getTime() || (a.id < b.id ? -1 : 1));
  }
  const queuedIds = new Set(queued.map(post => post.id));

  const takenRows = await tx.post.findMany({
    where: {...occupyingSlotsOnWhere(channel.id, after), ...(insertId ? {id: {not: insertId}} : {})},
    select: {id: true, scheduledAt: true},
  });
  const taken = new Set<number>();
  for (const row of takenRows) {
    if (timezoneChanged && queuedIds.has(row.id)) continue;
    taken.add(row.scheduledAt!.getTime());
  }

  const placed = new Map<number, (typeof queued)[number]>();
  let displaced: Array<{id: string}> = [];
  for (const post of queued) {
    const slot = timezoneChanged ? sameLocalClock(post.scheduledAt!, options.previousTimezone!, timezone) : post.scheduledAt!;
    const key = slot.getTime();
    if (slot.getTime() > after.getTime() && schedule && hasSlotAt(schedule, slot, timezone) && !placed.has(key) && !(timezoneChanged && taken.has(key))) {
      placed.set(key, post);
      taken.add(key);
    } else {
      displaced.push(post);
    }
  }

  const targets = new Map<string, Date>();
  if (insertId !== null && position === 'top') {
    let run: Array<{id: string}> = [{id: insertId}];
    if (schedule) {
      for (const slot of slotsAfter(schedule, after, timezone)) {
        const key = slot.getTime();
        const holder = placed.get(key);
        if (holder) {
          run.push(holder);
          placed.delete(key);
          targets.set(run.shift()!.id, slot);
          continue;
        }
        if (!taken.has(key)) {
          targets.set(run.shift()!.id, slot);
          taken.add(key);
          run = [];
          break;
        }
      }
    }
    displaced = [...run, ...displaced];
  } else if (insertId !== null) {
    displaced.push({id: insertId});
  }
  for (const [key, post] of placed) targets.set(post.id, new Date(key));
  if (displaced.length > 0 && schedule) {
    for (const slot of slotsAfter(schedule, after, timezone)) {
      if (taken.has(slot.getTime())) continue;
      targets.set(displaced.shift()!.id, slot);
      taken.add(slot.getTime());
      if (displaced.length === 0) break;
    }
  }

  const posts = insertId ? [...queued, {id: insertId, status: 'scheduled', scheduledAt: null as Date | null}] : queued;
  for (const post of [...posts].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const slot = targets.get(post.id);
    if (!slot) {
      if (post.scheduledAt !== null) await updateIfHolding(tx, post, {scheduleMode: 'custom'});
      continue;
    }
    if (post.scheduledAt === null || post.scheduledAt.getTime() !== slot.getTime()) await updateIfHolding(tx, post, {scheduledAt: slot, scheduleMode: 'queue'});
  }
}

/** Locks the channel, then {@link reflowLocked}. Use inside a transaction. */
export async function reflowChannelQueue(
  tx: Db,
  channelId: string,
  options: {insertId?: string | null; position?: QueuePositionValue; previousTimezone?: string | null; waitMs?: number; now?: Date} = {},
): Promise<void> {
  await lockChannels(tx, [channelId], options.waitMs);
  await reflowLocked(tx, channelId, options);
}

export async function isFreeSlot(tx: Db, channel: QueueChannel, slotAt: Date, exceptPostId?: string | null, now?: Date): Promise<boolean> {
  const after = queueCutoff(now);
  if (slotAt.getTime() <= after.getTime() || !channel.schedule || !hasSlotAt(channel.schedule, slotAt, channel.timezone)) return false;
  const holder = await tx.post.findFirst({
    where: {...occupyingSlotsOnWhere(channel.id, after), scheduledAt: slotAt, ...(exceptPostId ? {id: {not: exceptPostId}} : {})},
    select: {id: true},
  });
  return holder === null;
}

/** A queued post never commits without a time. */
export async function enqueue(tx: Db, channelId: string, postId: string, position: QueuePositionValue, now?: Date): Promise<void> {
  await reflowLocked(tx, channelId, {insertId: postId, position, now});
  const post = await tx.post.findUnique({where: {id: postId}, select: {scheduledAt: true}});
  if (!post?.scheduledAt) throw postValidation('queue', 'posts.errors.queue_requires_schedule');
}
