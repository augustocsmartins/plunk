import type {Prisma} from '@plunk/db';
import {type LabelInput, type SignatureInput, validateLabelInput, validateSignatureInput} from '@plunk/shared';
import type {LabelDto, LibraryPageDto, SignatureDto} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {BadRequest, NotFound, ValidationError} from '../../exceptions/index.js';
import {messageFor, violationErrors} from '../posts/PostErrors.js';
import {pageLimit} from '../posts/PostKeyset.js';

/**
 * Labels and signatures of a workspace: the lists, create, update and delete behind Settings (TryPost `Actions/Label/*`, `Actions/Signature/*`).
 * A delete is soft (`deletedAt`), like TryPost's `SoftDeletes`: posts keep their link rows and the composer data simply stops listing the label.
 * Lists are keyset pages (newest first, id as tiebreaker), never `OFFSET`.
 */

const SEARCH_MAX = 255;

/** TryPost trims every string and drops it when blank. */
export const searchTerm = (value: unknown): string => (typeof value === 'string' ? value.trim().slice(0, SEARCH_MAX) : '');

export interface Cursor {
  createdAt: Date;
  id: string;
}

export const encode = (row: Cursor): string => Buffer.from(JSON.stringify([row.createdAt.toISOString(), row.id]), 'utf8').toString('base64url');

export function decode(cursor: unknown): Cursor | null {
  if (typeof cursor !== 'string' || cursor === '') return null;
  try {
    const [createdAt, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown[];
    if (typeof createdAt !== 'string' || typeof id !== 'string' || Number.isNaN(new Date(createdAt).getTime())) throw new Error('shape');
    return {createdAt: new Date(createdAt), id};
  } catch {
    throw new BadRequest('Invalid cursor');
  }
}

/** The rows after the cursor in `createdAt desc, id desc` order; both models share the two columns, so one filter serves both. */
const after = (cursor: Cursor | null): Prisma.WorkspaceLabelWhereInput & Prisma.WorkspaceSignatureWhereInput =>
  cursor ? {OR: [{createdAt: {lt: cursor.createdAt}}, {createdAt: cursor.createdAt, id: {lt: cursor.id}}]} : {};

const orderBy = [{createdAt: 'desc'}, {id: 'desc'}] as const;

const orFail = (result: {ok: boolean; errors: Array<{field: string; code: string}>}): void => {
  if (result.ok) return;
  throw new ValidationError(violationErrors(result.errors), messageFor(result.errors[0]!.code));
};

export async function listLabels(workspaceId: string, query: {search?: unknown; cursor?: unknown; limit?: unknown}): Promise<LibraryPageDto<LabelDto>> {
  const search = searchTerm(query.search);
  const limit = pageLimit(query.limit);
  const rows = await prisma.workspaceLabel.findMany({
    where: {workspaceId, deletedAt: null, ...(search ? {name: {contains: search, mode: 'insensitive'}} : {}), ...after(decode(query.cursor))},
    orderBy: [...orderBy],
    take: limit + 1,
  });
  const page = rows.slice(0, limit);
  const counts = page.length > 0 ? await prisma.postLabel.groupBy({by: ['labelId'], where: {labelId: {in: page.map(row => row.id)}}, _count: {_all: true}}) : [];
  const byLabel = new Map(counts.map(row => [row.labelId, row._count._all]));
  const hasData = search === '' ? page.length > 0 : (await prisma.workspaceLabel.count({where: {workspaceId, deletedAt: null}, take: 1})) > 0;
  const last = page[page.length - 1];
  return {
    data: page.map(row => ({id: row.id, name: row.name, color: row.color, postsCount: byLabel.get(row.id) ?? 0})),
    nextCursor: rows.length > limit && last ? encode(last) : null,
    hasData,
    filters: {search},
  };
}

export async function createLabel(workspaceId: string, input: unknown): Promise<LabelDto> {
  const result = validateLabelInput(input);
  orFail(result);
  const data = result.value as LabelInput;
  const row = await prisma.workspaceLabel.create({data: {workspaceId, name: data.name, color: data.color}});
  return {id: row.id, name: row.name, color: row.color, postsCount: 0};
}

async function ownLabel(workspaceId: string, id: string) {
  const row = await prisma.workspaceLabel.findFirst({where: {id, workspaceId, deletedAt: null}});
  if (!row) throw new NotFound('Label');
  return row;
}

export async function updateLabel(workspaceId: string, id: string, input: unknown): Promise<LabelDto> {
  const row = await ownLabel(workspaceId, id);
  const result = validateLabelInput(input);
  orFail(result);
  const data = result.value as LabelInput;
  const updated = await prisma.workspaceLabel.update({where: {id: row.id}, data: {name: data.name, color: data.color}});
  const postsCount = await prisma.postLabel.count({where: {labelId: row.id}});
  return {id: updated.id, name: updated.name, color: updated.color, postsCount};
}

export async function deleteLabel(workspaceId: string, id: string): Promise<void> {
  const row = await ownLabel(workspaceId, id);
  await prisma.workspaceLabel.update({where: {id: row.id}, data: {deletedAt: new Date()}});
}

export async function listSignatures(workspaceId: string, query: {search?: unknown; cursor?: unknown; limit?: unknown}): Promise<LibraryPageDto<SignatureDto>> {
  const search = searchTerm(query.search);
  const limit = pageLimit(query.limit);
  const rows = await prisma.workspaceSignature.findMany({
    where: {workspaceId, deletedAt: null, ...(search ? {name: {contains: search, mode: 'insensitive'}} : {}), ...after(decode(query.cursor))},
    orderBy: [...orderBy],
    take: limit + 1,
  });
  const page = rows.slice(0, limit);
  const hasData = search === '' ? page.length > 0 : (await prisma.workspaceSignature.count({where: {workspaceId, deletedAt: null}, take: 1})) > 0;
  const last = page[page.length - 1];
  return {
    data: page.map(row => ({id: row.id, name: row.name, content: row.content})),
    nextCursor: rows.length > limit && last ? encode(last) : null,
    hasData,
    filters: {search},
  };
}

export async function createSignature(workspaceId: string, input: unknown): Promise<SignatureDto> {
  const result = validateSignatureInput(input);
  orFail(result);
  const data = result.value as SignatureInput;
  const row = await prisma.workspaceSignature.create({data: {workspaceId, name: data.name, content: data.content}});
  return {id: row.id, name: row.name, content: row.content};
}

async function ownSignature(workspaceId: string, id: string) {
  const row = await prisma.workspaceSignature.findFirst({where: {id, workspaceId, deletedAt: null}});
  if (!row) throw new NotFound('Signature');
  return row;
}

export async function updateSignature(workspaceId: string, id: string, input: unknown): Promise<SignatureDto> {
  const row = await ownSignature(workspaceId, id);
  const result = validateSignatureInput(input);
  orFail(result);
  const data = result.value as SignatureInput;
  const updated = await prisma.workspaceSignature.update({where: {id: row.id}, data: {name: data.name, content: data.content}});
  return {id: updated.id, name: updated.name, content: updated.content};
}

export async function deleteSignature(workspaceId: string, id: string): Promise<void> {
  const row = await ownSignature(workspaceId, id);
  await prisma.workspaceSignature.update({where: {id: row.id}, data: {deletedAt: new Date()}});
}
