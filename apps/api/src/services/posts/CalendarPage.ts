import {Prisma} from '@plunk/db';
import {slotsAfter} from '@plunk/shared';
import type {CalendarCard, CalendarPageDto, CalendarSlot, CalendarStatusFilter, CalendarView, CampaignCardDto, CardTypeFilter, PostCardDto} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {withinQueueWindow} from './MoveToSlot.js';
import {calendarAt, cardConditions, channelSummary, loadCards, QUEUE_STATUSES, SENT_STATUSES, statusIn} from './PostCards.js';
import {keysetIds, pageLimit} from './PostKeyset.js';
import {holdingSlotWhere, queueCutoff} from './PostScopes.js';
import {addDays, dayOf, endOfMonth, formatYmd, parseYmd, startInstant, startOfMonth, startOfWeek, todayIn} from './PublishRange.js';
import {filtersProp, flagParam, publishFilters, scalarParam} from './PublishFilters.js';
import {channelHeader, pageChannel, workspaceChannels, workspaceLabels, type PageChannel} from './PublishShared.js';
import {readSchedule} from './ReflowQueue.js';

export const CALENDAR_VIEWS: readonly CalendarView[] = ['days', 'week', 'month'];
export const DAYS_SPAN = 3;
const STATUSES: readonly CalendarStatusFilter[] = ['all', 'drafts', 'scheduled', 'sent'];
const TYPES: readonly CardTypeFilter[] = ['all', 'post', 'campaign'];
/** Cards one calendar range reads at most: a month grid holds a few posts a day, so this is a ceiling against runaway data, not a page. */
export const CALENDAR_POST_LIMIT = 2000;
export const CALENDAR_CAMPAIGN_LIMIT = 500;
const SLOT_LIMIT = 2000;

type Query = Record<string, unknown>;

const oneOf = <T extends string>(allowed: readonly T[], value: unknown, fallback: T): T => (typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback);

function statusCondition(status: CalendarStatusFilter): Prisma.Sql[] {
  if (status === 'drafts') return [statusIn(['draft'])];
  if (status === 'scheduled') return [statusIn(QUEUE_STATUSES)];
  if (status === 'sent') return [statusIn(SENT_STATUSES)];
  return [];
}

/**
 * The posts whose calendar instant falls in `[start, end)`: a sent post by when it went out, any other by its schedule. Two branches,
 * each on an index of `[workspaceId, status, publishedAt]` and `[workspaceId, status, scheduledAt]` (`BuildCalendarPageProps`).
 */
async function rangeIds(where: Prisma.Sql[], start: Date, end: Date): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{id: string}>>`
    SELECT p."id" FROM "posts" p
    WHERE ${Prisma.join(where, ' AND ')}
      AND (
        (${statusIn(SENT_STATUSES)} AND p."publishedAt" >= ${start} AND p."publishedAt" < ${end})
        OR (NOT (${statusIn(SENT_STATUSES)} AND p."publishedAt" IS NOT NULL) AND p."scheduledAt" >= ${start} AND p."scheduledAt" < ${end})
      )
    ORDER BY COALESCE(CASE WHEN ${statusIn(SENT_STATUSES)} THEN p."publishedAt" END, p."scheduledAt") ASC, p."id" ASC
    LIMIT ${CALENDAR_POST_LIMIT}`;
  return rows.map(row => row.id);
}

/** E-mail campaigns in the range, read-only (decision D8): a sent one by `sentAt`, the others by `scheduledFor`; cancelled and archived ones stay out. */
async function campaignCards(workspaceId: string, status: CalendarStatusFilter, start: Date, end: Date): Promise<CampaignCardDto[]> {
  const planned = {scheduledFor: {gte: start, lt: end}};
  const sent = {sentAt: {gte: start, lt: end}};
  const where: Prisma.CampaignWhereInput[] =
    status === 'drafts'
      ? [{status: 'DRAFT', ...planned}]
      : status === 'scheduled'
        ? [{status: {in: ['SCHEDULED', 'SENDING']}, ...planned}]
        : status === 'sent'
          ? [{status: 'SENT', ...sent}]
          : [{status: {in: ['DRAFT', 'SCHEDULED', 'SENDING']}, ...planned}, {status: 'SENT', ...sent}];
  const rows = await prisma.campaign.findMany({
    where: {workspaceId, archived: false, OR: where},
    select: {id: true, name: true, subject: true, status: true, scheduledFor: true, sentAt: true, totalRecipients: true},
    orderBy: [{createdAt: 'desc'}, {id: 'asc'}],
    take: CALENDAR_CAMPAIGN_LIMIT,
  });
  return rows.map(row => {
    const at = row.status === 'SENT' ? (row.sentAt ?? row.scheduledFor) : row.scheduledFor;
    return {type: 'campaign' as const, id: row.id, name: row.name, subject: row.subject, status: row.status, scheduledFor: row.scheduledFor?.toISOString() ?? null, sentAt: row.sentAt?.toISOString() ?? null, calendarAt: at?.toISOString() ?? null, totalRecipients: row.totalRecipients};
  });
}

/**
 * The free posting times of the channels inside the visible range, by day of the display zone. A slot already held by a scheduled post
 * (or a queue request) is not free; `queueable` says whether a queued post may take it (`BuildCalendarPageProps::slots`).
 */
async function calendarSlots(workspaceId: string, channels: PageChannel[], zone: string, start: Date, end: Date, now: Date): Promise<Record<string, CalendarSlot[]>> {
  const out: Record<string, CalendarSlot[]> = {};
  if (end.getTime() <= now.getTime() || channels.length === 0) return out;
  const lower = new Date(Math.max(queueCutoff(now).getTime(), start.getTime() - 1));
  const held = await prisma.post.findMany({
    where: {workspaceId, AND: [holdingSlotWhere()], socialAccountId: {in: channels.map(channel => channel.id)}, scheduledAt: {gt: lower, lt: end}},
    select: {socialAccountId: true, scheduledAt: true},
    take: SLOT_LIMIT,
  });
  const taken = new Set(held.map(post => `${post.socialAccountId}|${post.scheduledAt!.getTime()}`));
  const slots: Array<CalendarSlot & {time: number}> = [];
  for (const channel of channels) {
    const schedule = readSchedule(channel.postingSchedule);
    if (!schedule) continue;
    for (const slot of slotsAfter(schedule, lower, channel.timezone)) {
      if (slot.getTime() >= end.getTime() || slots.length >= SLOT_LIMIT) break;
      if (taken.has(`${channel.id}|${slot.getTime()}`)) continue;
      slots.push({time: slot.getTime(), at: slot.toISOString(), channelId: channel.id, queueable: withinQueueWindow(slot, now)});
    }
  }
  slots.sort((a, b) => a.time - b.time || (a.channelId < b.channelId ? -1 : 1));
  for (const {time: _time, ...slot} of slots) (out[dayOf(new Date(slot.at), zone)] ??= []).push(slot);
  return out;
}

export interface CalendarInput {
  workspaceId: string;
  channelId: string | null;
  view: unknown;
  query: Query;
  /** A requester sees only their own pending requests; null reads all. */
  viewerId?: string | null;
  now?: Date;
}

/**
 * Data of the calendar page (TryPost `BuildCalendarPageProps`): the cards of the visible range by day of the display zone, the filters,
 * the undated drafts (when asked, with a cursor) and the free posting times (when asked). E-mail campaigns ride along as read-only cards.
 */
export async function buildCalendarPage(input: CalendarInput): Promise<CalendarPageDto> {
  const now = input.now ?? new Date();
  if (input.view !== undefined && !(CALENDAR_VIEWS as readonly unknown[]).includes(input.view)) throw new NotFound('Calendar view');
  const view = (input.view as CalendarView | undefined) ?? 'week';
  const channel = await pageChannel(input.workspaceId, input.channelId);
  const filters = publishFilters(input.query, channel?.id ?? null);
  const zone = filters.displayTimezone;
  const status = oneOf(STATUSES, input.query.status, 'all');
  const type = oneOf(TYPES, input.query.type, 'all');

  const today = todayIn(zone, now);
  const weekStart = startOfWeek(parseYmd(input.query.week) ?? today, filters.weekStartsOn);
  const monthDate = startOfMonth(parseYmd(input.query.month) ?? today);
  const dayStart = parseYmd(input.query.day) ?? today;
  const [first, after] =
    view === 'month'
      ? (() => {
          const gridStart = startOfWeek(monthDate, filters.weekStartsOn);
          return [gridStart, addDays(startOfWeek(endOfMonth(monthDate), filters.weekStartsOn), 7)];
        })()
      : view === 'days'
        ? [dayStart, addDays(dayStart, DAYS_SPAN)]
        : [weekStart, addDays(weekStart, 7)];
  const rangeStart = startInstant(first, zone);
  const rangeEnd = startInstant(after, zone);

  const accounts = channel ? [] : await workspaceChannels(input.workspaceId);
  const where = [...cardConditions({workspaceId: input.workspaceId, channelIds: filters.scopedChannelIds, labelIds: filters.labelIds, untagged: filters.untagged, viewerId: input.viewerId ?? null}), ...statusCondition(status)];

  const cards: CalendarCard[] = [];
  if (type !== 'campaign') cards.push(...(await loadCards(input.workspaceId, await rangeIds(where, rangeStart, rangeEnd), {calendarAt})));
  // Campaigns have no channel and no label: a filter on either leaves them out.
  const campaignsApply = type !== 'post' && !channel && filters.requestedChannelIds.length === 0 && filters.labelIds.length === 0 && !filters.untagged;
  if (campaignsApply) cards.push(...(await campaignCards(input.workspaceId, status, rangeStart, rangeEnd)));

  const days: Record<string, CalendarCard[]> = {};
  for (const card of cards.filter(card => card.calendarAt !== null).sort((a, b) => (a.calendarAt! < b.calendarAt! ? -1 : a.calendarAt! > b.calendarAt! ? 1 : 0))) {
    (days[dayOf(new Date(card.calendarAt!), zone)] ??= []).push(card);
  }

  const page: CalendarPageDto = {
    scope: channel ? 'channel' : 'all',
    channel: channel ? await channelHeader(channel, filters.weekStartsOn, now) : null,
    view,
    currentDay: formatYmd(dayStart),
    currentWeekStart: formatYmd(weekStart),
    currentMonth: formatYmd(monthDate),
    displayTimezone: zone,
    weekStartsOn: filters.weekStartsOn,
    posts: days,
    labels: await workspaceLabels(input.workspaceId),
    filters: {...filtersProp(filters), status, type},
    filterAccounts: accounts.map(channelSummary),
  };

  if (flagParam(input.query.undated)) {
    const {ids, nextCursor} = await keysetIds({
      from: Prisma.sql`"posts" p`,
      idColumn: Prisma.sql`p."id"`,
      where: [...cardConditions({workspaceId: input.workspaceId, channelIds: filters.scopedChannelIds, labelIds: filters.labelIds, untagged: filters.untagged, viewerId: input.viewerId ?? null}), statusIn(['draft']), Prisma.sql`p."scheduledAt" IS NULL`],
      keys: [{sql: Prisma.sql`p."createdAt"`, dir: 'desc', type: 'ts'}],
      limit: pageLimit(input.query.limit),
      cursor: scalarParam(input.query.undated_cursor),
    });
    page.undatedDrafts = {data: (await loadCards(input.workspaceId, ids)) as PostCardDto[], nextCursor};
  }

  if (flagParam(input.query.slots)) {
    const visible = filters.labelIds.length === 0 && !filters.untagged && (status === 'all' || status === 'scheduled') && type !== 'campaign';
    const slotChannels = channel ? [channel] : filters.requestedChannelIds.length > 0 ? accounts.filter(account => filters.requestedChannelIds.includes(account.id)) : accounts;
    page.slots = visible ? await calendarSlots(input.workspaceId, slotChannels, zone, rangeStart, rangeEnd, now) : {};
  }
  return page;
}
