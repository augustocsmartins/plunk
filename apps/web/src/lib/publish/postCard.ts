import type {PostCardDto} from '@plunk/types';

import {networkLabel} from '../../components/publish/NetworkIcon';
import {wallClockIn} from '../calendar/drop';
import {isImage, isVideo} from '../media/mediaType';

/** The channel a card names: the account's name, else the network's; none without a channel (TryPost `postChannelLabel`). */
export const postChannelLabel = (post: Pick<PostCardDto, 'platform' | 'socialAccount'>): string => {
  if (!post.platform) return '';
  return post.socialAccount?.displayName || post.socialAccount?.username || networkLabel(post.platform);
};

/** When the post went out or is due; none for a draft without a time. */
export const postShownAt = (post: Pick<PostCardDto, 'publishedAt' | 'scheduledAt'>): string | null => post.publishedAt ?? post.scheduledAt ?? null;

/** When the post went out, is due, or was created: the instant the list and the board sort by (`Post::scopeLatestAttempt`). */
export const postAttemptAt = (post: Pick<PostCardDto, 'publishedAt' | 'scheduledAt' | 'createdAt'>): string => postShownAt(post) ?? post.createdAt;

/** The first image or video of the post, shown as the card's thumbnail. */
export const postThumbnail = (post: Pick<PostCardDto, 'media'>): PostCardDto['media'][number] | null => post.media?.find(item => isImage(item) || isVideo(item)) ?? null;

/** Whether the network deleted the post after it was published. A post still publishing is never shown as deleted (`DeletedOnNetworkCardTest`). */
export const isDeletedOnNetwork = (post: Pick<PostCardDto, 'status' | 'publishStatus'>): boolean => post.status === 'published' && post.publishStatus === 'deleted';

/** The post's link on the network, none once the network deleted it. */
export const postPermalink = (post: Pick<PostCardDto, 'status' | 'publishStatus' | 'platformUrl'>): string | null => (isDeletedOnNetwork(post) ? null : (post.platformUrl ?? null));

export type PostDisplayStatus = 'draft' | 'pending_approval' | 'scheduled' | 'publishing' | 'retrying' | 'published' | 'failed' | 'pending_review' | 'deleted_on_network';

/** What a post's badge shows: deleted on the network, in review by the network, else its status. */
export function postDisplayStatus(post: Pick<PostCardDto, 'status' | 'publishStatus'>): PostDisplayStatus {
  if (isDeletedOnNetwork(post)) return 'deleted_on_network';
  if (post.status === 'publishing' && post.publishStatus === 'pending_review') return 'pending_review';
  return post.status;
}

export type StatusTone = 'info' | 'secondary' | 'primary' | 'warning' | 'success' | 'danger';

/** Each status: the label (English source text), its tone, and whether its icon spins so in-flight work never reads as stuck (`usePostStatus`). */
export const STATUS_BADGES: Record<PostDisplayStatus, {label: string; tone: StatusTone; spin?: boolean}> = {
  draft: {label: 'Draft', tone: 'info'},
  pending_approval: {label: 'Pending', tone: 'secondary'},
  scheduled: {label: 'Scheduled', tone: 'primary'},
  publishing: {label: 'Publishing', tone: 'warning', spin: true},
  retrying: {label: 'Retrying', tone: 'warning', spin: true},
  published: {label: 'Published', tone: 'success'},
  failed: {label: 'Failed', tone: 'danger'},
  pending_review: {label: 'In review by the network', tone: 'warning'},
  deleted_on_network: {label: 'Deleted', tone: 'danger'},
};

/** The content types a card flags with a badge: Instagram's Reel and Story (`PLATFORM_CONTENT_TYPE_BADGES`; the other networks come with stage 5). */
const CONTENT_TYPE_BADGES: Record<string, Record<string, string>> = {INSTAGRAM: {instagram_reel: 'Reel', instagram_story: 'Story'}};

export const contentTypeBadge = (platform: string | null, contentType: string | null): string | null => (platform && contentType ? (CONTENT_TYPE_BADGES[platform]?.[contentType] ?? null) : null);

/** A count shortened the same in every language: 1,500 reads "1.5K" (TryPost `formatNumberCompact`, always `en-US`). */
export const formatCompactCount = (value: number, digits = 1): string => new Intl.NumberFormat('en-US', {notation: 'compact', compactDisplay: 'short', maximumFractionDigits: digits}).format(value);

/** The text a card shows: the post's own, with its line breaks, or none. */
export const postPreview = (post: Pick<PostCardDto, 'content'>): string => post.content?.trim() ?? '';

/** The replies of a post's thread (stage 4: the Instagram first comment) with their own text and media, as the composer previews them. */
export interface ThreadReply {
  text: string;
  media: PostCardDto['media'];
}

export function postThreadOf(post: Pick<PostCardDto, 'meta'>): ThreadReply[] {
  const replies = post.meta?.thread_replies;
  if (!Array.isArray(replies)) return [];
  return replies.flatMap(reply => {
    if (reply === null || typeof reply !== 'object') return [];
    const row = reply as {text?: unknown; content?: unknown; media?: unknown};
    const text = typeof row.text === 'string' ? row.text : typeof row.content === 'string' ? row.content : '';
    const media = Array.isArray(row.media) ? (row.media as PostCardDto['media']) : [];
    return text.trim() === '' && media.length === 0 ? [] : [{text, media}];
  });
}

/** Whether a post of the list is editable: a draft or a scheduled post (a post past `scheduled` can only be viewed). */
export const isEditablePost = (post: Pick<PostCardDto, 'status'>): boolean => post.status === 'draft' || post.status === 'scheduled' || post.status === 'pending_approval';

/** How long ago an instant was, in the reader's language ("2 hours ago"), as the card's "Created by" line says it (TryPost `diffForHumans`). */
export function relativeTime(at: string, locale: string, now: Date = new Date()): string {
  const seconds = Math.round((Date.parse(at) - now.getTime()) / 1000);
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [['year', 31_536_000], ['month', 2_592_000], ['week', 604_800], ['day', 86_400], ['hour', 3_600], ['minute', 60]];
  const format = new Intl.RelativeTimeFormat(locale, {numeric: 'auto'});
  for (const [unit, size] of units) if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  return format.format(0, 'second');
}

/** The heading of a day of the list: Today, Tomorrow, Yesterday, else the weekday and date, all in the display zone (TryPost `DayHeading`). */
export function dayHeading(dayKey: string, zone: string, locale: string, now: Date = new Date()): {kind: 'today' | 'tomorrow' | 'yesterday'} | {kind: 'date'; text: string} {
  const base = new Date(`${wallClockIn(now, zone).date}T12:00:00Z`).getTime();
  const day = new Date(`${dayKey}T12:00:00Z`).getTime();
  const diff = Math.round((day - base) / 86_400_000);
  if (diff === 0) return {kind: 'today'};
  if (diff === 1) return {kind: 'tomorrow'};
  if (diff === -1) return {kind: 'yesterday'};
  return {kind: 'date', text: new Intl.DateTimeFormat(locale, {timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', ...(new Date(day).getUTCFullYear() === new Date(base).getUTCFullYear() ? {} : {year: 'numeric'})}).format(new Date(day))};
}
