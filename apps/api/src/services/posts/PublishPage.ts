import {Prisma} from '@plunk/db';
import type {PostStatusValue} from '@plunk/shared';
import type {PostCardDto, PublishPageDto, PublishQueueDto, PublishTab} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {cardConditions, channelSummary, loadCards, QUEUE_STATUSES, SENT_STATUSES, statusIn} from './PostCards.js';
import {type KeyColumn, keysetIds, pageLimit} from './PostKeyset.js';
import {visiblePendingWhere} from './PostApproval.js';
import {MAX_QUEUE_DAYS, MIN_QUEUE_DAYS} from './PostScopes.js';
import {filtersProp, listParam, publishFilters, scalarParam, uuidParam} from './PublishFilters.js';
import {channelHeader, pageChannel, workspaceChannels, workspaceLabels, type PageChannel} from './PublishShared.js';
import {buildQueueTimeline} from './QueueTimeline.js';
import {hasPostingSchedule, readSchedule} from './ReflowQueue.js';

export const PUBLISH_TABS: readonly PublishTab[] = ['queue', 'drafts', 'sent', 'approvals'];
/** The props a client may ask for on their own (a partial reload, `only=`). */
const PROPS = ['posts', 'queue', 'counts', 'meta'] as const;
type Prop = (typeof PROPS)[number];

type Query = Record<string, unknown>;

/** The tab a request lands on: the one asked for, else the tab of the focused post's status, else the queue (`BuildPublishPageProps::tab`). */
export function resolveTab(requested: unknown, focusedStatus: PostStatusValue | null): PublishTab {
  if ((requested === undefined || requested === null || requested === '') && focusedStatus !== null) {
    if (focusedStatus === 'draft') return 'drafts';
    if (focusedStatus === 'pending_approval') return 'approvals';
    if ((SENT_STATUSES as string[]).includes(focusedStatus)) return 'sent';
    return 'queue';
  }
  return requested === 'drafts' ? 'drafts' : requested === 'sent' ? 'sent' : requested === 'approvals' ? 'approvals' : 'queue';
}

const ts = (column: string): Prisma.Sql => Prisma.sql`${Prisma.raw(`p."${column}"`)}`;
/** `COALESCE(publishedAt, scheduledAt, createdAt)`: a failed post sits where it was attempted, not where its row was last touched (`scopeLatestAttempt`). */
const latestAttempt: KeyColumn = {sql: Prisma.sql`COALESCE(p."publishedAt", p."scheduledAt", p."createdAt")`, dir: 'desc', type: 'ts'};

/** The sort of each tab (`BuildPublishPageProps::paginatedCards`). */
function tabOrder(tab: PublishTab): {status: string[]; keys: KeyColumn[]} {
  if (tab === 'queue') return {status: ['scheduled'], keys: [{sql: ts('scheduledAt'), dir: 'asc', type: 'ts'}]};
  if (tab === 'drafts') {
    return {
      status: ['draft'],
      keys: [
        // Undated drafts first, then by schedule, then the newest created.
        {sql: Prisma.sql`CASE WHEN p."scheduledAt" IS NULL THEN 0 ELSE 1 END`, dir: 'asc', type: 'int'},
        {sql: Prisma.sql`COALESCE(p."scheduledAt", 'epoch'::timestamp)`, dir: 'asc', type: 'ts'},
        {sql: ts('createdAt'), dir: 'desc', type: 'ts'},
      ],
    };
  }
  if (tab === 'approvals') {
    return {
      status: ['pending_approval'],
      keys: [
        // Timed requests first, by their time; then the ones without a time, oldest request first (`approvalOrder`).
        {sql: Prisma.sql`CASE WHEN p."scheduledAt" IS NULL THEN 1 ELSE 0 END`, dir: 'asc', type: 'int'},
        {sql: Prisma.sql`COALESCE(p."scheduledAt", 'epoch'::timestamp)`, dir: 'asc', type: 'ts'},
        {sql: Prisma.sql`COALESCE(p."approvalRequestedAt", p."createdAt")`, dir: 'asc', type: 'ts'},
      ],
    };
  }
  return {status: [...SENT_STATUSES], keys: [latestAttempt]};
}

async function counts(workspaceId: string, scoped: string[] | null, viewerId: string | null): Promise<{queue: number; drafts: number; sent: number; approvals?: number}> {
  const grouped = await prisma.post.groupBy({by: ['status'], where: {workspaceId, ...(scoped ? {socialAccountId: {in: scoped}} : {}), ...visiblePendingWhere(viewerId)}, _count: {_all: true}});
  const by = new Map(grouped.map(row => [row.status as string, row._count._all]));
  const sum = (statuses: readonly string[]) => statuses.reduce((total, status) => total + (by.get(status) ?? 0), 0);
  return {queue: sum(QUEUE_STATUSES), drafts: sum(['draft']), sent: sum(SENT_STATUSES), ...(sum(['pending_approval']) > 0 ? {approvals: sum(['pending_approval'])} : {})};
}

/** Whether the tab has any post at all on this page, read without the label and channel filters, so an empty list can tell first use from no results. */
async function hasData(tab: PublishTab, workspaceId: string, channelId: string | null, viewerId: string | null): Promise<boolean> {
  const base = {workspaceId, ...(channelId ? {socialAccountId: channelId} : {}), ...visiblePendingWhere(viewerId)};
  if (tab === 'queue') {
    const found = await prisma.post.findFirst({
      where: {...base, OR: [{status: {in: QUEUE_STATUSES}}, {status: 'pending_approval', scheduleMode: 'queue', scheduledAt: {gt: new Date()}}]},
      select: {id: true},
    });
    return found !== null;
  }
  const statuses = tab === 'drafts' ? ['draft'] : tab === 'approvals' ? ['pending_approval'] : SENT_STATUSES;
  return (await prisma.post.findFirst({where: {...base, status: {in: statuses as PostStatusValue[]}}, select: {id: true}})) !== null;
}

async function queueData(args: {workspaceId: string; channels: PageChannel[]; zone: string; query: Query; filterWhere: Prisma.Sql[]; channelScope: boolean; labelIds: string[]; untagged: boolean; now: Date}): Promise<PublishQueueDto> {
  const requested = Number.parseInt(scalarParam(args.query.queue_days) ?? '', 10);
  const queueDays = Math.max(MIN_QUEUE_DAYS, Math.min(MAX_QUEUE_DAYS, Number.isFinite(requested) ? requested : MIN_QUEUE_DAYS));
  const limit = pageLimit(args.query.limit);
  // A channel page always shows its timeline (scheduled posts and free times); the all-channels page only while nothing is scheduled.
  const anyScheduled = args.channelScope
    ? false
    : ((await prisma.$queryRaw<Array<{found: number}>>`SELECT 1 AS found FROM "posts" p WHERE ${Prisma.join([...args.filterWhere, statusIn(['scheduled'])], ' AND ')} LIMIT 1`).length > 0);
  const days = anyScheduled
    ? []
    : await buildQueueTimeline(args.workspaceId, args.channels.map(channel => channel.id), args.zone, new Date(args.now.getTime() + queueDays * 86_400_000), {labelIds: args.labelIds, untagged: args.untagged, now: args.now});
  const pending = await keysetIds({
    from: Prisma.sql`"posts" p`,
    idColumn: Prisma.sql`p."id"`,
    where: [...args.filterWhere, statusIn(['pending_approval']), Prisma.sql`p."scheduleMode" = 'queue'`, Prisma.sql`p."scheduledAt" > ${args.now}`],
    keys: [{sql: ts('scheduledAt'), dir: 'asc', type: 'ts'}],
    limit,
    cursor: null,
  });
  const publishing = await keysetIds({
    from: Prisma.sql`"posts" p`,
    idColumn: Prisma.sql`p."id"`,
    where: [...args.filterWhere, statusIn(['publishing'])],
    keys: [{sql: Prisma.sql`COALESCE(p."scheduledAt", p."createdAt")`, dir: 'asc', type: 'ts'}],
    limit,
    cursor: null,
  });
  return {
    days,
    pending: await loadCards(args.workspaceId, pending.ids),
    publishing: await loadCards(args.workspaceId, publishing.ids),
    queueDays,
    maxQueueDays: MAX_QUEUE_DAYS,
  };
}

export interface PublishPageInput {
  workspaceId: string;
  channelId: string | null;
  /** A requester sees only their own pending requests; null (an approver, or no viewer) sees all. */
  viewerId?: string | null;
  query: Query;
  now?: Date;
}

/**
 * Data of the Publish page (TryPost `BuildPublishPageProps`): the tab, its counts, one page of cards by cursor and, on the queue tab, the
 * timeline of scheduled posts and free times. `only=posts,queue,counts,meta` asks for part of it (a partial reload).
 */
export async function buildPublishPage(input: PublishPageInput): Promise<PublishPageDto> {
  const now = input.now ?? new Date();
  const {workspaceId, query} = input;
  const viewerId = input.viewerId ?? null;
  const channel = await pageChannel(workspaceId, input.channelId);
  const filters = publishFilters(query, channel?.id ?? null);
  const asked = listParam(query, 'only').flatMap(value => value.split(',')).filter((value): value is Prop => (PROPS as readonly string[]).includes(value));
  const wants = (prop: Prop): boolean => asked.length === 0 || asked.includes(prop);

  const focusedId = uuidParam(query.post);
  // A details link opens its post whatever the filters; on the all-channels page it ignores the channel filter too.
  const focusScope = focusedId && !channel ? null : filters.scopedChannelIds;
  const focused = focusedId
    ? await prisma.post.findFirst({where: {id: focusedId, workspaceId, ...(focusScope ? {socialAccountId: {in: focusScope}} : {}), ...visiblePendingWhere(viewerId)}, select: {id: true, status: true}})
    : null;
  const tab = resolveTab(scalarParam(query.tab), focused?.status ?? null);

  const accounts = channel ? [] : await workspaceChannels(workspaceId);
  const filterWhere = cardConditions({workspaceId, channelIds: filters.scopedChannelIds, labelIds: filters.labelIds, untagged: filters.untagged, viewerId});
  const timelineChannels: PageChannel[] = channel ? [channel] : filters.requestedChannelIds.length > 0 ? accounts.filter(account => filters.requestedChannelIds.includes(account.id)) : accounts;

  const page: PublishPageDto = {
    scope: channel ? 'channel' : 'all',
    channel: channel ? await channelHeader(channel, filters.weekStartsOn, now) : null,
    tab,
    displayTimezone: filters.displayTimezone,
    filters: filtersProp(filters),
  };

  if (wants('meta')) {
    page.labels = await workspaceLabels(workspaceId);
    page.filterAccounts = accounts.map(channelSummary);
    page.hasData = await hasData(tab, workspaceId, channel?.id ?? null, viewerId);
    page.hasQueueSlots = tab === 'queue' && (channel ? [channel] : accounts).some(account => hasPostingSchedule({schedule: readSchedule(account.postingSchedule)}));
    if (focusedId) page.openPostDetails = (await loadCards(workspaceId, focused ? [focused.id] : []))[0] ?? null;
  }
  if (wants('counts')) page.counts = await counts(workspaceId, filters.scopedChannelIds, viewerId);

  if (tab === 'queue' && wants('queue')) {
    page.queue = await queueData({workspaceId, channels: timelineChannels, zone: filters.displayTimezone, query, filterWhere, channelScope: channel !== null, labelIds: filters.labelIds, untagged: filters.untagged, now});
  }

  if (wants('posts')) {
    const order = tabOrder(tab);
    const where = [...filterWhere, statusIn(order.status)];
    // The queue tab lists the whole scheduled queue; the others narrow to the focused post when there is one.
    if (focused && tab !== 'queue') where.push(Prisma.sql`p."id" = ${focused.id}`);
    const {ids, nextCursor} = await keysetIds({from: Prisma.sql`"posts" p`, idColumn: Prisma.sql`p."id"`, where, keys: order.keys, limit: pageLimit(query.limit), cursor: scalarParam(query.cursor)});
    page.posts = {data: (await loadCards(workspaceId, ids)) as PostCardDto[], nextCursor};
  }
  return page;
}
