import {Prisma} from '@plunk/db';
import {IDEA_EXCERPT_LENGTH, type IdeaFilters, isUuid} from '@plunk/shared';
import type {IdeaCardDto, IdeaDto, IdeaLabelDto} from '@plunk/types';

import {prisma} from '../../database/prisma.js';

/** How an idea row leaves the API: the light card of the board and the gallery, and the whole idea of the editor (TryPost `IdeaCardResource`, `IdeaResource`). */

type Json = Record<string, unknown>;

/** The labels of a page of ideas in one query; a label deleted softly drops out of every idea (TryPost `labels()` hides soft deletes). */
export async function labelsOf(ideaIds: string[]): Promise<Map<string, IdeaLabelDto[]>> {
  const byIdea = new Map<string, IdeaLabelDto[]>();
  if (ideaIds.length === 0) return byIdea;
  const rows = await prisma.ideaLabel.findMany({where: {ideaId: {in: ideaIds}, label: {deletedAt: null}}, select: {ideaId: true, label: {select: {id: true, name: true, color: true}}}, orderBy: {label: {name: 'asc'}}});
  for (const row of rows) byIdea.set(row.ideaId, [...(byIdea.get(row.ideaId) ?? []), row.label]);
  return byIdea;
}

interface CardRow {
  id: string;
  title: string | null;
  excerpt: string | null;
  ideaStageId: string | null;
  cover: Json | null;
  mediaCount: number;
  imageUrl: string | null;
  postId: string | null;
  emailCampaignId: string | null;
  createdAt: Date;
}

/**
 * The cards of the given ids, in that order. The body is cut to the excerpt length in SQL (`LEFT`), so a board never reads the long
 * text of an idea it only shows as a card, and only the card columns are selected (TryPost "board query selects card columns only").
 */
export async function loadCards(workspaceId: string, ids: string[]): Promise<IdeaCardDto[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.$queryRaw<CardRow[]>`
    SELECT "id", "title", LEFT("body", ${IDEA_EXCERPT_LENGTH}::int) AS "excerpt", "ideaStageId", "media"->0 AS "cover",
           COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof("media") = 'array' THEN "media" ELSE '[]'::jsonb END), 0)::int AS "mediaCount",
           "imageUrl", "postId", "emailCampaignId", "createdAt"
    FROM "ideas" WHERE "workspaceId" = ${workspaceId} AND "id" = ANY(${ids})`;
  const labels = await labelsOf(ids);
  const byId = new Map(rows.map(row => [row.id, row]));
  return ids.flatMap(id => {
    const row = byId.get(id);
    return row
      ? [{id: row.id, title: row.title, excerpt: row.excerpt ?? '', ideaStageId: row.ideaStageId, cover: row.cover, mediaCount: row.mediaCount, imageUrl: row.imageUrl, labels: labels.get(id) ?? [], postId: row.postId, emailCampaignId: row.emailCampaignId, createdAt: row.createdAt.toISOString()}]
      : [];
  });
}

export async function loadIdea(workspaceId: string, id: string): Promise<IdeaDto | null> {
  if (!isUuid(id)) return null;
  const row = await prisma.idea.findFirst({where: {id, workspaceId}});
  if (!row) return null;
  const labels = (await labelsOf([row.id])).get(row.id) ?? [];
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    ideaStageId: row.ideaStageId,
    media: Array.isArray(row.media) ? (row.media as Json[]) : [],
    imageUrl: row.imageUrl,
    labelIds: labels.map(label => label.id),
    labels,
    postId: row.postId,
    emailCampaignId: row.emailCampaignId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** `ListIdeas::applyLabelFilter`: an idea matches when it has one of the labels, or (with `untagged`) when it has none. Soft-deleted labels do not count. */
export function labelFilterSql(filters: Pick<IdeaFilters, 'labels' | 'untagged'>, alias = 'i'): Prisma.Sql {
  if (filters.labels.length === 0 && !filters.untagged) return Prisma.sql`TRUE`;
  const id = Prisma.raw(`${alias}."id"`);
  const live = Prisma.sql`SELECT 1 FROM "idea_workspace_label" il JOIN "workspace_labels" wl ON wl."id" = il."labelId" AND wl."deletedAt" IS NULL WHERE il."ideaId" = ${id}`;
  const branches: Prisma.Sql[] = [];
  if (filters.labels.length > 0) branches.push(Prisma.sql`EXISTS (${live} AND il."labelId" = ANY(${filters.labels}))`);
  if (filters.untagged) branches.push(Prisma.sql`NOT EXISTS (${live})`);
  return Prisma.sql`(${Prisma.join(branches, ' OR ')})`;
}

/** `ListIdeas::applyStageFilter` (the gallery only): the chosen stages, plus the ideas without one when `unassigned` is set. */
export function stageFilterSql(filters: Pick<IdeaFilters, 'stages' | 'unassigned'>, alias = 'i'): Prisma.Sql {
  if (filters.stages.length === 0 && !filters.unassigned) return Prisma.sql`TRUE`;
  const column = Prisma.raw(`${alias}."ideaStageId"`);
  const branches: Prisma.Sql[] = [];
  if (filters.stages.length > 0) branches.push(Prisma.sql`${column} = ANY(${filters.stages})`);
  if (filters.unassigned) branches.push(Prisma.sql`${column} IS NULL`);
  return Prisma.sql`(${Prisma.join(branches, ' OR ')})`;
}
