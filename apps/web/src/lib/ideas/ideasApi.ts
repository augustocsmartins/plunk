import type {IdeaColumnDto, IdeaDto, IdeaFiltersDto, IdeasPageDto, IdeaStageDto} from '@plunk/types';
import type {ZodType} from 'zod';

import {network} from '../network';

/** The calls of the ideas board (`controllers/Ideas.ts`); every path is under the workspace, every write answers JSON. */

export const ideasBase = (workspaceId: string): string => `/workspaces/${encodeURIComponent(workspaceId)}/create`;

export const NO_FILTERS: IdeaFiltersDto = {stages: [], labels: [], untagged: false, unassigned: false};

/** The filters as the API reads them (`stages[]`, `labels[]`, `untagged`, `unassigned`); the same query serves the address of the page. */
export function filtersQuery(filters: IdeaFiltersDto, extra: Record<string, string> = {}): URLSearchParams {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  filters.stages.forEach(id => query.append('stages[]', id));
  filters.labels.forEach(id => query.append('labels[]', id));
  if (filters.untagged) query.set('untagged', '1');
  if (filters.unassigned) query.set('unassigned', '1');
  return query;
}

/** Reads the filters back from a router query (`stages[]`, `labels[]`, `untagged`, `unassigned`). */
export function readFilters(query: Record<string, string | string[] | undefined>): IdeaFiltersDto {
  const list = (key: string): string[] => {
    const value = query[`${key}[]`] ?? query[key];
    return (Array.isArray(value) ? value : value ? [value] : []).filter(Boolean);
  };
  const flag = (key: string): boolean => ['1', 'true'].includes(String(query[key] ?? ''));
  return {stages: list('stages'), labels: list('labels'), untagged: flag('untagged'), unassigned: flag('unassigned')};
}

export const pageKey = (workspaceId: string, view: 'board' | 'gallery', filters: IdeaFiltersDto): string => `${ideasBase(workspaceId)}/ideas?${filtersQuery(filters, {view}).toString()}`;

export const columnKey = (workspaceId: string, stageKey: string, filters: IdeaFiltersDto, cursor: string): string =>
  `${ideasBase(workspaceId)}/idea-columns/${encodeURIComponent(stageKey)}?${filtersQuery(filters, {cursor}).toString()}`;

const get = async <T,>(path: string): Promise<T> => (await network.fetch<{success: true; data: T}>('GET', path)).data;
const send = async <T,>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> =>
  (await network.fetch<{success: true; data: T}, ZodType<unknown>>(method, path, body as never)).data;

export const fetchPage = (workspaceId: string, view: 'board' | 'gallery', filters: IdeaFiltersDto) => get<IdeasPageDto>(pageKey(workspaceId, view, filters));
export const fetchGalleryPage = (workspaceId: string, filters: IdeaFiltersDto, cursor: string) => get<IdeasPageDto>(`${ideasBase(workspaceId)}/ideas?${filtersQuery(filters, {view: 'gallery', cursor}).toString()}`);
export const fetchColumn = (workspaceId: string, stageKey: string, filters: IdeaFiltersDto, cursor: string) => get<IdeaColumnDto>(columnKey(workspaceId, stageKey, filters, cursor));
export const fetchIdea = (workspaceId: string, ideaId: string) => get<IdeaDto>(`${ideasBase(workspaceId)}/ideas/${encodeURIComponent(ideaId)}`);

export interface IdeaForm {
  title: string | null;
  body: string | null;
  idea_stage_id: string | null;
  label_ids: string[];
  media_ids: string[];
}

export const createIdea = (workspaceId: string, form: Partial<IdeaForm>) => send<IdeaDto>('POST', `${ideasBase(workspaceId)}/ideas`, form);
export const updateIdea = (workspaceId: string, ideaId: string, form: Partial<IdeaForm>) => send<IdeaDto>('PUT', `${ideasBase(workspaceId)}/ideas/${encodeURIComponent(ideaId)}`, form);
export const deleteIdea = (workspaceId: string, ideaId: string) => send<void>('DELETE', `${ideasBase(workspaceId)}/ideas/${encodeURIComponent(ideaId)}`);
export const deleteIdeas = (workspaceId: string, ideaIds: string[]) => send<{deleted: number}>('DELETE', `${ideasBase(workspaceId)}/ideas`, {idea_ids: ideaIds});
export const duplicateIdea = (workspaceId: string, ideaId: string) => send<IdeaDto>('POST', `${ideasBase(workspaceId)}/ideas/${encodeURIComponent(ideaId)}/duplicate`);
export const linkIdea = (workspaceId: string, ideaId: string, link: {post_id?: string | null; email_campaign_id?: string | null}) => send<IdeaDto>('PUT', `${ideasBase(workspaceId)}/ideas/${encodeURIComponent(ideaId)}/link`, link);

export interface MoveRequest {
  idea_stage_id: string | null;
  after_idea_id: string | null;
}
export const moveIdea = (workspaceId: string, ideaId: string, request: MoveRequest) => send<void>('PUT', `${ideasBase(workspaceId)}/ideas/${encodeURIComponent(ideaId)}/move`, request);

export const createStage = (workspaceId: string, name: string) => send<IdeaStageDto>('POST', `${ideasBase(workspaceId)}/idea-stages`, {name});
export const renameStage = (workspaceId: string, stageId: string, name: string) => send<IdeaStageDto>('PUT', `${ideasBase(workspaceId)}/idea-stages/${encodeURIComponent(stageId)}`, {name});
export const deleteStage = (workspaceId: string, stageId: string) => send<void>('DELETE', `${ideasBase(workspaceId)}/idea-stages/${encodeURIComponent(stageId)}`);
export const reorderStages = (workspaceId: string, stageIds: string[]) => send<void>('PUT', `${ideasBase(workspaceId)}/idea-stages/order`, {stage_ids: stageIds});

export interface GeneratedIdea {
  title: string;
  body: string;
}
export const generateIdea = (workspaceId: string, answers: {business: string; audience: string; notes?: string; locale: string}) =>
  send<GeneratedIdea>('POST', `${ideasBase(workspaceId)}/ideas/generate`, answers);

/** The idea becomes a post: imports the link of its image as a temporary upload (null when there is nothing to import or it cannot be had). */
export const importIdeaImage = (workspaceId: string, ideaId: string) => send<Record<string, unknown> | null>('POST', `${ideasBase(workspaceId)}/ideas/${encodeURIComponent(ideaId)}/image`, {});
