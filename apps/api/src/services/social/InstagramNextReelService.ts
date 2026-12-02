import {loadInstagramConfig} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';

import {instagramAdapterForAccount} from './InstagramAdapter.js';
import {getInstagramAutomationOwner} from './InstagramAutomationOwnership.js';
import {decryptSocialToken} from './socialTokenCrypto.js';

export type InstagramReconciliationScope = Parameters<typeof getInstagramAutomationOwner>[1] & {ownerEpoch: number};

const BINDING_BATCH_SIZE = 50;
const MEDIA_PAGE_SIZE = 25;

/** Resolve the first Reel for each current published version, once, under the account's ownership lock. */
export async function bindInstagramNextReels(scope: InstagramReconciliationScope): Promise<number> {
  const config = loadInstagramConfig();
  if (!config) return 0;
  const owner = await prisma.$transaction(tx => getInstagramAutomationOwner(tx, scope, 'match'));
  if (!owner?.account.accessToken) return 0;

  const adapter = instagramAdapterForAccount(config, owner.account);
  if (!adapter) return 0;
  const token = decryptSocialToken(owner.account.accessToken, config.tokenEncryptionKey);
  let bindingCursor: string | undefined;
  let bound = 0;
  for (;;) {
    const pending = await prisma.instagramNextReelBinding.findMany({
      where: {
        socialAccountId: scope.socialAccountId, boundAt: null, mediaId: null,
        ...(bindingCursor ? {id: {gt: bindingCursor}} : {}),
        workflowVersion: {publishedFor: {is: {workspaceId: scope.workspaceId, triggerType: 'INSTAGRAM'}}},
      },
      orderBy: {id: 'asc'},
      take: BINDING_BATCH_SIZE,
      select: {id: true, armedAt: true},
    });
    if (!pending.length) return bound;
    bindingCursor = pending[pending.length - 1]!.id;
    const earliest = Math.min(...pending.map(binding => binding.armedAt.getTime()));
    const choices = new Map<string, {id: string; time: number}>();
    let after: string | undefined;

    // Media pages are newest first. Keep only one choice per binding, including equal-time Reels on later pages.
    for (;;) {
      const page = await adapter.listMedia(token, scope.platformUserId, {after, limit: MEDIA_PAGE_SIZE});
      let reachedArmingTime = false;
      for (const media of page.data) {
        const time = Date.parse(media.timestamp ?? '');
        if (!Number.isFinite(time)) continue;
        if (time <= earliest) reachedArmingTime = true;
        if (media.media_product_type !== 'REELS' || time <= earliest) continue;
        for (const binding of pending) {
          if (time <= binding.armedAt.getTime()) continue;
          const best = choices.get(binding.id);
          if (!best || time < best.time || (time === best.time && media.id < best.id)) {
            choices.set(binding.id, {id: media.id, time});
          }
        }
      }
      if (!page.nextCursor || reachedArmingTime) break;
      after = page.nextCursor;
    }

    if (!choices.size) continue;
    const count = await prisma.$transaction(async tx => {
      if (!await getInstagramAutomationOwner(tx, scope, 'match')) return null;
      let updated = 0;
      for (const [id, media] of choices) {
        const result = await tx.instagramNextReelBinding.updateMany({
          where: {
            id, boundAt: null, mediaId: null,
            workflowVersion: {publishedFor: {is: {workspaceId: scope.workspaceId, triggerType: 'INSTAGRAM'}}},
          },
          data: {mediaId: media.id, boundAt: new Date()},
        });
        updated += result.count;
      }
      return updated;
    }, {timeout: 15_000});
    if (count === null) return bound;
    bound += count;
  }
}

export type PublishedReel = {workspaceId: string; socialAccountId: string; mediaId: string; publishedAt: Date};

/**
 * A Reel that Plunk itself just published is the "next Reel" of every automation armed on that account before it went out:
 * the binding takes its media id at once, without waiting for the reconciliation sweep to list the account's media. The
 * sweep still binds Reels published elsewhere, and still sees this one if it ran first (a bound binding is never rebound).
 * Runs under the account's ownership lock, so a channel that is off or owned by another workspace binds nothing.
 */
export async function bindPublishedReel(reel: PublishedReel): Promise<number> {
  const account = await prisma.socialAccount.findFirst({
    where: {id: reel.socialAccountId, workspaceId: reel.workspaceId, platform: 'INSTAGRAM'},
    select: {platformUserId: true},
  });
  if (!account) return 0;
  return prisma.$transaction(async tx => {
    const owner = await getInstagramAutomationOwner(tx, {workspaceId: reel.workspaceId, socialAccountId: reel.socialAccountId, platformUserId: account.platformUserId}, 'match');
    if (!owner) return 0;
    const {count} = await tx.instagramNextReelBinding.updateMany({
      where: {
        socialAccountId: reel.socialAccountId, boundAt: null, mediaId: null, armedAt: {lt: reel.publishedAt},
        workflowVersion: {publishedFor: {is: {workspaceId: reel.workspaceId, triggerType: 'INSTAGRAM'}}},
      },
      data: {mediaId: reel.mediaId, boundAt: new Date()},
    });
    return count;
  }, {timeout: 15_000});
}

/** Whether a publication goes out as a Reel: the Reel type, or a feed post that is a single video (Instagram publishes it as a Reel). */
export function publishesAsReel(post: {contentType: string | null; media: unknown}): boolean {
  if (post.contentType === 'instagram_reel') return true;
  if (post.contentType !== 'instagram_feed' || !Array.isArray(post.media) || post.media.length !== 1) return false;
  const item = post.media[0] as {type?: unknown; mime_type?: unknown} | null;
  return item?.type === 'video' || (typeof item?.mime_type === 'string' && item.mime_type.startsWith('video/'));
}
