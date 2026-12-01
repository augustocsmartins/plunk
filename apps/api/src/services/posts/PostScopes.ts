import type {Prisma} from '@plunk/db';

/** Queue scheduling reads these (TryPost `Post` scopes), so the rules live in one place. */

/** A scheduled post, or a queue request waiting for approval: both hold their slot instant. */
export const holdingSlotWhere = (): Prisma.PostWhereInput => ({
  OR: [{status: 'scheduled'}, {status: 'pending_approval', scheduleMode: 'queue'}],
});

export const scheduledOnWhere = (channelId: string, after: Date): Prisma.PostWhereInput => ({
  status: 'scheduled',
  scheduledAt: {gt: after},
  socialAccountId: channelId,
});

export const queuedOnWhere = (channelId: string, after: Date): Prisma.PostWhereInput => ({
  ...scheduledOnWhere(channelId, after),
  scheduleMode: 'queue',
});

export const occupyingSlotsOnWhere = (channelId: string, after: Date): Prisma.PostWhereInput => ({
  AND: [holdingSlotWhere(), {scheduledAt: {gt: after}, socialAccountId: channelId}],
});

export const pendingQueueRequestsOnWhere = (channelId: string, after: Date): Prisma.PostWhereInput => ({
  status: 'pending_approval',
  scheduleMode: 'queue',
  scheduledAt: {gt: after},
  socialAccountId: channelId,
});

/** Labels filter of the calendar, board and queue (`scopeMatchingLabelFilter`): any label, and/or no label at all. */
export const matchingLabelFilterWhere = (labelIds: string[], untagged = false): Prisma.PostWhereInput => {
  if (labelIds.length === 0 && !untagged) return {};
  const any: Prisma.PostWhereInput[] = [];
  if (labelIds.length > 0) any.push({labels: {some: {labelId: {in: labelIds}}}});
  if (untagged) any.push({labels: {none: {}}});
  return {OR: any};
};

/** Minimum lead the queue keeps before a slot is usable: a slot due within the next minute is not free. */
export const queueCutoff = (now: Date = new Date()): Date => new Date(now.getTime() + 60_000);

/** How far ahead the queue reaches (`BuildPublishPageProps::MAX_QUEUE_DAYS`). */
export const MAX_QUEUE_DAYS = 90;
export const MIN_QUEUE_DAYS = 14;
