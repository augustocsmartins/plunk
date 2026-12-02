import type {PostCardDto, PublishQueueDto, QueueTimelineDay, QueueTimelineItem} from '@plunk/types';

import {wallClockIn} from '../calendar/drop';

/** The queue as the page draws it: the timeline's days and the cards they point at (TryPost `QueueView`). */
export interface QueueView {
  days: QueueTimelineDay[];
  posts: Record<string, PostCardDto>;
}

export interface QueueSlotTarget {
  channelId: string;
  at: string;
}

export type QueueMove = 'top' | 'up' | 'down';

export interface QueuePostPosition {
  canMoveToTop: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
}

export const queueSlotKey = (slot: QueueSlotTarget): string => `${slot.channelId}@${Date.parse(slot.at)}`;
export const itemTime = (item: Pick<QueueTimelineItem, 'at'>): number => Date.parse(item.at);
/** The key a queue day is filed under, in the display zone. */
export const dayKeyIn = (zone: string) => (at: string): string => wallClockIn(at, zone).date;

/** Groups items by day of the display zone, earliest first; at the same instant a post comes before a free time. */
export function groupQueueItems(items: QueueTimelineItem[], dayKey: (at: string) => string): QueueTimelineDay[] {
  const groups = new Map<string, QueueTimelineItem[]>();
  const sorted = [...items].sort((a, b) => itemTime(a) - itemTime(b) || Number(a.type === 'slot') - Number(b.type === 'slot'));
  for (const item of sorted) {
    const key = dayKey(item.at);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups].map(([date, list]) => ({date, items: list}));
}

const postItem = (post: PostCardDto): QueueTimelineItem[] => (post.scheduledAt && post.socialAccountId ? [{type: 'post', at: post.scheduledAt, channelId: post.socialAccountId, postId: post.id}] : []);

/**
 * What the queue tab draws (TryPost `queueSource`): the scheduled posts loaded so far, each at its time, with the free posting times and the
 * pending requests up to the last loaded post. While nothing is scheduled the timeline the API sent is shown as it is.
 */
export function buildQueueView(args: {posts: PostCardDto[]; queue: PublishQueueDto | undefined; hasMorePosts: boolean; channelScope: boolean; dayKey: (at: string) => string}): QueueView {
  const {queue, dayKey} = args;
  const scheduled = [...new Map(args.posts.map(post => [post.id, post])).values()];
  const pending = queue?.pending ?? [];
  if (scheduled.length === 0 && pending.length === 0) return {days: queue?.days ?? [], posts: {}};

  const postItems = scheduled.flatMap(postItem);
  const lastLoaded = postItems.reduce((latest, item) => Math.max(latest, itemTime(item)), Number.NEGATIVE_INFINITY);
  const loaded = (item: QueueTimelineItem): boolean => !args.hasMorePosts || itemTime(item) <= lastLoaded;
  const channelSlots = args.channelScope ? (queue?.days ?? []).flatMap(day => day.items).filter(item => item.type === 'slot') : [];
  const timelineItems = scheduled.length === 0 ? (queue?.days ?? []).flatMap(day => day.items) : channelSlots.filter(loaded);
  const pendingItems = pending.flatMap(postItem);

  return {
    days: groupQueueItems([...postItems, ...timelineItems, ...pendingItems.filter(loaded)], dayKey),
    posts: Object.fromEntries([...scheduled, ...pending].map(post => [post.id, post])),
  };
}

/** The last loaded post's time on a channel's queue: how far the timeline has to reach (TryPost `lastLoadedPostAt`). */
export function lastLoadedPostAt(posts: PostCardDto[], channelScope: boolean, tab: string): number | null {
  const times = posts.filter(post => post.scheduledAt).map(post => Date.parse(post.scheduledAt as string));
  return channelScope && tab === 'queue' && times.length ? Math.max(...times) : null;
}

/** The days the queue has to cover for the loaded posts, never past the API's limit; null while nothing asks for more. */
export function neededQueueDays(args: {lastAt: number | null; queueDays: number; maxQueueDays: number; now: number}): number | null {
  if (args.lastAt === null) return null;
  const needed = Math.min(args.maxQueueDays, Math.ceil((args.lastAt - args.now) / 86_400_000) + 1);
  return needed > args.queueDays ? needed : null;
}

/** Reorders a channel's queued posts into the times they hold, in the order given (the guess shown while the request is on its way). */
export function withChannelOrder(queue: QueueView, channelId: string, orderedPostIds: string[]): QueueView {
  const reordered = new Set(orderedPostIds);
  const posts = {...queue.posts};
  let next = 0;
  const days = queue.days.map(day => ({
    ...day,
    items: day.items.map(item => {
      if (item.type !== 'post' || item.channelId !== channelId || !item.postId || !reordered.has(item.postId)) return item;
      const postId = orderedPostIds[next++]!;
      posts[postId] = {...posts[postId]!, scheduledAt: item.at};
      return {...item, postId};
    }),
  }));
  return {...queue, days, posts};
}

/** Puts a post into a free posting time and frees the one it held, when that was a queue time (the guess shown while the move is on its way). */
export function withPostInSlot(queue: QueueView, postId: string, slot: QueueSlotTarget, dayKey: (at: string) => string): QueueView {
  const post = queue.posts[postId];
  const items = queue.days.flatMap(day => day.items);
  const isTarget = (item: QueueTimelineItem): boolean => item.type === 'slot' && item.channelId === slot.channelId && itemTime(item) === Date.parse(slot.at);
  const freed: QueueTimelineItem[] = post?.scheduleMode === 'queue' && post.scheduledAt ? [{type: 'slot', at: post.scheduledAt, channelId: slot.channelId, postId: null}] : [];
  return {
    days: groupQueueItems([...items.filter(item => item.postId !== postId && !isTarget(item)), ...freed, {type: 'post', at: slot.at, channelId: slot.channelId, postId}], dayKey),
    posts: {...queue.posts, [postId]: {...post!, scheduledAt: slot.at, scheduleMode: 'queue'}},
  };
}

type QueueStep = {kind: 'queued' | 'custom'; postId: string} | {kind: 'slot'; slot: QueueSlotTarget};

export interface QueueMoves {
  positions: Record<string, QueuePostPosition>;
  steps: Record<string, {up?: QueueStep; down?: QueueStep}>;
  /** The posts a drag may pick up, by channel (`queued` posts reorder, the others only drop on a free time). */
  draggables: Record<string, {postId: string; channelId: string; queued: boolean}>;
  channelQueues: Record<string, string[]>;
}

/**
 * Where each post of the queue can go (TryPost `QueueTimeline`): a queued post swaps with the next queued post or takes a free time; a
 * post with its own time moves only to a free time, and only on a channel's page. Posts less than a minute from going out do not move.
 */
export function computeQueueMoves(args: {days: QueueTimelineDay[]; posts: Record<string, PostCardDto>; reorderable: boolean; slotDrop: boolean; now: number}): QueueMoves {
  const {posts, reorderable, slotDrop} = args;
  const movable = (item: QueueTimelineItem): boolean => itemTime(item) > args.now + 60_000;
  const toStep = (item: QueueTimelineItem): QueueStep | null => {
    const post = item.postId ? posts[item.postId] : undefined;
    if (post) return post.status === 'scheduled' && movable(item) ? {kind: post.scheduleMode === 'queue' ? 'queued' : 'custom', postId: post.id} : null;
    return item.type === 'slot' && !item.postId && movable(item) ? {kind: 'slot', slot: {channelId: item.channelId, at: item.at}} : null;
  };
  const channelSteps: Record<string, QueueStep[]> = {};
  for (const item of args.days.flatMap(day => day.items)) {
    const step = toStep(item);
    if (step) (channelSteps[item.channelId] ??= []).push(step);
  }
  const queuedIds = (steps: QueueStep[]): string[] => steps.flatMap(step => (step.kind === 'queued' ? [step.postId] : []));
  const channelQueues = Object.fromEntries(Object.entries(channelSteps).map(([channelId, steps]) => [channelId, queuedIds(steps)]));
  const movesToSlots = slotDrop && reorderable;
  const isMovableStep = (step: QueueStep): boolean => step.kind === 'queued' || (step.kind === 'custom' && movesToSlots);
  const canTake = (step: QueueStep, target: QueueStep): boolean => (target.kind === 'slot' ? slotDrop : step.kind === 'queued' && target.kind === 'queued');

  const positions: Record<string, QueuePostPosition> = {};
  const stepsByPost: QueueMoves['steps'] = {};
  for (const steps of Object.values(channelSteps)) {
    steps.forEach((step, index) => {
      if (step.kind === 'slot' || !isMovableStep(step)) return;
      const above = steps.slice(0, index);
      const below = steps.slice(index + 1);
      const reachable = (target: QueueStep): boolean => canTake(step, target);
      const up = [...above].reverse().find(reachable);
      const down = below.find(reachable);
      stepsByPost[step.postId] = {up, down};
      positions[step.postId] = {canMoveToTop: !reorderable || above.some(target => target.kind !== 'custom'), canMoveUp: reorderable && up !== undefined, canMoveDown: reorderable && down !== undefined};
    });
  }

  const draggables: QueueMoves['draggables'] = {};
  if (reorderable) {
    for (const [channelId, steps] of Object.entries(channelSteps)) {
      const sortable = slotDrop || queuedIds(steps).length > 1;
      for (const step of steps) {
        if (step.kind === 'queued' && sortable) draggables[step.postId] = {postId: step.postId, channelId, queued: true};
        else if (step.kind === 'custom' && slotDrop) draggables[step.postId] = {postId: step.postId, channelId, queued: false};
      }
    }
  }
  return {positions, steps: stepsByPost, draggables, channelQueues};
}

export type QueueAction = {kind: 'top'} | {kind: 'reorder'; channelId: string; orderedPostIds: string[]} | {kind: 'slot'; postId: string; slot: QueueSlotTarget} | null;

/** What a menu move does: swap with the next queued post, take the free time up or down, or go to the top. */
export function resolveQueueMove(moves: QueueMoves, post: PostCardDto, direction: QueueMove): QueueAction {
  if (direction === 'top') return {kind: 'top'};
  const neighbour = moves.steps[post.id]?.[direction];
  if (neighbour?.kind === 'slot') return {kind: 'slot', postId: post.id, slot: neighbour.slot};
  if (neighbour?.kind === 'queued') {
    const channelId = post.socialAccountId as string;
    const ids = [...(moves.channelQueues[channelId] ?? [])];
    const [from, to] = [ids.indexOf(post.id), ids.indexOf(neighbour.postId)];
    if (from < 0 || to < 0) return null;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    return {kind: 'reorder', channelId, orderedPostIds: ids};
  }
  return null;
}

/** Where a dropped post goes: above or below the queued post it was dropped on, or onto a free time (the rules a drag applies; TryPost `useSortableQueue`). */
export function dropOrder(ids: string[], moved: string, over: string, edge: 'top' | 'bottom'): string[] | null {
  if (moved === over || !ids.includes(moved) || !ids.includes(over)) return null;
  const rest = ids.filter(id => id !== moved);
  const at = rest.indexOf(over) + (edge === 'bottom' ? 1 : 0);
  const next = [...rest.slice(0, at), moved, ...rest.slice(at)];
  return next.every((id, index) => id === ids[index]) ? null : next;
}
