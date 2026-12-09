/**
 * The two jobs of a repurpose (TryPost `PollRepurposeSource`, `ProcessRepurposeItem`).
 *
 * Polling: one read of the source account per round, shared by every active repurpose that watches it; each new video of a watched format
 * becomes an item (unique per repurpose and source media id) and a processing job. Videos published before `activatedAt`, and videos Plunk
 * itself published (anti-loop), are skipped. An item left pending by a lost job is queued again after 30 minutes.
 *
 * Processing: the source video is streamed from its address to the bucket (the guard of the block F importer on every hop, a byte cap, no
 * decoding: D4), then one post per destination is created as a draft that owns its own copy of the file; publish mode schedules them now
 * (or asks for approval when the requester needs it), draft mode stops there. The server never reads the video as media.
 */
import {maxContentLength, reservedLength, type SocialNetwork} from '@plunk/shared';
import type {Job} from 'bullmq';
import type {Repurpose, RepurposeItem, SocialAccount} from '@plunk/db';

import {REPURPOSE_BACKOFF_MINUTES, REPURPOSE_POLL_INTERVAL_MINUTES} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {isAiAllowed} from '../ai/AiErrors.js';
import {CaptionAdapter} from '../ai/CaptionAdapter.js';
import {withMediaDeletion} from '../media/DeleteMedia.js';
import {importRemoteFile} from '../media/RemoteMediaImporter.js';
import {notifyApprovalRequested} from '../posts/ApprovalNotifications.js';
import {approvalTransition, requiresApprovalIn} from '../posts/PostApproval.js';
import {createPosts} from '../posts/CreatePosts.js';
import {PostEvents} from '../posts/PostEvents.js';
import {itemOf} from '../posts/PostMedia.js';
import {redactSecrets} from '../publishing/TokenRedactor.js';
import {repurposeQueue} from '../Stage6Queues.js';
import {fetcherFor, SourceFetchError, type SourceFetcher, type SourceFormat, type SourceMedia} from './SourceFetchers.js';
import {assertRunnable} from './Repurposes.js';
import {reconcileRepurposes} from './RepurposeAccountSync.js';

const MINUTE = 60_000;
const STRANDED_AFTER_MINUTES = 30;
const PROCESS_ATTEMPTS = 3;
const TERMINAL = ['published', 'drafted', 'skipped', 'failed'];

export interface PollDeps {
  fetcher?: (account: SocialAccount) => SourceFetcher;
  now?: () => Date;
}

/** A source file that could not be had: the item ends as `download_failed` once the tries run out. */
export class SourceDownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceDownloadError';
  }
}

export const enqueueProcess = (itemId: string, downloadUrl: string, caption: string) =>
  repurposeQueue.add('process-item', {kind: 'process-item', itemId, downloadUrl, caption} as never, {jobId: `repurpose-item-${itemId}`, attempts: PROCESS_ATTEMPTS, backoff: {type: 'exponential', delay: MINUTE}, removeOnComplete: true, removeOnFail: true});

export const enqueuePoll = (socialAccountId: string) =>
  repurposeQueue.add('poll-source', {kind: 'poll-source', socialAccountId}, {jobId: `repurpose-poll-${socialAccountId}`, attempts: 1, removeOnComplete: true, removeOnFail: true});

/** `repurpose:poll`: one job per source account that has a repurpose due, not one per repurpose. */
export async function pollSweep(now = new Date()): Promise<number> {
  await reconcileRepurposes().catch(() => undefined);
  const rows = await prisma.repurpose.findMany({
    where: {status: 'active', sourceSocialAccountId: {not: null}, OR: [{nextPollAt: null}, {nextPollAt: {lte: now}}]},
    select: {sourceSocialAccountId: true},
    distinct: ['sourceSocialAccountId'],
  });
  for (const row of rows) await enqueuePoll(row.sourceSocialAccountId!);
  return rows.length;
}

const mark = (repurposes: Repurpose[], data: Record<string, unknown>) => prisma.repurpose.updateMany({where: {id: {in: repurposes.map(row => row.id)}}, data});

async function recordFailure(repurposes: Repurpose[], error: unknown, now: Date): Promise<void> {
  const throttled = error instanceof SourceFetchError && error.transient;
  const message = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 1000);
  await mark(repurposes, {lastError: message, lastPolledAt: now, nextPollAt: new Date(now.getTime() + (throttled ? REPURPOSE_BACKOFF_MINUTES : REPURPOSE_POLL_INTERVAL_MINUTES) * MINUTE)});
}

async function recordMedia(repurpose: Repurpose, entry: SourceMedia, publishedByUs: Set<string>, urls: Map<string, string | null>, now: Date): Promise<void> {
  const existing = await prisma.repurposeItem.findUnique({where: {repurposeId_sourceMediaId: {repurposeId: repurpose.id, sourceMediaId: entry.id}}});
  const urlOf = async (): Promise<string | null> => {
    if (!urls.has(entry.id)) urls.set(entry.id, entry.downloadUrl ?? (entry.resolveDownloadUrl ? await entry.resolveDownloadUrl() : null));
    return urls.get(entry.id) ?? null;
  };
  if (existing) {
    // A pending item whose job was lost is queued again once it is old enough; one just queued is left alone.
    if (existing.status === 'pending' && existing.createdAt.getTime() <= now.getTime() - STRANDED_AFTER_MINUTES * MINUTE) {
      const url = await urlOf();
      if (!url) await prisma.repurposeItem.update({where: {id: existing.id}, data: {status: 'skipped', reason: 'media_url_missing'}});
      else await enqueueProcess(existing.id, url, entry.caption);
    }
    return;
  }
  const base = {repurposeId: repurpose.id, sourceMediaId: entry.id, sourcePermalink: entry.permalink, sourceCreatedAt: entry.createdAt};
  if (publishedByUs.has(entry.id)) {
    await prisma.repurposeItem.createMany({data: [{...base, status: 'skipped', reason: 'published_via_plunk'}], skipDuplicates: true});
    return;
  }
  const url = await urlOf();
  const created = await prisma.repurposeItem.createMany({data: [{...base, ...(url ? {status: 'pending'} : {status: 'skipped', reason: 'media_url_missing'})}], skipDuplicates: true});
  if (created.count === 1 && url) {
    const item = await prisma.repurposeItem.findUniqueOrThrow({where: {repurposeId_sourceMediaId: {repurposeId: repurpose.id, sourceMediaId: entry.id}}});
    await enqueueProcess(item.id, url, entry.caption);
  }
}

/** `PollRepurposeSource`. */
export async function pollSource(accountId: string, deps: PollDeps = {}): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  const repurposes = await prisma.repurpose.findMany({where: {sourceSocialAccountId: accountId, status: 'active'}});
  if (repurposes.length === 0) return;
  const account = await prisma.socialAccount.findUnique({where: {id: accountId}});
  if (!account || account.status !== 'CONNECTED' || account.disconnectedAt !== null) {
    // Reschedules without erasing the recorded error.
    await mark(repurposes, {nextPollAt: new Date(now.getTime() + REPURPOSE_POLL_INTERVAL_MINUTES * MINUTE)});
    return;
  }
  const formats = [...new Set(repurposes.map(row => row.sourceFormat as SourceFormat))];
  const watermarks = repurposes.map(row => row.activatedAt?.getTime()).filter((time): time is number => time !== undefined);
  let media: SourceMedia[];
  try {
    media = await (deps.fetcher?.(account) ?? fetcherFor(account)).fetch(account, watermarks.length > 0 ? new Date(Math.min(...watermarks)) : null, formats);
  } catch (error) {
    await recordFailure(repurposes, error, now);
    return;
  }
  try {
    const ids = media.map(entry => entry.id);
    const ours = ids.length === 0 ? [] : await prisma.post.findMany({where: {platformPostId: {in: ids}, workspaceId: account.workspaceId, origin: 'plunk'}, select: {platformPostId: true}});
    const publishedByUs = new Set(ours.map(post => post.platformPostId!));
    const urls = new Map<string, string | null>();
    for (const repurpose of repurposes) {
      for (const entry of media) {
        if (entry.format !== repurpose.sourceFormat) continue;
        if (entry.createdAt !== null && repurpose.activatedAt !== null && entry.createdAt.getTime() < repurpose.activatedAt.getTime()) continue;
        await recordMedia(repurpose, entry, publishedByUs, urls, now);
      }
    }
  } catch (error) {
    await recordFailure(repurposes, error, now);
    return;
  }
  await mark(repurposes, {lastError: null, lastPolledAt: now, nextPollAt: new Date(now.getTime() + REPURPOSE_POLL_INTERVAL_MINUTES * MINUTE)});
}

const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The caption fitted to what the network allows (`CaptionAdapter`): untouched when it fits, else shortened by the AI (when configured), else cut at a
 * word boundary (hard when there is none); escaped, since content is stored as markup. The adapter is shared by the destinations of one item so
 * networks with the same limit ask the AI once.
 */
export async function adaptCaption(caption: string, network: SocialNetwork, meta: Record<string, unknown> | null | undefined, adapter: CaptionAdapter = new CaptionAdapter()): Promise<string> {
  const limit = Math.max(1, maxContentLength(network) - reservedLength(network, meta as never));
  return escapeHtml(await adapter.adapt(caption, network, limit));
}

async function deleteItemPosts(item: RepurposeItem, only?: {status: 'draft'}): Promise<void> {
  const posts = await prisma.post.findMany({where: {repurposeItemId: item.id, ...(only ? {status: only.status} : {})}, select: {id: true}});
  if (posts.length === 0) return;
  await withMediaDeletion(async deleter => {
    await deleter.forPosts(posts.map(post => post.id));
    await deleter.tx.post.deleteMany({where: {id: {in: posts.map(post => post.id)}}});
  });
}

async function ownerOf(repurpose: Repurpose): Promise<string | null> {
  if (repurpose.userId) {
    const user = await prisma.user.findUnique({where: {id: repurpose.userId}, select: {id: true}});
    if (user) return user.id;
  }
  return (await prisma.membership.findFirst({where: {workspaceId: repurpose.workspaceId, role: 'OWNER'}, select: {userId: true}}))?.userId ?? null;
}

async function finishHandOff(item: RepurposeItem, postIds: string[], requesterId: string): Promise<void> {
  const pending = await prisma.post.findMany({where: {id: {in: postIds}, status: 'pending_approval'}, select: {id: true}});
  if (pending.length > 0) await notifyApprovalRequested(pending.map(post => post.id), requesterId);
  await prisma.repurposeItem.update({where: {id: item.id}, data: {status: 'published', reason: null, error: null}});
}

/** `ProcessRepurposeItem::handle`: throws (so the job retries) when the file cannot be had; leaves no post behind on a failed attempt. */
export async function processItem(itemId: string, downloadUrl: string, caption: string): Promise<void> {
  const item = await prisma.repurposeItem.findUnique({where: {id: itemId}, include: {repurpose: true}});
  if (!item || TERMINAL.includes(item.status)) return;
  const repurpose = item.repurpose;
  const userId = await ownerOf(repurpose);
  if (userId === null) {
    await prisma.repurposeItem.update({where: {id: item.id}, data: {status: 'failed', reason: 'post_creation_failed'}});
    return;
  }
  // The posts already handed to the publisher (anything but a draft) are never destroyed by a retry.
  const handedOff = await prisma.post.findMany({where: {repurposeItemId: item.id, status: {not: 'draft'}}, select: {id: true}});
  if (handedOff.length > 0) return finishHandOff(item, handedOff.map(post => post.id), userId);
  await deleteItemPosts(item, {status: 'draft'});
  await prisma.repurposeItem.update({where: {id: item.id}, data: {status: 'processing'}});

  const destinations = Array.isArray(repurpose.destinations) ? (repurpose.destinations as unknown as Array<{social_account_id: string; content_type: string; meta?: Record<string, unknown> | null}>) : [];
  const accounts = new Map((await prisma.socialAccount.findMany({where: {workspaceId: repurpose.workspaceId, id: {in: destinations.map(destination => destination.social_account_id)}}})).map(account => [account.id, account]));
  const targets = destinations.flatMap(destination => {
    const account = accounts.get(destination.social_account_id);
    return account ? [{account, destination}] : [];
  });
  if (targets.length === 0) {
    await prisma.repurposeItem.update({where: {id: item.id}, data: {status: 'failed', reason: 'no_usable_destinations'}});
    return;
  }

  const imported = await importRemoteFile(repurpose.workspaceId, {url: downloadUrl, filename: 'video.mp4'}, ['video'], {followRedirects: true, timeoutSeconds: 600});
  if (imported.media === undefined) throw new SourceDownloadError(`Could not download the source video for repurpose item ${item.id}.`);
  const upload = imported.media;
  // After the download, so a retry of a failed download never asks the AI again; the adapter is shared so networks with one limit ask it once.
  // Only a draft (a person reads it before anything goes out) may carry a model-written caption; publish mode only fits and cuts.
  // The workspace gate of every other AI path applies too: a workspace that may not use the AI gets the word-boundary cut and no provider call.
  const adapter = new CaptionAdapter({ai: repurpose.publishMode === 'draft' && (await isAiAllowed(repurpose.workspaceId))});
  const contents: string[] = [];
  for (const target of targets) contents.push(await adaptCaption(caption, target.account.platform as SocialNetwork, target.destination.meta, adapter));

  let postIds: string[];
  try {
    const created = await createPosts(repurpose.workspaceId, userId, {
      status: 'draft',
      created_via: 'repurpose',
      destinations: targets.map((target, index) => ({social_account_id: target.account.id, content_type: target.destination.content_type, content: contents[index]!, media: [{...itemOf(upload), upload_token: upload.uploadToken}], meta: target.destination.meta ?? {}})),
    });
    postIds = created.map(post => post.id);
  } catch (error) {
    await withMediaDeletion(async deleter => void (await deleter.forRows([upload.id])));
    throw error;
  }
  await prisma.post.updateMany({where: {id: {in: postIds}}, data: {repurposeItemId: item.id}});

  if (repurpose.publishMode === 'draft') {
    await prisma.repurposeItem.update({where: {id: item.id}, data: {status: 'drafted', reason: null, error: null}});
    return;
  }
  const needsApproval = await requiresApprovalIn(prisma, repurpose.workspaceId, userId, 'scheduled');
  const now = new Date();
  await prisma.$transaction(async tx => {
    for (const id of postIds) {
      await tx.post.update({
        where: {id},
        data: needsApproval ? {status: 'pending_approval', scheduledAt: null, scheduleMode: null, ...approvalTransition('draft', 'pending_approval', userId)} : {status: 'scheduled', scheduledAt: now, scheduleMode: 'custom'},
      });
    }
  });
  if (!needsApproval) {
    for (const post of await prisma.post.findMany({where: {id: {in: postIds}}})) await PostEvents.emit('post.scheduled', post);
  }
  await finishHandOff(item, postIds, userId);
}

const safeError = (error: unknown, downloadUrl: string): string =>
  redactSecrets((error instanceof Error ? error.message : String(error)).split(downloadUrl).join('[source url]')).slice(0, 1000);

/** The tries ran out (`ProcessRepurposeItem::failed`): a publish-mode item leaves no orphan draft; a draft-mode one keeps its drafts but is not a success. */
export async function failItem(itemId: string, error: unknown, downloadUrl: string): Promise<void> {
  const item = await prisma.repurposeItem.findUnique({where: {id: itemId}, include: {repurpose: {select: {publishMode: true}}}});
  if (!item) return;
  if (item.repurpose.publishMode !== 'draft') await deleteItemPosts(item, {status: 'draft'});
  await prisma.repurposeItem.update({where: {id: item.id}, data: {status: 'failed', reason: error instanceof SourceDownloadError ? 'download_failed' : item.reason, error: safeError(error, downloadUrl)}});
}

export async function runProcess(job: Pick<Job, 'data' | 'attemptsMade' | 'opts'>): Promise<void> {
  const {itemId, downloadUrl, caption} = job.data as {itemId: string; downloadUrl: string; caption: string};
  try {
    await processItem(itemId, downloadUrl, caption);
  } catch (error) {
    if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) await failItem(itemId, error, downloadUrl);
    throw error;
  }
}

export {assertRunnable};
