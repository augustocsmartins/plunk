import {slotsAfter, slotsBetween} from '@plunk/shared';
import type {QueueTimelineDay, QueueTimelineItem} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {holdingSlotWhere, matchingLabelFilterWhere, MAX_QUEUE_DAYS, occupyingSlotsOnWhere, queueCutoff} from './PostScopes.js';
import {readSchedule} from './ReflowQueue.js';

/** Posts one timeline page reads at most (the queue window holds a few posts per channel and day). */
const TIMELINE_POST_LIMIT = 5000;
/** Slots `GET queue/slots` offers (`ListFreeQueueSlots::LIMIT`). */
export const FREE_SLOTS_LIMIT = 30;

const dayFormat = new Map<string, Intl.DateTimeFormat>();
function dayOf(at: Date, timeZone: string): string {
  let format = dayFormat.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit'});
    dayFormat.set(timeZone, format);
  }
  return format.format(at);
}

/**
 * The scheduled posts and the still-free posting slots of the given channels between now and `until`, grouped by day in
 * the display time zone (TryPost `BuildQueueTimeline`). A queued post replaces the slot it occupies; a label filter
 * returns only labelled posts and no slots. Drafts and published posts never appear.
 */
export async function buildQueueTimeline(
  workspaceId: string,
  channelIds: string[],
  displayTimezone: string,
  until: Date,
  options: {labelIds?: string[]; untagged?: boolean; now?: Date} = {},
): Promise<QueueTimelineDay[]> {
  const now = options.now ?? new Date();
  const channels = channelIds.length
    ? await prisma.socialAccount.findMany({where: {workspaceId, id: {in: channelIds}}, select: {id: true, timezone: true, postingSchedule: true}})
    : [];
  const ids = channels.map(channel => channel.id);
  const posts = ids.length
    ? await prisma.post.findMany({
        where: {
          workspaceId,
          AND: [holdingSlotWhere(), matchingLabelFilterWhere(options.labelIds ?? [], options.untagged ?? false)],
          scheduledAt: {gte: now, lte: until},
          socialAccountId: {in: ids},
        },
        select: {id: true, status: true, scheduledAt: true, socialAccountId: true},
        orderBy: [{scheduledAt: 'asc'}, {id: 'asc'}],
        take: TIMELINE_POST_LIMIT,
      })
    : [];

  const items: QueueTimelineItem[] = [];
  const occupied = new Map<string, Set<number>>();
  for (const post of posts) {
    const channelId = post.socialAccountId;
    if (!channelId || !post.scheduledAt) continue;
    if (!occupied.has(channelId)) occupied.set(channelId, new Set());
    occupied.get(channelId)!.add(post.scheduledAt.getTime());
    if (post.status === 'scheduled') items.push({type: 'post', at: post.scheduledAt.toISOString(), channelId, postId: post.id});
  }
  if ((options.labelIds ?? []).length === 0 && !options.untagged) {
    for (const channel of channels) {
      const schedule = readSchedule(channel.postingSchedule);
      if (!schedule) continue;
      for (const slot of slotsBetween(schedule, queueCutoff(now), until, channel.timezone)) {
        if (occupied.get(channel.id)?.has(slot.getTime())) continue;
        items.push({type: 'slot', at: slot.toISOString(), channelId: channel.id, postId: null});
      }
    }
  }
  items.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : (a.type === 'slot' ? 1 : 0) - (b.type === 'slot' ? 1 : 0)));
  const groups = new Map<string, QueueTimelineItem[]>();
  for (const item of items) {
    const date = dayOf(new Date(item.at), displayTimezone);
    groups.set(date, [...(groups.get(date) ?? []), item]);
  }
  return [...groups.keys()].sort().map(date => ({date, items: groups.get(date)!}));
}

/**
 * The next free queue slots of a channel as UTC instants, by the same rule as `isFreeSlot`: a slot more than a minute
 * out that no scheduled post holds (`ListFreeQueueSlots`).
 */
export async function listFreeQueueSlots(workspaceId: string, channelId: string, now: Date = new Date()): Promise<Date[]> {
  const channel = await prisma.socialAccount.findFirst({where: {id: channelId, workspaceId}, select: {id: true, timezone: true, postingSchedule: true}});
  if (!channel) throw new NotFound('Social channel');
  const schedule = readSchedule(channel.postingSchedule);
  if (!schedule) return [];
  const after = queueCutoff(now);
  const horizon = new Date(now.getTime() + MAX_QUEUE_DAYS * 86_400_000);
  const taken = new Set(
    (
      await prisma.post.findMany({
        where: {...occupyingSlotsOnWhere(channelId, after), scheduledAt: {gt: after, lte: horizon}},
        select: {scheduledAt: true},
        take: TIMELINE_POST_LIMIT,
      })
    ).map(post => post.scheduledAt!.getTime()),
  );
  const free: Date[] = [];
  for (const slot of slotsAfter(schedule, after, channel.timezone)) {
    if (slot.getTime() > horizon.getTime()) break;
    if (taken.has(slot.getTime())) continue;
    free.push(slot);
    if (free.length === FREE_SLOTS_LIMIT) break;
  }
  return free;
}
