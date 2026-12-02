import type {CalendarPageDto, PostCardDto} from '@plunk/types';

import {wallClockIn} from '../drop';

export const NOW = new Date('2030-01-07T12:00:00Z');

/** A post card as the calendar API returns it (Monday 7 January 2030 is "today" in the tests). */
export function post(id: string, overrides: Partial<PostCardDto> = {}): PostCardDto {
  const scheduledAt = overrides.scheduledAt === undefined ? '2030-01-09T15:00:00Z' : overrides.scheduledAt;
  return {
    type: 'post',
    id,
    workspaceId: 'w1',
    postGroupId: null,
    userId: 'u1',
    content: `Post ${id}`,
    media: [],
    status: 'scheduled',
    scheduleMode: 'custom',
    createdVia: 'web',
    origin: 'plunk',
    scheduledAt,
    publishedAt: null,
    socialAccountId: 'c1',
    publishStatus: 'pending',
    platform: 'INSTAGRAM',
    contentType: 'instagram_feed',
    platformName: null,
    platformUsername: null,
    platformAvatar: null,
    meta: {},
    platformPostId: null,
    platformUrl: null,
    errorMessage: null,
    labelIds: [],
    createdAt: '2030-01-01T00:00:00Z',
    updatedAt: '2030-01-01T00:00:00Z',
    labels: [],
    socialAccount: {id: 'c1', platform: 'INSTAGRAM', username: 'loja', displayName: 'Loja', avatarUrl: null, status: 'CONNECTED', timezone: 'UTC', hasPostingSchedule: true},
    author: null,
    groupPostsCount: 1,
    canDelete: true,
    retryAt: null,
    canRetry: false,
    retryAsksCommentCheck: false,
    failure: null,
    instagramCommentSkipped: false,
    facebookCoverWarning: false,
    youtubeThumbnailWarning: null,
    calendarAt: scheduledAt,
    ...overrides,
  } as PostCardDto;
}

/** The page the calendar API returns for a week with these posts, filed under their day of the zone. */
export function page(posts: PostCardDto[], zone = 'UTC', extra: Partial<CalendarPageDto> = {}): CalendarPageDto {
  const days: CalendarPageDto['posts'] = {};
  for (const card of posts) if (card.calendarAt) (days[wallClockIn(card.calendarAt, zone).date] ??= []).push(card);
  return {
    scope: 'all',
    channel: null,
    view: 'week',
    currentDay: '2030-01-07',
    currentWeekStart: '2030-01-07',
    currentMonth: '2030-01-01',
    displayTimezone: zone,
    weekStartsOn: 'monday',
    posts: days,
    labels: [],
    filters: {labels: [], untagged: false, channels: [], status: 'all', type: 'all'},
    filterAccounts: [{id: 'c1', platform: 'INSTAGRAM', username: 'loja', displayName: 'Loja', avatarUrl: null, status: 'CONNECTED', timezone: 'UTC', hasPostingSchedule: true}],
    ...extra,
  };
}
