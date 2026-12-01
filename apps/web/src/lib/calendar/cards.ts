import type {CalendarCard, CampaignCardDto, PostCardDto} from '@plunk/types';

import {formatYmd, parseYmd} from './dates';

/** One thing a calendar cell lists: a post, an e-mail campaign (read-only) or a free posting time. */
export interface CalendarItem {
  key: string;
  at: string;
  card?: CalendarCard;
  slot?: {at: string; channelId: string; queueable: boolean};
}

export const calendarItems = (cards: CalendarCard[], slots: Array<{at: string; channelId: string; queueable: boolean}>): CalendarItem[] =>
  [
    ...cards.map(card => ({key: `${card.type}-${card.id}`, at: card.calendarAt ?? '', card})),
    ...slots.map(slot => ({key: `slot-${slot.channelId}-${slot.at}`, at: slot.at, slot})),
  ].sort((first, second) => Date.parse(first.at) - Date.parse(second.at));

export const isPostCard = (card: CalendarCard): card is PostCardDto => card.type === 'post';
export const isCampaignCard = (card: CalendarCard): card is CampaignCardDto => card.type === 'campaign';

export type CalendarStatusKey = 'draft' | 'pending_approval' | 'queue' | 'custom' | 'publishing' | 'published' | 'deleted' | 'failed' | 'campaign_draft' | 'campaign_scheduled' | 'campaign_sending' | 'campaign_sent';

/** The status a post chip shows (TryPost `CalendarPostChip`): a post the network deleted reads deleted before it reads published. */
export function postStatusKey(post: Pick<PostCardDto, 'status' | 'scheduleMode' | 'publishStatus'>): Exclude<CalendarStatusKey, `campaign_${string}`> {
  if (post.publishStatus === 'deleted') return 'deleted';
  if (post.status !== 'scheduled') return post.status;
  return post.scheduleMode === 'queue' ? 'queue' : 'custom';
}

export const campaignStatusKey = (campaign: Pick<CampaignCardDto, 'status'>): CalendarStatusKey => {
  switch (campaign.status) {
    case 'DRAFT':
      return 'campaign_draft';
    case 'SENDING':
      return 'campaign_sending';
    case 'SENT':
      return 'campaign_sent';
    default:
      return 'campaign_scheduled';
  }
};

/** Drops a post from every day and puts it where it was dropped (the guess the page shows while the move is on its way). */
export function withPostMoved(posts: Record<string, CalendarCard[]>, moved: PostCardDto, zoneDayOf: (at: string) => string): Record<string, CalendarCard[]> {
  const next = Object.fromEntries(Object.entries(posts).map(([key, list]) => [key, list.some(card => card.type === 'post' && card.id === moved.id) ? list.filter(card => !(card.type === 'post' && card.id === moved.id)) : list]));
  if (moved.scheduledAt !== null && moved.calendarAt) {
    const key = zoneDayOf(moved.calendarAt);
    next[key] = [...(next[key] ?? []), moved].sort((a, b) => Date.parse(a.calendarAt ?? '') - Date.parse(b.calendarAt ?? ''));
  }
  return next;
}

export const findPost = (posts: Record<string, CalendarCard[]>, id: string): PostCardDto | null => {
  for (const list of Object.values(posts)) for (const card of list) if (card.type === 'post' && card.id === id) return card;
  return null;
};

export const isValidDayKey = (value: string): boolean => {
  try {
    return formatYmd(parseYmd(value)) === value;
  } catch {
    return false;
  }
};
