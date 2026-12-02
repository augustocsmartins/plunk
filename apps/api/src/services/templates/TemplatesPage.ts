import type {Prisma} from '@plunk/db';
import {validateDuplicateTarget, validateTemplateInput} from '@plunk/shared';
import type {LibraryTemplateDto, PostTemplateDto, TemplatesPageDto} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound, ValidationError} from '../../exceptions/index.js';
import {decode, encode, searchTerm} from '../library/WorkspaceLibrary.js';
import {fieldError, messageFor, violationErrors} from '../posts/PostErrors.js';
import {pageLimit} from '../posts/PostKeyset.js';
import {copyLocale, filterLibrary, findLibraryTemplate} from './TemplateLibrary.js';
import {LIBRARY_TEMPLATES} from './libraryData.js';
import {toTemplateDto} from './PostTemplates.js';

/** The facet values of the library, in the order TryPost's enums list them (`Type`, `Audience`, `Format`, `Goal`). */
export const TEMPLATE_FACETS = {
  types: ['tip', 'case_study', 'story', 'how_to', 'question', 'opinion', 'list', 'behind_the_scenes'],
  audiences: ['business', 'individual'],
  formats: ['single', 'thread'],
  goals: ['engagement', 'connection', 'reflection', 'expertise', 'promotion', 'education', 'celebration'],
} as const;

const SEARCH_MAX = 100;
/** Templates of one type a Discover row shows (TryPost `array_slice($templates, 0, 10)`). */
const ROW_SIZE = 10;
const include = {user: {select: {id: true, email: true}}} as const;

type Query = Record<string, unknown>;
type Facets = Record<keyof typeof TEMPLATE_FACETS, string[]>;

/** A facet read from the query: a single value or a list, anything that is not a known value is ignored, repeats dropped (`ListTemplatesRequest::facet`). */
function facet(value: unknown, allowed: readonly string[]): string[] {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return [...new Set(list.filter((item): item is string => typeof item === 'string' && allowed.includes(item)))];
}

/** The search is a string only (an array is ignored), trimmed and cut to 100 characters, empty = none. */
function searchOf(value: unknown): string | null {
  const term = typeof value === 'string' ? searchTerm(value).slice(0, SEARCH_MAX).trim() : '';
  return term === '' ? null : term;
}

const viewOf = (value: unknown): 'discover' | 'team' | 'personal' => (value === 'team' || value === 'personal' ? value : 'discover');

const searchWhere = (search: string | null): Prisma.PostTemplateWhereInput =>
  search ? {OR: [{title: {contains: search, mode: 'insensitive'}}, {description: {contains: search, mode: 'insensitive'}}]} : {};

/** `BuildTemplatesPageProps`: Discover (the featured band and a row per type, or the filtered results), or the team's or the reader's own templates newest first as a keyset page. */
export async function buildTemplatesPage(workspaceId: string, userId: string, query: Query, locale: string): Promise<TemplatesPageDto> {
  const view = viewOf(query.view);
  const search = searchOf(query.search);
  const facets: Facets = {
    types: facet(query.types, TEMPLATE_FACETS.types),
    audiences: facet(query.audiences, TEMPLATE_FACETS.audiences),
    formats: facet(query.formats, TEMPLATE_FACETS.formats),
    goals: facet(query.goals, TEMPLATE_FACETS.goals),
  };
  const page: TemplatesPageDto = {view, filters: {search, ...facets}, facets: {types: [...TEMPLATE_FACETS.types], audiences: [...TEMPLATE_FACETS.audiences], formats: [...TEMPLATE_FACETS.formats], goals: [...TEMPLATE_FACETS.goals]}};
  if (query.counts !== '0') {
    const [team, personal] = await Promise.all([
      prisma.postTemplate.count({where: {workspaceId, visibility: 'team'}}),
      prisma.postTemplate.count({where: {workspaceId, visibility: 'personal', userId}}),
    ]);
    page.counts = {discover: LIBRARY_TEMPLATES.length, team, personal};
  }
  if (view === 'discover') {
    const filtered = search !== null || Object.values(facets).some(values => values.length > 0);
    if (filtered) {
      page.library = {results: filterLibrary(locale, search ?? '', facets)};
    } else {
      const all = filterLibrary(locale, '');
      page.library = {
        featured: all.filter(template => template.featured),
        rows: TEMPLATE_FACETS.types.map(type => {
          const ofType = all.filter(template => template.type === type);
          return {type, templates: ofType.slice(0, ROW_SIZE), total: ofType.length};
        }),
      };
    }
    return page;
  }
  const cursor = decode(query.cursor);
  const limit = pageLimit(query.limit);
  const rows = await prisma.postTemplate.findMany({
    where: {
      workspaceId,
      ...(view === 'team' ? {visibility: 'team'} : {visibility: 'personal', userId}),
      ...searchWhere(search),
      ...(cursor ? {OR: [{createdAt: {lt: cursor.createdAt}}, {createdAt: cursor.createdAt, id: {lt: cursor.id}}]} : {}),
    },
    include,
    orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
    take: limit + 1,
  });
  const slice = rows.slice(0, limit);
  const last = slice[slice.length - 1];
  page.templates = {data: slice.map(row => toTemplateDto(row, userId)), nextCursor: rows.length > limit && last ? encode(last) : null};
  return page;
}

const refuse = (errors: Array<{field: string; code: string}>): never => {
  throw new ValidationError(violationErrors(errors), messageFor(errors[0]!.code));
};

/** `PostTemplatePolicy`: a team template is open to the workspace, a personal one to its creator alone; anything else (another workspace, a teammate's, an orphan) is a 404. */
async function reachable(workspaceId: string, userId: string, templateId: string) {
  const row = /^[0-9a-f-]{36}$/i.test(templateId) ? await prisma.postTemplate.findFirst({where: {id: templateId, workspaceId}}) : null;
  if (!row || !(row.visibility === 'team' || (row.visibility === 'personal' && row.userId === userId))) throw new NotFound('Template not found');
  return row;
}

const withUser = (id: string) => prisma.postTemplate.findUniqueOrThrow({where: {id}, include});

export async function createTemplate(workspaceId: string, userId: string, body: unknown): Promise<PostTemplateDto> {
  const result = validateTemplateInput(body, false);
  if (!result.ok) return refuse(result.errors);
  const {emoji, title, description, body: text, visibility} = result.value;
  const row = await prisma.postTemplate.create({data: {workspaceId, userId, visibility: visibility!, emoji: emoji ?? null, title: title!, description: description ?? null, body: text!}});
  return toTemplateDto(await withUser(row.id), userId);
}

/** `UpdatePostTemplate`: only the creator moves the visibility; a team template is edited by any member, a personal one by its creator. */
export async function updateTemplate(workspaceId: string, userId: string, templateId: string, body: unknown): Promise<PostTemplateDto> {
  const row = await reachable(workspaceId, userId, templateId);
  const result = validateTemplateInput(body, true);
  if (!result.ok) return refuse(result.errors);
  const data = result.value;
  if (data.visibility !== undefined && data.visibility !== row.visibility && row.userId !== userId) {
    throw new ValidationError([fieldError('visibility', 'create.templates.errors.visibility_owner_only')], messageFor('create.templates.errors.visibility_owner_only'));
  }
  await prisma.postTemplate.update({where: {id: row.id}, data});
  return toTemplateDto(await withUser(row.id), userId);
}

/** The title of a copy: `{title} (copy)` in the reader's language, cut to 120 characters (not to a width). */
export const copyTitle = (title: string, locale: string): string => [...`${title} ${copyLocale(locale) === 'pt-BR' ? '(cópia)' : '(copy)'}`].slice(0, 120).join('');

export async function duplicateTemplate(workspaceId: string, userId: string, templateId: string, body: unknown, locale: string): Promise<PostTemplateDto> {
  const source = await reachable(workspaceId, userId, templateId);
  const target = validateDuplicateTarget(body);
  if (!target.ok) return refuse(target.errors);
  const row = await prisma.postTemplate.create({
    data: {workspaceId, userId, visibility: target.value.visibility, emoji: source.emoji, title: copyTitle(source.title, locale), description: source.description, body: source.body},
  });
  return toTemplateDto(await withUser(row.id), userId);
}

/** `DuplicateLibraryTemplate`: the copy carries the strings of the reader's language. */
export async function duplicateLibraryTemplate(workspaceId: string, userId: string, key: string, body: unknown, locale: string): Promise<PostTemplateDto> {
  const source: LibraryTemplateDto | null = findLibraryTemplate(key, locale);
  if (!source) throw new NotFound('Template not found');
  const target = validateDuplicateTarget(body);
  if (!target.ok) return refuse(target.errors);
  const row = await prisma.postTemplate.create({
    data: {workspaceId, userId, visibility: target.value.visibility, emoji: source.emoji, title: copyTitle(source.title, locale), description: source.description, body: source.body},
  });
  return toTemplateDto(await withUser(row.id), userId);
}
