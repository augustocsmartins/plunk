/**
 * Repurpose: videos published on a source account (Instagram or Facebook) are replicated onto other channels (TryPost `Repurpose`,
 * `CreateRepurpose`, `UpdateRepurpose`, `ActivateRepurpose`, `PauseRepurpose`, `ResumeRepurpose`, `DisableRepurpose`, `DeleteRepurpose`,
 * `RepurposeRules`, `RepurposeTransition`, `SourceIsFree`, `SourceIsNotADestination`). The lifecycle is draft, active, paused, disabled; every
 * transition reads the stored status under a row lock, never the copy the caller holds.
 */
import {Prisma, type Repurpose, type SocialAccount} from '@plunk/db';
import {CONTENT_TYPES, contentTypeNetwork, isCompatibleWith, isContentType, isUuid, requiredMetaViolation, supportsVideo, type ContentType, type SocialNetwork} from '@plunk/shared';
import type {RepurposeDestination, RepurposeDto, RepurposeItemDto, RepurposePublishMode, RepurposeSourceFormat, RepurposeStatus} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound, ValidationError} from '../../exceptions/index.js';
import {isSourcePlatform, SOURCE_FORMATS} from './SourceFetchers.js';

type Json = Record<string, unknown>;
type Tx = Prisma.TransactionClient;

/** English texts of the repurpose error keys (TryPost `repurposes.errors.*`); the web translates them through its own catalog. */
export const REPURPOSE_MESSAGES: Record<string, string> = {
  source_already_used: 'This account and format are already being repurposed.',
  destination_is_source: 'A channel cannot repurpose into itself.',
  only_idle_activates: 'Only a draft or a turned off repurpose can be activated.',
  only_active_pauses: 'Only an active repurpose can be paused.',
  only_paused_resumes: 'Only a paused repurpose can be resumed.',
  only_running_disables: 'Only an active or paused repurpose can be turned off.',
  source_missing: 'Choose the account to watch.',
  source_unusable: 'The account to watch is not connected. Reconnect it first.',
  source_unavailable: 'This account cannot be watched.',
  destinations_required: 'Add at least one destination.',
  destination_unavailable: 'A destination is not available in this workspace.',
  destination_not_supported: 'This channel cannot receive repurposed videos.',
  destination_needs_video: 'This format cannot carry a video.',
  invalid_value: 'The selected value is invalid.',
  required_meta: 'This destination needs more details before it can publish.',
};

const encode = (row: {createdAt: Date; id: string}): string => Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString('base64url');
/** Keyset of a newest-first list: `(createdAt, id)` before the cursor. */
function before(cursor: string | undefined): {OR: Array<Record<string, unknown>>} | Record<string, never> {
  if (!cursor) return {};
  const [iso, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const at = new Date(iso ?? '');
  return Number.isNaN(at.getTime()) || !isUuid(id) ? {} : {OR: [{createdAt: {lt: at}}, {createdAt: at, id: {lt: id}}]};
}

const refuse = (field: string, key: string, message?: string): never => {
  const text = message ?? REPURPOSE_MESSAGES[key] ?? key;
  throw new ValidationError([{field, message: text, code: key}], text);
};

const destinationsOf = (repurpose: Pick<Repurpose, 'destinations'>): RepurposeDestination[] => (Array.isArray(repurpose.destinations) ? (repurpose.destinations as unknown as RepurposeDestination[]) : []);

export const toRepurposeDto = (row: Repurpose): RepurposeDto => ({
  id: row.id,
  source_social_account_id: row.sourceSocialAccountId,
  source_format: row.sourceFormat as RepurposeSourceFormat,
  publish_mode: row.publishMode as RepurposePublishMode,
  destinations: destinationsOf(row),
  status: row.status as RepurposeStatus,
  paused_reason: (row.pausedReason as RepurposeDto['paused_reason']) ?? null,
  activated_at: row.activatedAt?.toISOString() ?? null,
  last_polled_at: row.lastPolledAt?.toISOString() ?? null,
  last_error: row.lastError,
  created_at: row.createdAt.toISOString(),
});

export async function findRepurpose(workspaceId: string, id: string): Promise<Repurpose> {
  const row = isUuid(id) ? await prisma.repurpose.findFirst({where: {id, workspaceId}}) : null;
  if (!row) throw new NotFound('Repurpose');
  return row;
}

/** `dependsOn`: the source or one of the destinations. */
export const dependsOn = (repurpose: Pick<Repurpose, 'sourceSocialAccountId' | 'destinations'>, accountId: string): boolean =>
  repurpose.sourceSocialAccountId === accountId || destinationsOf(repurpose).some(destination => destination.social_account_id === accountId);

async function accountsOf(db: Pick<Tx, 'socialAccount'>, workspaceId: string, ids: string[]): Promise<Map<string, SocialAccount>> {
  const rows = ids.length === 0 ? [] : await db.socialAccount.findMany({where: {workspaceId, id: {in: ids}}});
  return new Map(rows.map(row => [row.id, row]));
}

/** The source of a repurpose: an account of the workspace on a network we can read videos from. */
export async function validateSource(workspaceId: string, sourceId: unknown): Promise<SocialAccount> {
  const account = isUuid(sourceId) ? (await accountsOf(prisma, workspaceId, [sourceId])).get(sourceId) : undefined;
  if (!account || !isSourcePlatform(account.platform)) return refuse('source_social_account_id', 'source_unavailable');
  return account;
}

/** `SourceIsFree`: one repurpose per source account and watched format in a workspace. */
export async function assertSourceFree(db: Pick<Tx, 'repurpose'>, workspaceId: string, sourceId: string | null, format: string, ignoreId?: string): Promise<void> {
  if (sourceId === null) return;
  const taken = await db.repurpose.findFirst({where: {workspaceId, sourceSocialAccountId: sourceId, sourceFormat: format, ...(ignoreId ? {id: {not: ignoreId}} : {})}, select: {id: true}});
  if (taken) refuse('source_social_account_id', 'source_already_used');
}

/** `SourceIsNotADestination`: one error per offending destination. */
export function assertSourceIsNotDestination(destinations: RepurposeDestination[], sourceId: string | null): void {
  if (sourceId === null) return;
  const errors = destinations.flatMap((destination, index) => (destination.social_account_id === sourceId ? [{field: `destinations.${index}.social_account_id`, message: REPURPOSE_MESSAGES.destination_is_source!, code: 'destination_is_source'}] : []));
  if (errors.length > 0) throw new ValidationError(errors, REPURPOSE_MESSAGES.destination_is_source);
}

/** `RepurposeRules::destinations`: each destination is a channel of the workspace that can take a video, with a content type of its network. */
export async function normalizeDestinations(workspaceId: string, raw: unknown): Promise<RepurposeDestination[]> {
  if (!Array.isArray(raw)) return refuse('destinations', 'invalid_value');
  const ids = raw.flatMap(entry => (entry !== null && typeof entry === 'object' && isUuid((entry as Json).social_account_id) ? [(entry as Json).social_account_id as string] : []));
  const accounts = await accountsOf(prisma, workspaceId, ids);
  return raw.map((entry, index) => {
    const destination = (entry !== null && typeof entry === 'object' ? entry : {}) as Json;
    const field = `destinations.${index}`;
    const account = isUuid(destination.social_account_id) ? accounts.get(destination.social_account_id) : undefined;
    if (!account) return refuse(`${field}.social_account_id`, 'destination_unavailable');
    const network = account.platform as SocialNetwork;
    const type = destination.content_type;
    if (typeof type !== 'string' || !isContentType(type) || !(CONTENT_TYPES as readonly string[]).includes(type)) return refuse(`${field}.content_type`, 'invalid_value');
    if (!isCompatibleWith(type, network) || contentTypeNetwork(type) !== network) return refuse(`${field}.content_type`, 'invalid_value');
    if (!supportsVideo(type)) return refuse(`${field}.content_type`, 'destination_needs_video');
    const meta = destination.meta;
    if (meta !== undefined && meta !== null && (typeof meta !== 'object' || Array.isArray(meta))) return refuse(`${field}.meta`, 'invalid_value');
    const replies = (meta as Json | null | undefined)?.thread_replies;
    if (Array.isArray(replies) && replies.some(reply => Array.isArray((reply as Json)?.media) && ((reply as Json).media as Json[]).some(item => item && 'url' in item))) return refuse(`${field}.meta.thread_replies`, 'invalid_value');
    return {social_account_id: account.id, content_type: type, meta: (meta as Record<string, unknown> | null | undefined) ?? null};
  });
}

function requiredMetaOf(account: SocialAccount, destination: RepurposeDestination): string | null {
  const type = destination.content_type;
  if (!isContentType(type)) return null;
  const violation = requiredMetaViolation(account.platform as SocialNetwork, (account.metaLogin as 'INSTAGRAM' | 'FACEBOOK' | null) ?? null, (destination.meta ?? {}) as never, type as ContentType);
  return violation ? violation.code : null;
}

/** Reasons a repurpose cannot run (shared by activate, resume, update-while-active and the account sync). */
export async function assertRunnable(db: Pick<Tx, 'socialAccount'>, repurpose: Pick<Repurpose, 'workspaceId' | 'sourceSocialAccountId' | 'destinations'>): Promise<void> {
  const source = repurpose.sourceSocialAccountId ? (await accountsOf(db, repurpose.workspaceId, [repurpose.sourceSocialAccountId])).get(repurpose.sourceSocialAccountId) : undefined;
  if (!source) refuse('source_social_account_id', 'source_missing');
  if (source!.status !== 'CONNECTED') refuse('source_social_account_id', 'source_unusable');
  const destinations = destinationsOf(repurpose);
  if (destinations.length === 0) refuse('destinations', 'destinations_required');
  const accounts = await accountsOf(db, repurpose.workspaceId, destinations.map(destination => destination.social_account_id));
  if (accounts.size === 0) refuse('destinations', 'destination_unavailable');
  for (const destination of destinations) {
    const account = accounts.get(destination.social_account_id);
    if (!account) continue;
    const code = requiredMetaOf(account, destination);
    if (code !== null) refuse('destinations', code, `${REPURPOSE_MESSAGES.required_meta} (${code})`);
  }
}

/** A transition reads the stored status under a row lock; `null` instead of an error when the caller only tries. */
export async function transition(id: string, from: RepurposeStatus[], message: string, change: (tx: Tx, locked: Repurpose) => Promise<Prisma.RepurposeUncheckedUpdateInput>, tolerant = false): Promise<Repurpose | null> {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "repurposes" WHERE "id" = ${id} FOR UPDATE`;
    const locked = await tx.repurpose.findUnique({where: {id}});
    if (!locked || !from.includes(locked.status as RepurposeStatus)) {
      if (tolerant) return null;
      return refuse('status', 'invalid_status', message);
    }
    return tx.repurpose.update({where: {id}, data: await change(tx, locked)});
  });
}

const duplicate = (error: unknown): boolean => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const modeOf = (value: unknown): RepurposePublishMode => (value === 'draft' ? 'draft' : 'publish');

export async function listRepurposes(workspaceId: string, options: {cursor?: string; limit?: number} = {}): Promise<{items: RepurposeDto[]; nextCursor: string | null}> {
  const limit = Math.min(Math.max(1, options.limit ?? 25), 100);
  const rows = await prisma.repurpose.findMany({where: {workspaceId, ...before(options.cursor)}, orderBy: [{createdAt: 'desc'}, {id: 'desc'}], take: limit + 1});
  const page = rows.slice(0, limit);
  return {items: page.map(toRepurposeDto), nextCursor: rows.length > limit ? encode(page[page.length - 1]!) : null};
}

export async function createRepurpose(workspaceId: string, userId: string, input: Json): Promise<Repurpose> {
  const source = await validateSource(workspaceId, input.source_social_account_id);
  const format = input.source_format === undefined ? 'reel' : (SOURCE_FORMATS as readonly unknown[]).includes(input.source_format) ? (input.source_format as string) : refuse('source_format', 'invalid_value');
  if (input.publish_mode !== undefined && input.publish_mode !== 'publish' && input.publish_mode !== 'draft') refuse('publish_mode', 'invalid_value');
  const destinations = input.destinations === undefined ? [] : await normalizeDestinations(workspaceId, input.destinations);
  assertSourceIsNotDestination(destinations, source.id);
  await assertSourceFree(prisma, workspaceId, source.id, format);
  try {
    return await prisma.repurpose.create({data: {workspaceId, userId, sourceSocialAccountId: source.id, sourceFormat: format, publishMode: modeOf(input.publish_mode), destinations: destinations as unknown as Prisma.InputJsonValue, status: 'draft'}});
  } catch (error) {
    if (duplicate(error)) return refuse('source_social_account_id', 'source_already_used');
    throw error;
  }
}

export async function updateRepurpose(workspaceId: string, id: string, input: Json): Promise<Repurpose> {
  const current = await findRepurpose(workspaceId, id);
  const sourceId = input.source_social_account_id === undefined ? current.sourceSocialAccountId : (await validateSource(workspaceId, input.source_social_account_id)).id;
  const format = input.source_format === undefined ? current.sourceFormat : (SOURCE_FORMATS as readonly unknown[]).includes(input.source_format) ? (input.source_format as string) : refuse('source_format', 'invalid_value');
  if (input.publish_mode !== undefined && input.publish_mode !== 'publish' && input.publish_mode !== 'draft') refuse('publish_mode', 'invalid_value');
  const destinations = input.destinations === undefined ? destinationsOf(current) : await normalizeDestinations(workspaceId, input.destinations);
  assertSourceIsNotDestination(destinations, sourceId);
  await assertSourceFree(prisma, workspaceId, sourceId, format, current.id);
  try {
    return await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "repurposes" WHERE "id" = ${id} FOR UPDATE`;
      const locked = await tx.repurpose.findUniqueOrThrow({where: {id}});
      // Changing what is watched resets the watermark: only videos published from now on are replicated.
      const changedSource = sourceId !== locked.sourceSocialAccountId || format !== locked.sourceFormat;
      const updated = await tx.repurpose.update({
        where: {id},
        data: {sourceSocialAccountId: sourceId, sourceFormat: format, publishMode: input.publish_mode === undefined ? locked.publishMode : modeOf(input.publish_mode), destinations: destinations as unknown as Prisma.InputJsonValue, ...(changedSource && locked.activatedAt !== null ? {activatedAt: new Date()} : {})},
      });
      // An active repurpose cannot be updated into a state it could not be activated in; the rollback keeps the stored destinations.
      if (updated.status === 'active') await assertRunnable(tx, updated);
      return updated;
    });
  } catch (error) {
    if (duplicate(error)) return refuse('source_social_account_id', 'source_already_used');
    throw error;
  }
}

export async function activateRepurpose(workspaceId: string, id: string): Promise<Repurpose> {
  await findRepurpose(workspaceId, id);
  return (await transition(id, ['draft', 'disabled'], REPURPOSE_MESSAGES.only_idle_activates!, async (tx, locked) => {
    await assertRunnable(tx, locked);
    return {status: 'active', activatedAt: new Date(), pausedReason: null, nextPollAt: null, lastError: null};
  }))!;
}

export async function pauseRepurpose(workspaceId: string, id: string): Promise<Repurpose> {
  await findRepurpose(workspaceId, id);
  return (await transition(id, ['active'], REPURPOSE_MESSAGES.only_active_pauses!, async () => ({status: 'paused'})))!;
}

/** A pause the system made (reason set) restarts from now; one the user made keeps its watermark. */
export async function resumeRepurpose(workspaceId: string, id: string): Promise<Repurpose> {
  await findRepurpose(workspaceId, id);
  return (await transition(id, ['paused'], REPURPOSE_MESSAGES.only_paused_resumes!, async (tx, locked) => {
    await assertRunnable(tx, locked);
    return {status: 'active', activatedAt: locked.pausedReason !== null ? new Date() : (locked.activatedAt ?? new Date()), pausedReason: null, nextPollAt: null};
  }))!;
}

export async function disableRepurpose(workspaceId: string, id: string): Promise<Repurpose> {
  await findRepurpose(workspaceId, id);
  return (await transition(id, ['active', 'paused'], REPURPOSE_MESSAGES.only_running_disables!, async () => ({status: 'disabled', activatedAt: null, pausedReason: null, nextPollAt: null})))!;
}

/** The items go with it; the posts they created stay (their `repurposeItemId` is released). */
export async function deleteRepurpose(workspaceId: string, id: string): Promise<void> {
  const row = await findRepurpose(workspaceId, id);
  await prisma.repurpose.delete({where: {id: row.id}});
}

const PAGE = 20;

export async function listItems(workspaceId: string, id: string, options: {cursor?: string; limit?: number} = {}): Promise<{items: RepurposeItemDto[]; nextCursor: string | null}> {
  const repurpose = await findRepurpose(workspaceId, id);
  const limit = Math.min(Math.max(1, options.limit ?? PAGE), 100);
  const rows = await prisma.repurposeItem.findMany({
    where: {repurposeId: repurpose.id, ...before(options.cursor)},
    orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
    take: limit + 1,
    include: {posts: {select: {id: true, status: true, socialAccountId: true}}},
  });
  const page = rows.slice(0, limit);
  return {
    items: page.map(row => ({
      id: row.id,
      source_media_id: row.sourceMediaId,
      source_permalink: row.sourcePermalink,
      source_created_at: row.sourceCreatedAt?.toISOString() ?? null,
      status: row.status as RepurposeItemDto['status'],
      reason: row.reason as RepurposeItemDto['reason'],
      error: row.error,
      created_at: row.createdAt.toISOString(),
      posts: row.posts.map(post => ({id: post.id, status: post.status, social_account_id: post.socialAccountId})),
    })),
    nextCursor: rows.length > limit ? encode(page[page.length - 1]!) : null,
  };
}
