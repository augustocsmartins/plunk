import {isUuid, type RuleViolation, validateStageIds, validateStageName} from '@plunk/shared';
import type {IdeaStageDto} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound, ValidationError} from '../../exceptions/index.js';
import {fieldError, messageFor, violationErrors} from '../posts/PostErrors.js';

const refuse = (errors: RuleViolation[]): never => {
  throw new ValidationError(violationErrors(errors), messageFor(errors[0]!.code));
};

const dto = (row: {id: string; name: string; position: number}, ideasCount = 0): IdeaStageDto => ({id: row.id, name: row.name, position: row.position, ideasCount});

/** `CreateIdeaStage`: at the end of the board. */
export async function createStage(workspaceId: string, body: unknown): Promise<IdeaStageDto> {
  const result = validateStageName(body);
  if (!result.ok) return refuse(result.errors);
  const last = await prisma.ideaStage.aggregate({where: {workspaceId}, _max: {position: true}});
  const row = await prisma.ideaStage.create({data: {workspaceId, name: result.value.name, position: last._max.position === null ? 0 : last._max.position + 1}});
  return dto(row);
}

async function ownStage(workspaceId: string, id: string) {
  const row = isUuid(id) ? await prisma.ideaStage.findFirst({where: {id, workspaceId}}) : null;
  if (!row) throw new NotFound('Idea stage');
  return row;
}

export async function renameStage(workspaceId: string, id: string, body: unknown): Promise<IdeaStageDto> {
  const row = await ownStage(workspaceId, id);
  const result = validateStageName(body);
  if (!result.ok) return refuse(result.errors);
  return dto(await prisma.ideaStage.update({where: {id: row.id}, data: {name: result.value.name}}));
}

/**
 * `DeleteIdeaStage`: its ideas are not deleted, they join "Unassigned" after the ones already there, in their order, and the other
 * stages close the gap. Window functions renumber in one statement each, however many ideas the stage held.
 */
export async function deleteStage(workspaceId: string, id: string): Promise<void> {
  const stage = await ownStage(workspaceId, id);
  await prisma.$transaction(
    async tx => {
      await tx.$queryRaw`SELECT "id" FROM "idea_stages" WHERE "workspaceId" = ${workspaceId} ORDER BY "id" FOR UPDATE`;
      const last = await tx.idea.aggregate({where: {workspaceId, ideaStageId: null}, _max: {position: true}});
      const next = last._max.position === null ? 0 : last._max.position + 1;
      await tx.$executeRaw`
        UPDATE "ideas" SET "ideaStageId" = NULL, "position" = ${next} + s."rn" - 1
        FROM (SELECT "id", ROW_NUMBER() OVER (ORDER BY "position", "createdAt", "id") AS "rn" FROM "ideas" WHERE "ideaStageId" = ${stage.id}) s
        WHERE "ideas"."id" = s."id"`;
      await tx.ideaStage.delete({where: {id: stage.id}});
      await tx.$executeRaw`
        UPDATE "idea_stages" SET "position" = s."rn" - 1
        FROM (SELECT "id", ROW_NUMBER() OVER (ORDER BY "position", "createdAt", "id") AS "rn" FROM "idea_stages" WHERE "workspaceId" = ${workspaceId}) s
        WHERE "idea_stages"."id" = s."id" AND "idea_stages"."position" <> s."rn" - 1`;
    },
    {timeout: 60_000},
  );
}

/** `ReorderIdeaStages`: the list must be exactly the workspace's stages now (a stale, foreign or repeated id changes nothing). */
export async function reorderStages(workspaceId: string, body: unknown): Promise<void> {
  const result = validateStageIds(body);
  if (!result.ok) return refuse(result.errors);
  const requested = result.value.stage_ids;
  await prisma.$transaction(async tx => {
    const current = (await tx.$queryRaw<Array<{id: string}>>`SELECT "id" FROM "idea_stages" WHERE "workspaceId" = ${workspaceId} ORDER BY "id" FOR UPDATE`).map(row => row.id);
    if (requested.length !== current.length || new Set(requested).size !== requested.length || requested.some(id => !current.includes(id))) {
      throw new ValidationError([fieldError('stage_ids', 'create.ideas.errors.stale_order')], messageFor('create.ideas.errors.stale_order'));
    }
    await tx.$executeRaw`UPDATE "idea_stages" SET "position" = v."pos" FROM (SELECT * FROM unnest(${requested}::text[], ${requested.map((_, index) => index)}::int[]) AS t("id", "pos")) v WHERE "idea_stages"."id" = v."id"`;
  });
}
