import {Prisma} from '@plunk/db';
import type {BoardColumnDefinition, BoardColumnDto, BoardGroup, BoardPageDto, CampaignCardDto, CardTypeFilter, PostCardLabel} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {cardConditions, channelSummary, loadCards, QUEUE_STATUSES, SENT_STATUSES, statusIn} from './PostCards.js';
import {type KeyColumn, keysetIds, pageLimit} from './PostKeyset.js';
import {filtersProp, publishFilters, type PublishFilters, scalarParam} from './PublishFilters.js';
import {channelHeader, pageChannel, type PageChannel, workspaceChannels, workspaceLabels} from './PublishShared.js';

export const BOARD_GROUPS: readonly BoardGroup[] = ['status', 'tag', 'channel'];
const STATUS_COLUMNS = ['draft', 'scheduled', 'published', 'failed'] as const;
/** TryPost's `approvals` column sits after drafts; here it shows once the workspace uses approval, so a workspace that never does keeps its board as it was. */
const columnsOf = (approvals: boolean): string[] => (approvals ? ['draft', 'approvals', 'scheduled', 'published', 'failed'] : [...STATUS_COLUMNS]);
const UNTAGGED: BoardColumnDefinition = {key: 'untagged', type: 'untagged'};

type Query = Record<string, unknown>;

const latestAttempt: KeyColumn = {sql: Prisma.sql`COALESCE(p."publishedAt", p."scheduledAt", p."createdAt")`, dir: 'desc', type: 'ts'};

const groupsFor = (channel: PageChannel | null): BoardGroup[] => (channel ? BOARD_GROUPS.filter(group => group !== 'channel') : [...BOARD_GROUPS]);
const groupOf = (requested: unknown, groups: BoardGroup[]): BoardGroup => (typeof requested === 'string' && (groups as string[]).includes(requested) ? (requested as BoardGroup) : 'status');

function columnsFor(group: BoardGroup, hasChannels: boolean, labels: PostCardLabel[], accounts: PageChannel[], filters: PublishFilters, approvals: boolean): BoardColumnDefinition[] {
  if (!hasChannels) return [];
  if (group === 'status') return columnsOf(approvals).map(key => ({key, type: 'status' as const}));
  if (group === 'tag') {
    const filtering = filters.labelIds.length > 0 || filters.untagged;
    const columns: BoardColumnDefinition[] = labels
      .filter(label => !filtering || filters.labelIds.includes(label.id))
      .map(label => ({key: `label_${label.id}`, type: 'label' as const, label}));
    return filtering && !filters.untagged ? columns : [...columns, UNTAGGED];
  }
  return accounts
    .filter(account => filters.requestedChannelIds.length === 0 || filters.requestedChannelIds.includes(account.id))
    .map(account => ({key: `channel_${account.id}`, type: 'channel' as const, channel: channelSummary(account)}));
}

interface ColumnQuery {
  where: Prisma.Sql[];
  keys: KeyColumn[];
}

function columnQuery(column: BoardColumnDefinition, base: Prisma.Sql[]): ColumnQuery {
  if (column.type === 'status') {
    if (column.key === 'approvals') {
      return {
        where: [...base, statusIn(['pending_approval'])],
        keys: [
          {sql: Prisma.sql`CASE WHEN p."scheduledAt" IS NULL THEN 1 ELSE 0 END`, dir: 'asc', type: 'int'},
          {sql: Prisma.sql`COALESCE(p."scheduledAt", 'epoch'::timestamp)`, dir: 'asc', type: 'ts'},
          {sql: Prisma.sql`COALESCE(p."approvalRequestedAt", p."createdAt")`, dir: 'asc', type: 'ts'},
        ],
      };
    }
    if (column.key === 'draft') return {where: [...base, statusIn(['draft'])], keys: [{sql: Prisma.sql`p."createdAt"`, dir: 'desc', type: 'ts'}]};
    if (column.key === 'scheduled') return {where: [...base, statusIn(QUEUE_STATUSES)], keys: [{sql: Prisma.sql`COALESCE(p."scheduledAt", p."createdAt")`, dir: 'asc', type: 'ts'}]};
    return {where: [...base, statusIn(column.key === 'published' ? ['published'] : ['failed'])], keys: [latestAttempt]};
  }
  if (column.type === 'label') {
    return {where: [...base, Prisma.sql`EXISTS (SELECT 1 FROM "post_workspace_label" pl WHERE pl."postId" = p."id" AND pl."labelId" = ${column.label.id})`], keys: [latestAttempt]};
  }
  if (column.type === 'untagged') {
    return {where: [...base, Prisma.sql`NOT EXISTS (SELECT 1 FROM "post_workspace_label" pl JOIN "workspace_labels" wl ON wl."id" = pl."labelId" WHERE pl."postId" = p."id" AND wl."deletedAt" IS NULL)`], keys: [latestAttempt]};
  }
  return {where: [...base, Prisma.sql`p."socialAccountId" = ${column.channel.id}`], keys: [latestAttempt]};
}

const CAMPAIGN_COLUMNS: Record<string, {status: string[]; key: KeyColumn}> = {
  draft: {status: ['DRAFT'], key: {sql: Prisma.sql`c."createdAt"`, dir: 'desc', type: 'ts'}},
  scheduled: {status: ['SCHEDULED', 'SENDING'], key: {sql: Prisma.sql`COALESCE(c."scheduledFor", c."createdAt")`, dir: 'asc', type: 'ts'}},
  published: {status: ['SENT'], key: {sql: Prisma.sql`COALESCE(c."sentAt", c."createdAt")`, dir: 'desc', type: 'ts'}},
};

/** One page of the e-mail campaigns of a status column, read-only (decision D8). */
async function campaignPage(workspaceId: string, key: string, limit: number, cursor: string | null): Promise<(BoardColumnDto['campaigns'] & object) | undefined> {
  const config = CAMPAIGN_COLUMNS[key];
  if (!config) return undefined;
  const statuses = Prisma.sql`c."status" = ANY(${config.status}::"CampaignStatus"[])`;
  const where = [Prisma.sql`c."workspaceId" = ${workspaceId}`, Prisma.sql`c."archived" = false`, statuses];
  const [{ids, nextCursor}, total] = await Promise.all([
    keysetIds({from: Prisma.sql`"campaigns" c`, idColumn: Prisma.sql`c."id"`, where, keys: [config.key], limit, cursor}),
    prisma.campaign.count({where: {workspaceId, archived: false, status: {in: config.status as Array<'DRAFT' | 'SCHEDULED' | 'SENDING' | 'SENT'>}}}),
  ]);
  const rows = await prisma.campaign.findMany({where: {workspaceId, id: {in: ids}}, select: {id: true, name: true, subject: true, status: true, scheduledFor: true, sentAt: true, totalRecipients: true}});
  const byId = new Map(rows.map(row => [row.id, row]));
  const data: CampaignCardDto[] = ids.flatMap(id => {
    const row = byId.get(id);
    if (!row) return [];
    const at = row.status === 'SENT' ? (row.sentAt ?? row.scheduledFor) : row.scheduledFor;
    return [{type: 'campaign' as const, id: row.id, name: row.name, subject: row.subject, status: row.status, scheduledFor: row.scheduledFor?.toISOString() ?? null, sentAt: row.sentAt?.toISOString() ?? null, calendarAt: at?.toISOString() ?? null, totalRecipients: row.totalRecipients}];
  });
  return {data, nextCursor, total};
}

interface BoardContext {
  workspaceId: string;
  base: Prisma.Sql[];
  withCampaigns: boolean;
  limit: number;
}

async function loadColumn(ctx: BoardContext, column: BoardColumnDefinition, cursors: {posts: string | null; campaigns: string | null}): Promise<BoardColumnDto> {
  const {where, keys} = columnQuery(column, ctx.base);
  const [{ids, nextCursor}, totalRows] = await Promise.all([
    keysetIds({from: Prisma.sql`"posts" p`, idColumn: Prisma.sql`p."id"`, where, keys, limit: ctx.limit, cursor: cursors.posts}),
    prisma.$queryRaw<Array<{total: bigint}>>`SELECT count(*) AS total FROM "posts" p WHERE ${Prisma.join(where, ' AND ')}`,
  ]);
  const dto: BoardColumnDto = {posts: {data: await loadCards(ctx.workspaceId, ids), nextCursor}, total: Number(totalRows[0]?.total ?? 0)};
  if (ctx.withCampaigns && column.type === 'status') dto.campaigns = await campaignPage(ctx.workspaceId, column.key, ctx.limit, cursors.campaigns);
  return dto;
}

export interface BoardInput {
  workspaceId: string;
  channelId: string | null;
  /** A requester sees only their own pending requests; null reads all. */
  viewerId?: string | null;
  query: Query;
  now?: Date;
}

async function context(input: BoardInput) {
  const channel = await pageChannel(input.workspaceId, input.channelId);
  const filters = publishFilters(input.query, channel?.id ?? null);
  const groups = groupsFor(channel);
  const group = groupOf(input.query.group, groups);
  const accounts = channel ? [] : await workspaceChannels(input.workspaceId);
  const labels = await workspaceLabels(input.workspaceId);
  const hasChannels = channel !== null || accounts.length > 0;
  const type: CardTypeFilter = input.query.type === 'post' || input.query.type === 'campaign' ? input.query.type : 'all';
  // The label filter limits the tag columns; on the other groupings it narrows every column. Channels and labels filters leave campaigns out.
  const base = cardConditions({workspaceId: input.workspaceId, channelIds: filters.scopedChannelIds, labelIds: group === 'tag' ? [] : filters.labelIds, untagged: group === 'tag' ? false : filters.untagged, viewerId: input.viewerId ?? null});
  const approvals = (await prisma.membership.count({where: {workspaceId: input.workspaceId, requiresApproval: true}, take: 1})) > 0 || (await prisma.post.count({where: {workspaceId: input.workspaceId, status: 'pending_approval'}, take: 1})) > 0;
  const withCampaigns = group === 'status' && type !== 'post' && !channel && filters.requestedChannelIds.length === 0 && filters.labelIds.length === 0 && !filters.untagged;
  const ctx: BoardContext = {workspaceId: input.workspaceId, base, withCampaigns, limit: pageLimit(input.query.limit)};
  return {channel, filters, group, groups, accounts, labels, hasChannels, type, ctx, columns: columnsFor(group, hasChannels, labels, accounts, filters, approvals)};
}

/** Data of the board (TryPost `BuildBoardPageProps`): the columns of the grouping and the first cursor page of each, with its total. */
export async function buildBoardPage(input: BoardInput): Promise<BoardPageDto> {
  const now = input.now ?? new Date();
  const c = await context(input);
  const dtos = await Promise.all(c.columns.map(column => loadColumn(c.ctx, column, {posts: null, campaigns: null})));
  return {
    scope: c.channel ? 'channel' : 'all',
    channel: c.channel ? await channelHeader(c.channel, c.filters.weekStartsOn, now) : null,
    group: c.group,
    groups: c.groups,
    boardColumns: c.columns,
    columns: Object.fromEntries(c.columns.map((column, index) => [column.key, dtos[index]!])),
    displayTimezone: c.filters.displayTimezone,
    labels: c.labels,
    filters: {...filtersProp(c.filters), type: c.type},
    filterAccounts: c.accounts.map(channelSummary),
    hasChannels: c.hasChannels,
  };
}

/** One column on its own, for the next page of its cards (`cursor`, `campaign_cursor`); a key that names no column of this board is a 404. */
export async function buildBoardColumn(input: BoardInput & {key: string}): Promise<BoardColumnDto> {
  const c = await context(input);
  const column = c.columns.find(candidate => candidate.key === input.key);
  if (!column) throw new NotFound('Board column');
  return loadColumn(c.ctx, column, {posts: scalarParam(input.query.cursor), campaigns: scalarParam(input.query.campaign_cursor)});
}
