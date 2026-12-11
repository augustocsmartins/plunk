import {AI_PROMPT_MAX_LENGTH} from './ai-prompt-rules.js';
import {isUuid} from './post-media-rules.js';
import type {RuleViolation} from './post-network-rules.js';

/**
 * The rules of an idea, an idea stage and the bulk and move requests, in one place for the API controllers and the web editor
 * (TryPost `IdeaRequestRules`, shared by its web, API and MCP entry points). Existence checks that need the database (stage,
 * labels and media of the workspace) are made by the service; everything here runs without a request, a user or a connection.
 */

/** TryPost `Idea::MAX_MEDIA`. */
export const IDEA_MAX_MEDIA = 10;
/** TryPost `Idea::MAX_BATCH`: ideas deleted or moved in one request. */
export const IDEA_MAX_BATCH = 500;
/** TryPost `Idea::EXCERPT_LENGTH`: what a board card shows of the body. */
export const IDEA_EXCERPT_LENGTH = 300;
/** TryPost `ListIdeas::BOARD_PAGE_SIZE`: ideas per board column per page. */
export const IDEA_BOARD_PAGE_SIZE = 10;
export const IDEA_TITLE_MAX = 255;
export const IDEA_IMAGE_URL_MAX = 2048;
export const IDEA_BODY_MAX = AI_PROMPT_MAX_LENGTH;
export const IDEA_STAGE_NAME_MAX = 60;
/** The column key of ideas without a stage. */
export const IDEA_UNASSIGNED = 'unassigned';

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});

/** Laravel trims every string and turns a blank one into null (`TrimStrings`, `ConvertEmptyStringsToNull`). */
const blankToNull = (value: unknown): unknown => (typeof value === 'string' ? (value.trim() === '' ? null : value.trim()) : value);

const length = (value: string): number => [...value].length;

export interface IdeaInput {
  title?: string | null;
  body?: string | null;
  idea_stage_id?: string | null;
  media_ids?: string[];
  label_ids?: string[];
  /** Link of the source image of an idea (only the link is kept; null clears it). */
  image_url?: string | null;
}

/** What a stored idea already says, for the "cannot leave the idea empty" rule of an update. */
export interface StoredIdea {
  title: string | null;
  body: string | null;
  mediaCount: number;
}

export type IdeaRuleResult<T> = {ok: true; value: T; errors: []} | {ok: false; value: null; errors: RuleViolation[]};

const textField = (data: Json, field: 'title' | 'body', max: number, errors: RuleViolation[], out: IdeaInput): void => {
  if (!(field in data)) return;
  const value = blankToNull(data[field]);
  if (value !== null && typeof value !== 'string') errors.push({field, code: 'validation.string'});
  else if (typeof value === 'string' && length(value) > max) errors.push({field, code: 'validation.max.string', params: {max}});
  else out[field] = value as string | null;
};

const idList = (data: Json, field: 'media_ids' | 'label_ids', max: number | null, distinct: boolean, errors: RuleViolation[], out: IdeaInput): void => {
  if (!(field in data)) return;
  const raw = data[field];
  if (!Array.isArray(raw)) {
    errors.push({field, code: 'validation.array'});
    return;
  }
  if (max !== null && raw.length > max) errors.push({field, code: 'validation.max.array', params: {max}});
  const seen = new Set<string>();
  raw.forEach((id, index) => {
    if (!isUuid(id)) errors.push({field: `${field}.${index}`, code: 'validation.uuid'});
    else if (distinct && seen.has(id)) errors.push({field: `${field}.${index}`, code: 'validation.distinct'});
    else seen.add(id);
  });
  if (errors.every(error => !error.field.startsWith(field))) out[field] = raw as string[];
};

/**
 * The fields of a create (`stored` omitted) or an update (`stored` is the idea as it is): shapes and limits, then the empty-idea
 * rule when nothing else failed (TryPost `IdeaRequestRules::attributes` + `rejectEmptyIdea`).
 */
export function validateIdeaInput(input: unknown, stored?: StoredIdea): IdeaRuleResult<IdeaInput> {
  const data = record(input);
  const errors: RuleViolation[] = [];
  const out: IdeaInput = {};
  textField(data, 'title', IDEA_TITLE_MAX, errors, out);
  textField(data, 'body', IDEA_BODY_MAX, errors, out);
  if ('idea_stage_id' in data) {
    const stage = blankToNull(data.idea_stage_id);
    if (stage === null) out.idea_stage_id = null;
    else if (!isUuid(stage)) errors.push({field: 'idea_stage_id', code: 'validation.uuid'});
    else out.idea_stage_id = stage;
  }
  if ('image_url' in data) {
    const link = blankToNull(data.image_url);
    if (link === null) out.image_url = null;
    else if (typeof link !== 'string') errors.push({field: 'image_url', code: 'validation.string'});
    else if (length(link) > IDEA_IMAGE_URL_MAX) errors.push({field: 'image_url', code: 'validation.max.string', params: {max: IDEA_IMAGE_URL_MAX}});
    else if (!/^https?:\/\/\S+$/i.test(link)) errors.push({field: 'image_url', code: 'validation.url'});
    else out.image_url = link;
  }
  idList(data, 'media_ids', IDEA_MAX_MEDIA, true, errors, out);
  idList(data, 'label_ids', null, false, errors, out);
  if (errors.length === 0) {
    const title = 'title' in out ? out.title : (stored?.title ?? null);
    const body = 'body' in out ? out.body : (stored?.body ?? null);
    const media = 'media_ids' in out ? (out.media_ids?.length ?? 0) : (stored?.mediaCount ?? 0);
    if (!title && !body && media === 0) errors.push({field: 'title', code: 'create.ideas.errors.empty'});
  }
  return errors.length > 0 ? {ok: false, value: null, errors} : {ok: true, value: out, errors: []};
}

/** A stage name: required, at most 60 characters (`storeStage`, `updateStage`). */
export function validateStageName(input: unknown): IdeaRuleResult<{name: string}> {
  const name = blankToNull(record(input).name);
  if (name === null) return {ok: false, value: null, errors: [{field: 'name', code: 'validation.required'}]};
  if (typeof name !== 'string') return {ok: false, value: null, errors: [{field: 'name', code: 'validation.string'}]};
  if (length(name) > IDEA_STAGE_NAME_MAX) return {ok: false, value: null, errors: [{field: 'name', code: 'validation.max.string', params: {max: IDEA_STAGE_NAME_MAX}}]};
  return {ok: true, value: {name}, errors: []};
}

/** `reorderStages`: a list of ids, every one a uuid. Whether it is the whole current list is the service's call. */
export function validateStageIds(input: unknown): IdeaRuleResult<{stage_ids: string[]}> {
  const raw = record(input).stage_ids;
  if (raw === undefined || raw === null) return {ok: false, value: null, errors: [{field: 'stage_ids', code: 'validation.required'}]};
  if (!Array.isArray(raw)) return {ok: false, value: null, errors: [{field: 'stage_ids', code: 'validation.array'}]};
  const errors: RuleViolation[] = [];
  raw.forEach((id, index) => {
    if (!isUuid(id)) errors.push({field: `stage_ids.${index}`, code: 'validation.uuid'});
  });
  return errors.length > 0 ? {ok: false, value: null, errors} : {ok: true, value: {stage_ids: raw as string[]}, errors: []};
}

/** `bulk`: up to 500 distinct ids (a bulk delete, or the whole column of a move). */
export function validateIdeaIds(input: unknown, required = true): IdeaRuleResult<{idea_ids: string[]}> {
  const raw = record(input).idea_ids;
  if (raw === undefined || raw === null) return required ? {ok: false, value: null, errors: [{field: 'idea_ids', code: 'validation.required'}]} : {ok: true, value: {idea_ids: []}, errors: []};
  if (!Array.isArray(raw)) return {ok: false, value: null, errors: [{field: 'idea_ids', code: 'validation.array'}]};
  const errors: RuleViolation[] = [];
  if (raw.length > IDEA_MAX_BATCH) errors.push({field: 'idea_ids', code: 'validation.max.array', params: {max: IDEA_MAX_BATCH}});
  const seen = new Set<string>();
  raw.forEach((id, index) => {
    if (!isUuid(id)) errors.push({field: `idea_ids.${index}`, code: 'validation.uuid'});
    else if (seen.has(id)) errors.push({field: `idea_ids.${index}`, code: 'validation.distinct'});
    else seen.add(id);
  });
  return errors.length > 0 ? {ok: false, value: null, errors} : {ok: true, value: {idea_ids: raw as string[]}, errors: []};
}

export interface MoveInput {
  idea_stage_id: string | null;
  /** Present (even as null, "first in the column") when the move places the idea after an anchor; absent when it sends the whole column. */
  after_idea_id?: string | null;
  idea_ids?: string[];
}

/** `move`: the target stage (or none) plus either the whole target column in its new order or the idea to place it after. */
export function validateMoveInput(input: unknown): IdeaRuleResult<MoveInput> {
  const data = record(input);
  const errors: RuleViolation[] = [];
  const stage = blankToNull(data.idea_stage_id);
  if (stage !== null && !isUuid(stage)) errors.push({field: 'idea_stage_id', code: 'validation.uuid'});
  const placesAfter = 'after_idea_id' in data;
  let after: string | null = null;
  if (placesAfter) {
    after = blankToNull(data.after_idea_id) as string | null;
    if (after !== null && !isUuid(after)) errors.push({field: 'after_idea_id', code: 'create.ideas.errors.stale_idea_order'});
  }
  const ids = placesAfter ? ({ok: true, value: {idea_ids: undefined}, errors: []} as const) : validateIdeaIds(data);
  if (!ids.ok) errors.push(...ids.errors);
  if (errors.length > 0) return {ok: false, value: null, errors};
  return {ok: true, value: {idea_stage_id: stage as string | null, ...(placesAfter ? {after_idea_id: after} : {idea_ids: (ids.value as {idea_ids: string[]}).idea_ids})}, errors: []};
}

export interface IdeaFilters {
  stages: string[];
  labels: string[];
  untagged: boolean;
  unassigned: boolean;
}

const truthy = (value: unknown): boolean => value === true || value === 1 || value === '1' || value === 'true' || value === 'on' || value === 'yes';
const uuids = (value: unknown): string[] => [...new Set((Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).filter(isUuid))];

/** `filterValues`: garbage ids are dropped, flags read like PHP's `FILTER_VALIDATE_BOOLEAN`. */
export function ideaFilterValues(input: unknown): IdeaFilters {
  const data = record(input);
  return {stages: uuids(data.stages), labels: uuids(data.labels), untagged: truthy(data.untagged), unassigned: truthy(data.unassigned)};
}
