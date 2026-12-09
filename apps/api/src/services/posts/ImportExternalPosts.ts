/**
 * Brings the posts that were made on a network outside Plunk into the workspace (TryPost `ImportExternalPosts`). The discovery of block D stores
 * every publication it sees; this turns the newest unlinked ones into `Post` rows with `origin = network`, published, so the calendar, the
 * post list and the results show them. A publication that is really one of our own posts is linked to it instead (by remote id, or, for the
 * networks that only give a provisional id at publish time, by the same text inside a time window), never imported twice.
 *
 * User decision (block G): the media of an imported post is NOT downloaded or copied to the bucket. Only references are kept, in `meta.imported`:
 * the network link, the cover address the network returned, the kind of content and the number of items when known. The screen draws the cover
 * from that address and falls back to a placeholder with the link.
 */
import {displayTextFor, isCaptionless, type SocialNetwork} from '@plunk/shared';
import type {AnalyticsPublication, Prisma, SocialAccount} from '@plunk/db';

import {EXTERNAL_POSTS_IMPORT_LIMIT, EXTERNAL_POSTS_MATCH_WINDOW_MINUTES, POST_HISTORY_RETENTION_DAYS} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {isIncludedInAnalytics} from '../analytics/CollectorRegistry.js';

type Tx = Prisma.TransactionClient;
const MINUTE = 60_000;
const DAY = 86_400_000;
/** TryPost: a truncated excerpt (ending in an ellipsis) matches when at least this much of it is the start of our text. */
const MIN_TRUNCATED_MATCH_LENGTH = 20;
/** Networks that give only a provisional id when a post is made, so a post of ours is recognised by what it said and when. */
const PROVISIONAL_ID_PLATFORMS = ['INSTAGRAM', 'TIKTOK'];

/** The content type of a post imported from a publication (TryPost `ContentType::fromPublication`). */
export function contentTypeFromPublication(platform: string, publicationType: string, hasPollOptions = false): string {
  switch (platform) {
    case 'INSTAGRAM':
      return publicationType === 'story' ? 'instagram_story' : publicationType === 'video' || publicationType === 'reel' ? 'instagram_reel' : 'instagram_feed';
    case 'FACEBOOK':
      return publicationType === 'reel' ? 'facebook_reel' : publicationType === 'story' ? 'facebook_story' : 'facebook_post';
    case 'THREADS':
      return publicationType === 'poll' && hasPollOptions ? 'threads_poll' : 'threads_post';
    case 'TIKTOK':
      return publicationType === 'image' || publicationType === 'carousel' ? 'tiktok_photo' : 'tiktok_video';
    case 'YOUTUBE':
      return publicationType === 'short' ? 'youtube_short' : 'youtube_video';
    case 'PINTEREST':
      return publicationType === 'video' ? 'pinterest_video_pin' : publicationType === 'carousel' ? 'pinterest_carousel' : 'pinterest_pin';
    default:
      return 'telegram_post';
  }
}

const compatible = (type: string): string[] =>
  type === 'instagram_feed' || type === 'instagram_reel' ? ['instagram_feed', 'instagram_reel'] : type === 'tiktok_video' || type === 'tiktok_photo' ? ['tiktok_video', 'tiktok_photo'] : [type];

const squish = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** What two texts must agree on to be the same post (TryPost `sameText`). */
function sameText(content: string, text: string, platform: string, captionless: boolean): boolean {
  const sent = captionless ? '' : squish(displayTextFor(content, platform as SocialNetwork));
  if (sent === '') return text === '' && platform === 'INSTAGRAM';
  if (sent === text) return true;
  const truncated = text.replace(/(\.\.\.|…)\s*$/, '').trim();
  return truncated !== text && [...truncated].length >= MIN_TRUNCATED_MATCH_LENGTH && sent.startsWith(truncated);
}

const preview = (publication: AnalyticsPublication): Record<string, unknown> => (publication.previewMetadata !== null && typeof publication.previewMetadata === 'object' && !Array.isArray(publication.previewMetadata) ? (publication.previewMetadata as Record<string, unknown>) : {});

/** The references an imported post keeps instead of media (never a file). */
export function importedReferences(publication: AnalyticsPublication): Record<string, unknown> {
  const meta = preview(publication);
  const cover = [meta.thumbnail_url, meta.cover_url, meta.image_url].find((value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value));
  const count = typeof meta.media_count === 'number' ? meta.media_count : undefined;
  return {imported: {permalink: publication.permalink ?? null, cover_url: cover ?? null, content_type: publication.contentType, ...(count !== undefined ? {media_count: count} : {})}};
}

async function newestUnlinked(account: SocialAccount, limit: number, stories: boolean): Promise<string[]> {
  const rows = await prisma.analyticsPublication.findMany({
    where: {
      workspaceId: account.workspaceId,
      socialAccountId: account.id,
      availability: 'available',
      postId: null,
      postDismissedAt: null,
      providerPublishedAt: {gte: new Date(Date.now() - POST_HISTORY_RETENTION_DAYS * DAY)},
      contentType: stories ? 'story' : {not: 'story'},
    },
    orderBy: [{providerPublishedAt: 'desc'}, {id: 'desc'}],
    take: limit,
    select: {id: true},
  });
  return rows.map(row => row.id);
}

/** A post of ours that was published under this remote id. */
const postPublishedUnder = (tx: Tx, account: SocialAccount, remoteId: string) =>
  tx.post.findFirst({where: {socialAccountId: account.id, workspaceId: account.workspaceId, platformPostId: remoteId}, include: {analyticsPublication: {select: {id: true}}}});

async function isThreadSegment(tx: Tx, account: SocialAccount, remoteId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{id: string}>>`SELECT "id" FROM "posts" WHERE "socialAccountId" = ${account.id} AND "threadReplyIds" @> ${JSON.stringify([remoteId])}::jsonb LIMIT 1`;
  return rows.length > 0;
}

/**
 * A post of ours that this publication is, found by text and time on the networks with a provisional id. One match, published and with text:
 * the publication adopts it (its remote id becomes the real one). Anything ambiguous is left alone (not imported), as in TryPost.
 */
async function claimedBySentPost(tx: Tx, account: SocialAccount, publication: AnalyticsPublication): Promise<boolean> {
  if (EXTERNAL_POSTS_MATCH_WINDOW_MINUTES < 1 || !PROVISIONAL_ID_PLATFORMS.includes(account.platform)) return false;
  const text = squish(publication.excerpt ?? '');
  const at = publication.providerPublishedAt.getTime();
  const interval = {gte: new Date(at - EXTERNAL_POSTS_MATCH_WINDOW_MINUTES * MINUTE), lte: new Date(at + EXTERNAL_POSTS_MATCH_WINDOW_MINUTES * MINUTE)};
  const candidates = await tx.post.findMany({
    where: {
      socialAccountId: account.id,
      workspaceId: account.workspaceId,
      origin: 'plunk',
      contentType: {in: compatible(contentTypeFromPublication(account.platform, publication.contentType))},
      OR: [
        {publishStatus: 'published', publishedAt: interval},
        ...(account.platform === 'INSTAGRAM' ? [{publishStatus: {in: ['publishing', 'retrying'] as Array<'publishing' | 'retrying'>}, publicationUpdatedAt: interval}] : []),
      ],
      AND: [{OR: [{analyticsPublication: null}, {analyticsPublication: {origin: 'plunk', providerSyncedAt: null}}]}],
    },
    include: {analyticsPublication: {select: {id: true, remoteId: true}}},
    take: 50,
  });
  const targets = candidates.filter(post => !(account.platform === 'TIKTOK' && /^\d+$/.test(post.platformPostId ?? '')) && sameText(post.content ?? '', text, account.platform, post.contentType !== null && isCaptionless(post.contentType as never)));
  if (targets.length === 0) return false;
  // Ambiguous, empty-texted or not yet published: not imported, not linked (the next run looks again).
  if (targets.length > 1 || text === '' || targets.some(target => target.publishStatus !== 'published')) return true;
  const target = targets[0]!;
  if (target.analyticsPublication) return true;
  await tx.analyticsPublication.update({where: {id: publication.id}, data: {postId: target.id}});
  await tx.post.update({where: {id: target.id}, data: {platformPostId: publication.remoteId, platformUrl: publication.permalink ?? target.platformUrl, publicationUpdatedAt: new Date()}});
  return true;
}

async function importOne(account: SocialAccount, publicationId: string): Promise<string | null> {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "analytics_publications" WHERE "id" = ${publicationId} FOR UPDATE`;
    const publication = await tx.analyticsPublication.findUnique({where: {id: publicationId}});
    if (!publication || publication.postId !== null || publication.postDismissedAt !== null || publication.availability !== 'available') return null;

    const own = await postPublishedUnder(tx, account, publication.remoteId);
    if (own) {
      if (!own.analyticsPublication) await tx.analyticsPublication.update({where: {id: publication.id}, data: {postId: own.id}});
      return null;
    }
    if (await isThreadSegment(tx, account, publication.remoteId)) return null;
    if (await claimedBySentPost(tx, account, publication)) return null;

    const options = (publication.providerMetadata as {poll?: {options?: unknown[]}} | null)?.poll?.options;
    const contentType = contentTypeFromPublication(account.platform, publication.contentType, Array.isArray(options) && options.length > 0);
    const post = await tx.post.create({
      data: {
        workspaceId: account.workspaceId,
        postGroupId: crypto.randomUUID(),
        userId: null,
        content: (publication.excerpt ?? '').trim(),
        media: [],
        status: 'published',
        origin: 'network',
        publishedAt: publication.providerPublishedAt,
        socialAccountId: account.id,
        platform: account.platform,
        platformName: account.displayName,
        platformUsername: account.username,
        platformAvatar: account.avatarUrl,
        contentType,
        publishStatus: 'published',
        platformPostId: publication.remoteId,
        platformUrl: publication.permalink,
        meta: {...importedReferences(publication), ...(contentType === 'threads_poll' && Array.isArray(options) ? {poll: {options}} : {})} as Prisma.InputJsonValue,
      },
    });
    await tx.analyticsPublication.update({where: {id: publication.id}, data: {postId: post.id}});
    return post.id;
  });
}

/** Imports the newest unlinked publications of the account (`EXTERNAL_POSTS_IMPORT_LIMIT` per run, stories counted apart); returns the ids of the posts created. */
export async function importExternalPosts(account: SocialAccount): Promise<string[]> {
  if (EXTERNAL_POSTS_IMPORT_LIMIT < 1 || !isIncludedInAnalytics(account.platform)) return [];
  const ids = [...(await newestUnlinked(account, EXTERNAL_POSTS_IMPORT_LIMIT, false)), ...(await newestUnlinked(account, EXTERNAL_POSTS_IMPORT_LIMIT, true))];
  const created: string[] = [];
  for (const id of ids) {
    try {
      const postId = await importOne(account, id);
      if (postId !== null) created.push(postId);
    } catch {
      // One publication that cannot be imported never stops the others; the next run tries it again.
    }
  }
  return created;
}

/** Hides a publication from the import for good (the "do not import" action on an external post card). */
export async function dismissPublication(workspaceId: string, publicationId: string): Promise<boolean> {
  const result = await prisma.analyticsPublication.updateMany({where: {id: publicationId, workspaceId, postId: null}, data: {postDismissedAt: new Date()}});
  return result.count > 0;
}
