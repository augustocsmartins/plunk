import {Prisma} from '@plunk/db';
import {IDEA_BOARD_PAGE_SIZE, IDEA_UNASSIGNED, type IdeaFilters, isUuid} from '@plunk/shared';
import type {IdeaColumnDto, IdeasPageDto, IdeaStageDto} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {keysetIds, PAGE_SIZE} from '../posts/PostKeyset.js';
import {labelFilterSql, loadCards, stageFilterSql} from './IdeaRecords.js';

const alias = Prisma.raw('i');

/** One page of a board column, in board order: position, then oldest first (TryPost `ListIdeas::column`), as a keyset page so a long column never uses `OFFSET`. */
export async function ideaColumn(workspaceId: string, stageKey: string, filters: IdeaFilters, cursor: string | null = null, limit = IDEA_BOARD_PAGE_SIZE): Promise<IdeaColumnDto> {
  const unassigned = stageKey === IDEA_UNASSIGNED;
  if (!unassigned) {
    if (!isUuid(stageKey) || !(await prisma.ideaStage.findFirst({where: {id: stageKey, workspaceId}, select: {id: true}}))) throw new NotFound('Idea stage');
  }
  const {ids, nextCursor} = await keysetIds({
    from: Prisma.sql`"ideas" ${alias}`,
    idColumn: Prisma.sql`i."id"`,
    where: [Prisma.sql`i."workspaceId" = ${workspaceId}`, unassigned ? Prisma.sql`i."ideaStageId" IS NULL` : Prisma.sql`i."ideaStageId" = ${stageKey}`, labelFilterSql(filters)],
    keys: [
      {sql: Prisma.sql`i."position"`, dir: 'asc', type: 'int'},
      {sql: Prisma.sql`i."createdAt"`, dir: 'asc', type: 'ts'},
    ],
    limit,
    cursor,
  });
  return {data: await loadCards(workspaceId, ids), nextCursor};
}

/** The gallery: every idea newest first (`ListIdeas::query`), filtered by stage and label, a keyset page of the default size. */
export async function ideaGallery(workspaceId: string, filters: IdeaFilters, cursor: string | null = null, limit = PAGE_SIZE): Promise<IdeaColumnDto> {
  const {ids, nextCursor} = await keysetIds({
    from: Prisma.sql`"ideas" ${alias}`,
    idColumn: Prisma.sql`i."id"`,
    where: [Prisma.sql`i."workspaceId" = ${workspaceId}`, labelFilterSql(filters), stageFilterSql(filters)],
    keys: [{sql: Prisma.sql`i."createdAt"`, dir: 'desc', type: 'ts'}],
    limit,
    cursor,
  });
  return {data: await loadCards(workspaceId, ids), nextCursor};
}

/** How many ideas each stage holds under the label filter (the count comes from the database, not from the loaded cards). */
async function stageCounts(workspaceId: string, filters: IdeaFilters): Promise<Map<string | null, number>> {
  const rows = await prisma.$queryRaw<Array<{stage: string | null; total: number}>>`
    SELECT i."ideaStageId" AS "stage", COUNT(*)::int AS "total" FROM "ideas" i
    WHERE i."workspaceId" = ${workspaceId} AND ${labelFilterSql(filters)} GROUP BY i."ideaStageId"`;
  return new Map(rows.map(row => [row.stage, row.total]));
}

/** `BuildIdeasPageProps`: the board (first page of ten for every column, stages with their counts) or the gallery. Nothing is created by looking. */
export async function buildIdeasPage(workspaceId: string, view: 'board' | 'gallery', filters: IdeaFilters, galleryCursor: string | null = null): Promise<IdeasPageDto> {
  const [stages, counts, hasData, labels] = await Promise.all([
    prisma.ideaStage.findMany({where: {workspaceId}, orderBy: [{position: 'asc'}, {createdAt: 'asc'}, {id: 'asc'}]}),
    stageCounts(workspaceId, filters),
    prisma.idea.findFirst({where: {workspaceId}, select: {id: true}}).then(row => row !== null),
    prisma.workspaceLabel.findMany({where: {workspaceId, deletedAt: null}, orderBy: {name: 'asc'}, select: {id: true, name: true, color: true}, take: 500}),
  ]);
  const page: IdeasPageDto = {
    view,
    stages: stages.map((stage): IdeaStageDto => ({id: stage.id, name: stage.name, position: stage.position, ideasCount: counts.get(stage.id) ?? 0})),
    unassignedCount: counts.get(null) ?? 0,
    hasData,
    labels,
    filters,
  };
  if (view === 'gallery') return {...page, ideas: await ideaGallery(workspaceId, filters, galleryCursor)};
  const keys = [IDEA_UNASSIGNED, ...stages.map(stage => stage.id)];
  const columns = await Promise.all(keys.map(key => ideaColumn(workspaceId, key, filters)));
  return {...page, columns: Object.fromEntries(keys.map((key, index) => [key, columns[index]!]))};
}
