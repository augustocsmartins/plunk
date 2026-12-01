import {prisma} from '../../database/prisma.js';

/**
 * The three kanban groups a workspace starts with, by language (TryPost `create.ideas.default_stages`).
 * Languages without an entry use English.
 */
const DEFAULT_STAGES: Record<string, [string, string, string]> = {
  en: ['To Do', 'In Progress', 'Done'],
  pt: ['A fazer', 'Em andamento', 'Concluído'],
};

export function defaultIdeaStageNames(language: string | null | undefined): [string, string, string] {
  const code = (language ?? 'en').toLowerCase().split(/[-_]/)[0] ?? 'en';
  return DEFAULT_STAGES[code] ?? DEFAULT_STAGES.en!;
}

/**
 * Seeds the default idea stages once: a workspace that already has a stage (even one the owner renamed) is left alone,
 * so running it twice, or after the owner changed them, never duplicates (TryPost `CreateDefaultIdeaStages`).
 * Returns the number of stages created.
 */
export async function createDefaultIdeaStages(workspaceId: string): Promise<number> {
  const workspace = await prisma.workspace.findUnique({where: {id: workspaceId}, select: {language: true}});
  if (workspace === null) return 0;
  if ((await prisma.ideaStage.count({where: {workspaceId}})) > 0) return 0;
  const names = defaultIdeaStageNames(workspace.language);
  const created = await prisma.ideaStage.createMany({data: names.map((name, position) => ({workspaceId, name, position}))});
  return created.count;
}
