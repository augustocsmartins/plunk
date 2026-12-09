import {Prisma} from '@plunk/db';
import type {Post, SocialAccount} from '@plunk/db';
import {blocksDeletion, type PostStatusValue} from '@plunk/shared';
import type {PostCardDto, PostCardLabel, PostMediaItem, PublishChannelSummary} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {FACEBOOK_COVER_FAILURE, FACEBOOK_COVER_WARNING} from '../publishing/FacebookCover.js';
import {thumbnailWarningOf, YOUTUBE_THUMBNAIL_WARNING} from '../publishing/YouTubeCover.js';
import {COMMENT_SKIPPED} from '../publishing/InstagramPublisher.js';
import {toPostDto} from './PostDto.js';
import {contextOf, instagramCommentIsUnconfirmed, publishedSegments} from '../publishing/PublishCheckpoint.js';
import {hasPostingSchedule, readSchedule} from './ReflowQueue.js';
import {isRetryable} from './RetryFailedPost.js';

/** Statuses a post is "sent" in (`BuildPublishPageProps::SENT_STATUSES`) and "in the queue" in (`QUEUE_STATUSES`). */
export const SENT_STATUSES: PostStatusValue[] = ['published', 'failed'];
export const QUEUE_STATUSES: PostStatusValue[] = ['scheduled', 'publishing'];

const statuses = (values: readonly string[]): Prisma.Sql => Prisma.sql`${[...values]}::"PostStatus"[]`;
export const statusIn = (values: readonly string[]): Prisma.Sql => Prisma.sql`p."status" = ANY(${statuses(values)})`;

export interface CardFilter {
  workspaceId: string;
  /** Null reads every channel (and drafts without one). */
  channelIds: string[] | null;
  labelIds: string[];
  untagged: boolean;
  /** A requester: another member's pending request is hidden from them (`scopeVisiblePendingApprovalsFor`). Null or absent reads every one. */
  viewerId?: string | null;
}

const labelled = (labelIds: string[] | null) =>
  Prisma.sql`EXISTS (SELECT 1 FROM "post_workspace_label" pl JOIN "workspace_labels" wl ON wl."id" = pl."labelId" WHERE pl."postId" = p."id" AND wl."deletedAt" IS NULL${labelIds ? Prisma.sql` AND pl."labelId" = ANY(${labelIds})` : Prisma.empty})`;

/** The conditions of a card list: the workspace, the channels and the label filter (`scopeOnChannels`, `scopeMatchingLabelFilter`). Aliases the table as `p`. */
export function cardConditions(filter: CardFilter): Prisma.Sql[] {
  const conditions = [Prisma.sql`p."workspaceId" = ${filter.workspaceId}`];
  if (filter.channelIds !== null) conditions.push(Prisma.sql`p."socialAccountId" = ANY(${filter.channelIds})`);
  const any: Prisma.Sql[] = [];
  if (filter.labelIds.length > 0) any.push(labelled(filter.labelIds));
  if (filter.untagged) any.push(Prisma.sql`NOT ${labelled(null)}`);
  if (any.length > 0) conditions.push(Prisma.sql`(${Prisma.join(any, ' OR ')})`);
  if (filter.viewerId) conditions.push(Prisma.sql`(p."status" <> 'pending_approval' OR p."approvalRequestedBy" = ${filter.viewerId} OR (p."approvalRequestedBy" IS NULL AND p."userId" = ${filter.viewerId}))`);
  return conditions;
}

const channelSelect = {id: true, platform: true, username: true, displayName: true, avatarUrl: true, status: true, timezone: true, postingSchedule: true} as const;
type ChannelRow = Pick<SocialAccount, 'id' | 'platform' | 'username' | 'displayName' | 'avatarUrl' | 'status' | 'timezone' | 'postingSchedule'>;
export const CHANNEL_SUMMARY_SELECT = channelSelect;

/** A channel as the cards and filters show it: identity, health and whether it has posting times, never its posting schedule or tokens. */
export function channelSummary(account: ChannelRow): PublishChannelSummary {
  return {
    id: account.id,
    platform: account.platform as PublishChannelSummary['platform'],
    username: account.username,
    displayName: account.displayName,
    avatarUrl: account.avatarUrl,
    status: account.status,
    timezone: account.timezone,
    hasPostingSchedule: hasPostingSchedule({schedule: readSchedule(account.postingSchedule)}),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** What the card shows of a failed post: the category and when it failed, nothing else of the context (`PostCardResource`). */
function failureOf(context: unknown): PostCardDto['failure'] {
  if (!isRecord(context)) return null;
  const rest = Object.keys(context).filter(key => key !== COMMENT_SKIPPED && key !== 'media_warnings' && key !== FACEBOOK_COVER_WARNING && key !== FACEBOOK_COVER_FAILURE && key !== YOUTUBE_THUMBNAIL_WARNING);
  if (rest.length === 0) return null;
  return {category: typeof context.category === 'string' ? context.category : null, failedAt: typeof context.failed_at === 'string' ? context.failed_at : null};
}

export interface CardOptions {
  /** The calendar places the card at this instant. */
  calendarAt?: (post: Post) => Date | null;
}

/**
 * The cards of the given posts in the same order, in four queries whatever their number: posts with labels, channel and author,
 * and the size of each group (no N+1; `PostCardPrivacyTest` and `PublishPageTest` count the queries).
 */
export async function loadCards(workspaceId: string, postIds: string[], options: CardOptions = {}): Promise<PostCardDto[]> {
  if (postIds.length === 0) return [];
  const rows = await prisma.post.findMany({
    where: {workspaceId, id: {in: postIds}},
    include: {
      labels: {where: {label: {deletedAt: null}}, select: {labelId: true, label: {select: {id: true, name: true, color: true}}}},
      socialAccount: {select: channelSelect},
      user: {select: {id: true, email: true}},
      approvalRequester: {select: {id: true, email: true}},
    },
  });
  const groupIds = [...new Set(rows.map(row => row.postGroupId).filter((id): id is string => id !== null))];
  const sizes = new Map(
    groupIds.length === 0 ? [] : (await prisma.post.groupBy({by: ['postGroupId'], where: {workspaceId, postGroupId: {in: groupIds}}, _count: {_all: true}})).map(group => [group.postGroupId, group._count._all] as const),
  );
  const byId = new Map(rows.map(row => [row.id, row]));
  return postIds.flatMap(id => {
    const row = byId.get(id);
    if (!row) return [];
    const {socialAccount, user, labels, approvalRequester, ...post} = row;
    const dto = toPostDto({...post, labels: labels.map(label => ({labelId: label.labelId}))});
    const cardLabels: PostCardLabel[] = labels.map(label => label.label).sort((a, b) => a.name.localeCompare(b.name));
    const at = options.calendarAt ? options.calendarAt(post as Post) : null;
    return [
      {
        ...dto,
        media: Array.isArray(post.media) ? (post.media as unknown as PostMediaItem[]) : [],
        type: 'post' as const,
        labels: cardLabels,
        socialAccount: socialAccount ? channelSummary(socialAccount) : null,
        author: user ? {id: user.id, email: user.email} : null,
        approvalRequester: post.status === 'pending_approval' && (approvalRequester ?? user) ? {id: (approvalRequester ?? user)!.id, email: (approvalRequester ?? user)!.email} : null,
        groupPostsCount: post.postGroupId ? (sizes.get(post.postGroupId) ?? 1) : 1,
        canDelete: !blocksDeletion({status: post.status, publishStatus: post.publishStatus}),
        retryAt: post.retryAt?.toISOString() ?? null,
        canRetry: isRetryable(post) && !(instagramCommentIsUnconfirmed(contextOf(post.errorContext)) && publishedSegments(contextOf(post.errorContext)).length === 0),
        retryAsksCommentCheck: isRetryable(post) && instagramCommentIsUnconfirmed(contextOf(post.errorContext)) && publishedSegments(contextOf(post.errorContext)).length > 0,
        failure: failureOf(post.errorContext),
        instagramCommentSkipped: isRecord(post.errorContext) && post.errorContext[COMMENT_SKIPPED] === true,
        facebookCoverWarning: isRecord(post.errorContext) && post.errorContext[FACEBOOK_COVER_WARNING] === true,
        youtubeThumbnailWarning: isRecord(post.errorContext) ? thumbnailWarningOf(post.errorContext) : null,
        calendarAt: at?.toISOString() ?? null,
      },
    ];
  });
}

/** When a card sits on the calendar: a sent post at the time it went out, any other at its schedule (`BuildCalendarPageProps::calendarAt`). */
export const calendarAt = (post: Pick<Post, 'status' | 'publishedAt' | 'scheduledAt'>): Date | null =>
  (SENT_STATUSES as string[]).includes(post.status) && post.publishedAt ? post.publishedAt : post.scheduledAt;
