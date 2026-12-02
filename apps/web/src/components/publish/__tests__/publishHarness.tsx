import type {BoardColumnDto, BoardPageDto, PostCardDto, PostCardLabel, PublishChannelHeader, PublishChannelSummary, PublishPageDto, PublishQueueDto, QueueTimelineItem} from '@plunk/types';
import {render} from '@testing-library/react';
import type {ReactElement} from 'react';
import {vi} from 'vitest';

import {post as calendarPost} from '../../../lib/calendar/__tests__/fixtures';
import {defaultPostActions, type PostActions, PostActionsContext} from '../board/PostActionsContext';

/** A post card as the Publish API returns it: scheduled on the queue at 15:00 UTC on Wednesday 9 January 2030. */
export const card = (id: string, overrides: Partial<PostCardDto> = {}): PostCardDto => calendarPost(id, {scheduleMode: 'queue', ...overrides});

export const channel: PublishChannelSummary = {id: 'c1', platform: 'INSTAGRAM', username: 'loja', displayName: 'Loja', avatarUrl: null, status: 'CONNECTED', timezone: 'UTC', hasPostingSchedule: true};
export const channelHeader = (patch: Partial<PublishChannelHeader> = {}): PublishChannelHeader => ({...channel, postingGoal: null, sentThisWeek: 0, scheduledThisWeek: 0, hasGrid: false, ...patch});
export const label = (id: string, name = id, color = '#FDE68A'): PostCardLabel => ({id, name, color});

export const slot = (at: string, channelId = 'c1'): QueueTimelineItem => ({type: 'slot', at, channelId, postId: null});
export const postItem = (post: PostCardDto): QueueTimelineItem => ({type: 'post', at: post.scheduledAt as string, channelId: post.socialAccountId as string, postId: post.id});

/** A queue as the API sends it: days of items in the zone, plus pending and publishing cards. */
export function queueOf(items: QueueTimelineItem[], extra: Partial<PublishQueueDto> = {}, zone = 'UTC'): PublishQueueDto {
  const days = new Map<string, QueueTimelineItem[]>();
  for (const item of [...items].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const key = new Intl.DateTimeFormat('en-CA', {timeZone: zone}).format(new Date(item.at));
    days.set(key, [...(days.get(key) ?? []), item]);
  }
  return {days: [...days].map(([date, list]) => ({date, items: list})), pending: [], publishing: [], queueDays: 14, maxQueueDays: 90, ...extra};
}

export function listPage(patch: Partial<PublishPageDto> = {}): PublishPageDto {
  return {scope: 'all', channel: null, tab: 'queue', counts: {queue: 0, drafts: 0, sent: 0}, displayTimezone: 'UTC', labels: [], filters: {labels: [], untagged: false, channels: []}, filterAccounts: [channel], hasData: true, hasQueueSlots: false, ...patch};
}

export function boardPage(patch: Partial<BoardPageDto> = {}): BoardPageDto {
  const column = (posts: PostCardDto[], total = posts.length): BoardColumnDto => ({posts: {data: posts, nextCursor: null}, total});
  return {
    scope: 'all', channel: null, group: 'status', groups: ['status', 'tag', 'channel'],
    boardColumns: [{key: 'draft', type: 'status'}, {key: 'scheduled', type: 'status'}, {key: 'published', type: 'status'}, {key: 'failed', type: 'status'}],
    columns: {draft: column([]), scheduled: column([]), published: column([]), failed: column([])},
    displayTimezone: 'UTC', labels: [], filters: {labels: [], untagged: false, channels: [], type: 'all'}, filterAccounts: [channel], hasChannels: true, ...patch,
  };
}

export type MockedActions = {[K in keyof PostActions]: PostActions[K] extends (...args: never[]) => unknown ? ReturnType<typeof vi.fn> : PostActions[K]};

/** The actions a card asks for, as spies (override a few to change what they answer). */
export function makeActions(overrides: Partial<PostActions> = {}): PostActions & {schedule: ReturnType<typeof vi.fn>; duplicate: ReturnType<typeof vi.fn>; retry: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn>; edit: ReturnType<typeof vi.fn>; setLabels: ReturnType<typeof vi.fn>; shareLink: ReturnType<typeof vi.fn>; copyLink: ReturnType<typeof vi.fn>; loadGroup: ReturnType<typeof vi.fn>} {
  return {
    ...defaultPostActions,
    workspaceId: 'studio',
    schedule: vi.fn(async () => undefined),
    duplicate: vi.fn(async () => undefined),
    retry: vi.fn(async () => undefined),
    remove: vi.fn(),
    edit: vi.fn(),
    setLabels: vi.fn(async () => undefined),
    shareLink: vi.fn(),
    copyLink: vi.fn(),
    loadGroup: vi.fn(async () => []),
    ...overrides,
  } as never;
}

export function renderWithActions(ui: ReactElement, actions: PostActions = makeActions()) {
  return {actions, ...render(<PostActionsContext.Provider value={actions}>{ui}</PostActionsContext.Provider>)};
}
