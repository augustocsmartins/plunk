import type {IdeaCardDto, IdeaStageDto} from '@plunk/types';

import type {MoveRequest} from './ideasApi';

/** The pure rules of the ideas board: where a dropped card lands, what the server is told, how stages reorder, what the selection keeps. */

export const UNASSIGNED = 'unassigned';

/** The loaded part of every column, by stage id (or `unassigned`). */
export type Columns = Record<string, IdeaCardDto[]>;

export const stageOfKey = (key: string): string | null => (key === UNASSIGNED ? null : key);
export const keyOfStage = (stageId: string | null): string => stageId ?? UNASSIGNED;

export function findCard(columns: Columns, ideaId: string): {key: string; index: number; card: IdeaCardDto} | null {
  for (const [key, cards] of Object.entries(columns)) {
    const index = cards.findIndex(card => card.id === ideaId);
    if (index >= 0) return {key, index, card: cards[index]!};
  }
  return null;
}

/**
 * Drops a card at `index` of a column (`index` counts the column without the card, like the gap the pointer is over). Returns the new
 * columns and the request the server needs: the target stage and the card it now follows (null = first), so the part of the column that is
 * not loaded keeps its order (TryPost `MoveIdea::after`). Null when nothing changes.
 */
export function dropCard(columns: Columns, ideaId: string, targetKey: string, index: number): {columns: Columns; request: MoveRequest} | null {
  const from = findCard(columns, ideaId);
  if (!from || !(targetKey in columns)) return null;
  const without = (columns[targetKey] ?? []).filter(card => card.id !== ideaId);
  const at = Math.max(0, Math.min(index, without.length));
  if (from.key === targetKey && from.index === at) return null;
  const moved: IdeaCardDto = {...from.card, ideaStageId: stageOfKey(targetKey)};
  const target = [...without.slice(0, at), moved, ...without.slice(at)];
  const next: Columns = {...columns, [from.key]: columns[from.key]!.filter(card => card.id !== ideaId), [targetKey]: target};
  return {columns: next, request: {idea_stage_id: stageOfKey(targetKey), after_idea_id: at === 0 ? null : without[at - 1]!.id}};
}

/** The gap of a column a pointer at `offsetY` (inside the column, from its top) is over, given the middle of each card. */
export function gapIndex(middles: number[], offsetY: number): number {
  const after = middles.findIndex(middle => offsetY < middle);
  return after === -1 ? middles.length : after;
}

/** Moves a stage handle onto another stage: the dragged one takes the other's place. Null when it is already there. */
export function reorderStageIds(stages: Pick<IdeaStageDto, 'id'>[], fromId: string, toId: string): string[] | null {
  const ids = stages.map(stage => stage.id);
  const from = ids.indexOf(fromId);
  const to = ids.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return null;
  ids.splice(from, 1);
  ids.splice(to, 0, fromId);
  return ids;
}

/** A selection keeps only ideas that are still loaded (a filter change, a delete or a reload drops the rest). */
export const pruneSelection = (selected: string[], columns: Columns): string[] => selected.filter(id => findCard(columns, id) !== null);

/** Deletes cut to the server's batch: the ids of one call (`IDEA_MAX_BATCH`). */
export const batches = <T,>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/** Runs async jobs one after another: a drop made while a move is in flight waits for it, so the server sees the drops in the order they were made. */
export function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T,>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job, job);
    tail = run.catch(() => undefined);
    return run;
  };
}
