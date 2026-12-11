import {type Media, Prisma} from '@plunk/db';
import {type IdeaInput, isUuid, type MediaItemInput, type RuleViolation, validateIdeaInput, validateIdeaIds, validateMoveInput} from '@plunk/shared';
import type {IdeaDto} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound, ValidationError} from '../../exceptions/index.js';
import {resolveWorkspaceMedia} from '../posts/PostComposition.js';
import {fieldError, messageFor, violationErrors} from '../posts/PostErrors.js';
import {syncOwnedMedia} from '../posts/PostMedia.js';
import {postTransaction} from '../posts/PostTransaction.js';
import {withMediaDeletion} from '../media/DeleteMedia.js';
import {importRemoteFile} from '../media/RemoteMediaImporter.js';
import {loadIdea} from './IdeaRecords.js';

type Json = Record<string, unknown>;
type Tx = Prisma.TransactionClient;

const refuse = (errors: RuleViolation[]): never => {
  throw new ValidationError(violationErrors(errors), messageFor(errors[0]!.code));
};

/** Appends at the end of a stage: the next free position (TryPost `CreateIdea::nextPosition`). */
async function nextPosition(tx: Tx, workspaceId: string, stageId: string | null): Promise<number> {
  const last = await tx.idea.aggregate({where: {workspaceId, ideaStageId: stageId}, _max: {position: true}});
  return last._max.position === null ? 0 : last._max.position + 1;
}

/** Checks what needs the database: the stage and the labels belong to the workspace, a media id may be used by a save here (or is already stored on the idea). */
async function checkReferences(workspaceId: string, input: IdeaInput, storedMediaIds: string[] = []): Promise<void> {
  const errors: RuleViolation[] = [];
  if (input.idea_stage_id && !(await prisma.ideaStage.findFirst({where: {id: input.idea_stage_id, workspaceId}, select: {id: true}}))) errors.push({field: 'idea_stage_id', code: 'validation.exists'});
  if (input.label_ids && input.label_ids.length > 0) {
    const known = new Set((await prisma.workspaceLabel.findMany({where: {id: {in: input.label_ids}, workspaceId, deletedAt: null}, select: {id: true}})).map(label => label.id));
    input.label_ids.forEach((id, index) => void (known.has(id) || errors.push({field: `label_ids.${index}`, code: 'validation.exists'})));
  }
  if (input.media_ids && input.media_ids.length > 0) {
    const usable = await resolveWorkspaceMedia(prisma, workspaceId, input.media_ids.filter(id => !storedMediaIds.includes(id)));
    input.media_ids.forEach((id, index) => void (storedMediaIds.includes(id) || usable.has(id) || errors.push({field: `media_ids.${index}`, code: 'validation.exists'})));
  }
  if (errors.length > 0) refuse(errors);
}

const mediaItems = (ids: string[], stored: Json[] = []): MediaItemInput[] => {
  const byId = new Map(stored.map(item => [String(item.id), item]));
  return ids.map(id => (byId.get(id) ?? {id}) as MediaItemInput);
};

/** `CreateIdea`: at the end of the stage, with its labels and media (adopted from uploads, or copied from another owner). */
export async function createIdea(workspaceId: string, userId: string, body: unknown): Promise<IdeaDto> {
  const result = validateIdeaInput(body);
  if (!result.ok) return refuse(result.errors);
  await checkReferences(workspaceId, result.value);
  const input = result.value;
  const id = await postTransaction([], async ctx => {
    const stageId = input.idea_stage_id ?? null;
    const idea = await ctx.tx.idea.create({data: {workspaceId, userId, ideaStageId: stageId, title: input.title ?? null, body: input.body ?? null, imageUrl: input.image_url ?? null, media: [], position: await nextPosition(ctx.tx, workspaceId, stageId)}});
    await syncOwnedMedia(ctx, {id: idea.id, workspaceId}, mediaItems(input.media_ids ?? []), {errorKey: 'media_ids', owner: 'idea'});
    await ctx.tx.ideaLabel.createMany({data: (input.label_ids ?? []).map(labelId => ({ideaId: idea.id, labelId})), skipDuplicates: true});
    return idea.id;
  });
  return (await loadIdea(workspaceId, id))!;
}

const own = async (workspaceId: string, ideaId: string) => {
  const idea = isUuid(ideaId) ? await prisma.idea.findFirst({where: {id: ideaId, workspaceId}}) : null;
  if (!idea) throw new NotFound('Idea');
  return idea;
};

/** `UpdateIdea`: only what was sent changes; a new stage puts the idea at its end, a new media list adopts, copies and releases rows. One transaction. */
export async function applyIdeaUpdate(ideaId: string, workspaceId: string, data: IdeaInput): Promise<void> {
  await postTransaction([], async ctx => {
    const idea = await ctx.tx.idea.findUniqueOrThrow({where: {id: ideaId}});
    const attributes: Prisma.IdeaUncheckedUpdateInput = {};
    if ('title' in data) attributes.title = data.title ?? null;
    if ('body' in data) attributes.body = data.body ?? null;
    if ('image_url' in data) attributes.imageUrl = data.image_url ?? null;
    if ('idea_stage_id' in data && (data.idea_stage_id ?? null) !== idea.ideaStageId) {
      attributes.ideaStageId = data.idea_stage_id ?? null;
      attributes.position = await nextPosition(ctx.tx, workspaceId, data.idea_stage_id ?? null);
    }
    if (Object.keys(attributes).length > 0) await ctx.tx.idea.update({where: {id: idea.id}, data: attributes});
    if (data.media_ids) await syncOwnedMedia(ctx, {id: idea.id, workspaceId}, mediaItems(data.media_ids, Array.isArray(idea.media) ? (idea.media as Json[]) : []), {errorKey: 'media_ids', owner: 'idea'});
    if (data.label_ids) {
      await ctx.tx.ideaLabel.deleteMany({where: {ideaId: idea.id, labelId: {notIn: data.label_ids}}});
      await ctx.tx.ideaLabel.createMany({data: data.label_ids.map(labelId => ({ideaId: idea.id, labelId})), skipDuplicates: true});
    }
  });
}

export async function updateIdea(workspaceId: string, ideaId: string, body: unknown): Promise<IdeaDto> {
  const idea = await own(workspaceId, ideaId);
  const stored = Array.isArray(idea.media) ? (idea.media as Json[]) : [];
  const result = validateIdeaInput(body, {title: idea.title, body: idea.body, mediaCount: stored.length});
  if (!result.ok) return refuse(result.errors);
  await checkReferences(workspaceId, result.value, stored.map(item => String(item.id)));
  await applyIdeaUpdate(idea.id, workspaceId, result.value);
  return (await loadIdea(workspaceId, idea.id))!;
}

/** `DuplicateIdea`: the copy goes right after the original, with its media (copied files) and labels, and belongs to who duplicated it. */
export async function duplicateIdea(workspaceId: string, userId: string, ideaId: string): Promise<IdeaDto> {
  const original = await own(workspaceId, ideaId);
  const id = await postTransaction([], async ctx => {
    await ctx.tx.idea.updateMany({where: {workspaceId, ideaStageId: original.ideaStageId, position: {gt: original.position}}, data: {position: {increment: 1}}});
    const items = Array.isArray(original.media) ? (original.media as Json[]) : [];
    const copy = await ctx.tx.idea.create({data: {workspaceId, userId, ideaStageId: original.ideaStageId, title: original.title, body: original.body, imageUrl: original.imageUrl, media: [], position: original.position + 1}});
    await syncOwnedMedia(ctx, {id: copy.id, workspaceId}, mediaItems(items.map(item => String(item.id)), items), {errorKey: 'media_ids', owner: 'idea', legacyItems: items});
    const labels = await ctx.tx.ideaLabel.findMany({where: {ideaId: original.id, label: {deletedAt: null}}, select: {labelId: true}});
    await ctx.tx.ideaLabel.createMany({data: labels.map(label => ({ideaId: copy.id, labelId: label.labelId}))});
    return copy.id;
  });
  return (await loadIdea(workspaceId, id))!;
}

/**
 * `DeleteIdeas`: the workspace's own ideas among the ids (a foreign id is skipped, never an error), their rows and, once the transaction commits,
 * their files. Up to 500 ids a call and the media rows are removed in chunks, so a big delete is one bounded transaction; the files go to the queue.
 */
export async function deleteIdeas(workspaceId: string, body: unknown): Promise<number> {
  const result = validateIdeaIds(body);
  if (!result.ok) return refuse(result.errors);
  return deleteIdeaIds(workspaceId, result.value.idea_ids);
}

export async function deleteIdeaIds(workspaceId: string, ideaIds: string[]): Promise<number> {
  return withMediaDeletion(async deleter => {
    const locked = await deleter.tx.$queryRaw<Array<{id: string}>>`SELECT "id" FROM "ideas" WHERE "workspaceId" = ${workspaceId} AND "id" = ANY(${ideaIds}) ORDER BY "id" FOR UPDATE`;
    const ids = locked.map(row => row.id);
    if (ids.length === 0) return 0;
    await deleter.forIdeas(ids);
    return (await deleter.tx.idea.deleteMany({where: {id: {in: ids}}})).count;
  });
}

const stale = (field: string): never => {
  throw new ValidationError([fieldError(field, 'create.ideas.errors.stale_idea_order')], messageFor('create.ideas.errors.stale_idea_order'));
};

/** Rewrites many positions with one statement (a column can be long). */
async function writePositions(tx: Tx, ids: string[], positions: number[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.$executeRaw`UPDATE "ideas" SET "position" = v."pos" FROM (SELECT * FROM unnest(${ids}::text[], ${positions}::int[]) AS t("id", "pos")) v WHERE "ideas"."id" = v."id"`;
}

/**
 * `MoveIdea`: either the whole target column in its new order (`idea_ids`), or the idea placed after an anchor (`after_idea_id`, null = first).
 * The second form keeps the part of the column the browser has not loaded. A stale column or anchor changes nothing.
 */
export async function moveIdea(workspaceId: string, ideaId: string, body: unknown): Promise<void> {
  const idea = await own(workspaceId, ideaId);
  const result = validateMoveInput(body);
  if (!result.ok) return refuse(result.errors);
  const move = result.value;
  const stageId = move.idea_stage_id;
  if (stageId && !(await prisma.ideaStage.findFirst({where: {id: stageId, workspaceId}, select: {id: true}}))) return refuse([{field: 'idea_stage_id', code: 'validation.exists'}]);
  await prisma.$transaction(
    async tx => {
      const locked = await tx.$queryRaw<Array<{id: string; position: number; createdAt: Date}>>`
        SELECT "id", "position", "createdAt" FROM "ideas"
        WHERE "workspaceId" = ${workspaceId} AND ("id" = ${idea.id} OR "ideaStageId" IS NOT DISTINCT FROM ${stageId}::text)
        ORDER BY "id" FOR UPDATE`;
      if (!locked.some(row => row.id === idea.id)) throw new NotFound('Idea');
      if (move.after_idea_id !== undefined) {
        const siblings = locked.filter(row => row.id !== idea.id).sort((a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1)).map(row => row.id);
        const anchor = move.after_idea_id === null ? -1 : siblings.indexOf(move.after_idea_id);
        if (anchor === -1 && move.after_idea_id !== null) return stale('after_idea_id');
        const ordered = [...siblings.slice(0, anchor + 1), idea.id, ...siblings.slice(anchor + 1)];
        const before = new Map(locked.map(row => [row.id, row.position]));
        await tx.idea.update({where: {id: idea.id}, data: {ideaStageId: stageId}});
        const changed = ordered.map((id, position) => ({id, position})).filter(row => before.get(row.id) !== row.position);
        await writePositions(tx, changed.map(row => row.id), changed.map(row => row.position));
        return;
      }
      const expected = locked.map(row => row.id);
      const requested = move.idea_ids ?? [];
      if (requested.length !== expected.length || requested.some(id => !expected.includes(id)) || expected.some(id => !requested.includes(id))) return stale('idea_ids');
      await tx.idea.update({where: {id: idea.id}, data: {ideaStageId: stageId}});
      await writePositions(tx, requested, requested.map((_, position) => position));
    },
    {timeout: 30_000},
  );
}

/**
 * Links an idea to what was made from it, or clears the link (decision D10: the idea keeps a pointer to its post or e-mail campaign).
 * The target must belong to the workspace; sending a field as null clears it, leaving it out keeps it.
 */
export async function linkIdea(workspaceId: string, ideaId: string, body: unknown): Promise<IdeaDto> {
  const idea = await own(workspaceId, ideaId);
  const data = (body !== null && typeof body === 'object' ? body : {}) as Json;
  const errors: RuleViolation[] = [];
  const update: Prisma.IdeaUncheckedUpdateInput = {};
  if ('post_id' in data) {
    if (data.post_id === null) update.postId = null;
    else if (!isUuid(data.post_id) || !(await prisma.post.findFirst({where: {id: data.post_id, workspaceId}, select: {id: true}}))) errors.push({field: 'post_id', code: 'validation.exists'});
    else update.postId = data.post_id;
  }
  if ('email_campaign_id' in data) {
    if (data.email_campaign_id === null) update.emailCampaignId = null;
    else if (!isUuid(data.email_campaign_id) || !(await prisma.campaign.findFirst({where: {id: data.email_campaign_id, workspaceId}, select: {id: true}}))) errors.push({field: 'email_campaign_id', code: 'validation.exists'});
    else update.emailCampaignId = data.email_campaign_id;
  }
  if (errors.length > 0) return refuse(errors);
  if (Object.keys(update).length > 0) await prisma.idea.update({where: {id: idea.id}, data: update});
  return (await loadIdea(workspaceId, idea.id))!;
}

const filenameOf = (url: string): string => {
  try {
    return new URL(url).pathname.split('/').pop() || 'image';
  } catch {
    return 'image';
  }
};

/**
 * The idea becomes a post: its image LINK is imported now (the same importer, limits and SSRF guard as every remote file) as a temporary upload
 * the post adopts. Null when the idea has files of its own, has no link, or the image cannot be had: the post is made without it, never blocked.
 */
export async function importIdeaImage(workspaceId: string, ideaId: string): Promise<Media | null> {
  const idea = await own(workspaceId, ideaId);
  const stored = Array.isArray(idea.media) ? (idea.media as Json[]) : [];
  if (stored.length > 0 || idea.imageUrl === null) return null;
  try {
    const result = await importRemoteFile(workspaceId, {url: idea.imageUrl, filename: filenameOf(idea.imageUrl)}, ['image'], {followRedirects: true});
    return result.media ?? null;
  } catch {
    return null;
  }
}
