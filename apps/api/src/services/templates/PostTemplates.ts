import type {Prisma} from '@plunk/db';
import type {PostTemplateDto, TemplatePickerDto, TemplateVisibility} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {searchTerm} from '../library/WorkspaceLibrary.js';
import {filterLibrary} from './TemplateLibrary.js';

/** One page of each scope in the picker (TryPost `config('app.pagination.default')`); a longer list says so and asks for a narrower search. */
export const PICKER_PAGE_SIZE = 25;
/** TryPost truncates a longer search to 100 characters instead of refusing it. */
const SEARCH_MAX = 100;

type Row = Prisma.PostTemplateGetPayload<{include: {user: {select: {id: true; email: true}}}}>;

/** TryPost `PostTemplateResource` (Plunk users have no name, so the author is the e-mail): a team template is editable by every member, a personal one by its creator; only the creator moves visibility. */
export function toTemplateDto(row: Row, userId: string): PostTemplateDto {
  const visibility = row.visibility as TemplateVisibility;
  return {
    id: row.id,
    emoji: row.emoji,
    title: row.title,
    description: row.description,
    body: row.body,
    visibility,
    author: row.user?.email ?? null,
    canEdit: visibility === 'team' || row.userId === userId,
    canChangeVisibility: row.userId === userId,
    createdAt: row.createdAt.toISOString(),
  };
}

const withSearch = (search: string): Prisma.PostTemplateWhereInput =>
  search ? {OR: [{title: {contains: search, mode: 'insensitive'}}, {description: {contains: search, mode: 'insensitive'}}]} : {};

/** `BuildTemplatePickerData`: library + team + the reader's personal templates (never a teammate's), newest first, one extra row to learn whether more exist. */
export async function buildTemplatePicker(workspaceId: string, userId: string, query: {search?: unknown}, locale: string): Promise<TemplatePickerDto> {
  const search = searchTerm(query.search).slice(0, SEARCH_MAX);
  const read = (where: Prisma.PostTemplateWhereInput) =>
    prisma.postTemplate.findMany({
      where: {workspaceId, ...where, ...withSearch(search)},
      include: {user: {select: {id: true, email: true}}},
      orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
      take: PICKER_PAGE_SIZE + 1,
    });
  const [team, personal] = await Promise.all([read({visibility: 'team'}), read({visibility: 'personal', userId})]);
  return {
    library: filterLibrary(locale, search),
    team: team.slice(0, PICKER_PAGE_SIZE).map(row => toTemplateDto(row, userId)),
    personal: personal.slice(0, PICKER_PAGE_SIZE).map(row => toTemplateDto(row, userId)),
    hasMore: {team: team.length > PICKER_PAGE_SIZE, personal: personal.length > PICKER_PAGE_SIZE},
  };
}

/** `PostTemplatePolicy`: a team template is visible to the workspace, a personal one to its creator alone (a teammate's, or an orphan, is a 404). */
export async function deleteTemplate(workspaceId: string, userId: string, templateId: string): Promise<void> {
  const row = await prisma.postTemplate.findFirst({where: {id: templateId, workspaceId}});
  const allowed = row && (row.visibility === 'team' || (row.visibility === 'personal' && row.userId === userId));
  if (!allowed) throw new NotFound('Template not found');
  await prisma.postTemplate.delete({where: {id: row.id}});
}
