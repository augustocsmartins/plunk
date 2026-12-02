import {Prisma} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import {BadRequest} from '../../exceptions/index.js';

/** Keyset ("cursor") pagination for the lists of posts and campaigns: never `OFFSET`, so a deep page costs what the first one does. */

/** TryPost `config('app.pagination.default')`. */
export const PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

export type KeyType = 'int' | 'ts' | 'text';
export interface KeyColumn {
  sql: Prisma.Sql;
  dir: 'asc' | 'desc';
  type: KeyType;
}

export const pageLimit = (value: unknown): number => {
  const n = typeof value === 'string' ? Number.parseInt(value, 10) : Number.NaN;
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_PAGE_SIZE) : PAGE_SIZE;
};

const cast = (type: KeyType, value: unknown): Prisma.Sql => (type === 'ts' ? Prisma.sql`${value}::timestamp` : type === 'int' ? Prisma.sql`${value}::int` : Prisma.sql`${value}`);

function decode(cursor: string | null, keys: KeyColumn[]): unknown[] | null {
  if (!cursor) return null;
  try {
    const values = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (!Array.isArray(values) || values.length !== keys.length) throw new Error('shape');
    keys.forEach((key, index) => {
      const value = values[index];
      if (key.type === 'int' ? typeof value !== 'number' : typeof value !== 'string') throw new Error('type');
      if (key.type === 'ts' && Number.isNaN(new Date(value as string).getTime())) throw new Error('date');
    });
    return values;
  } catch {
    throw new BadRequest('Invalid cursor');
  }
}

/** `(k1 > v1) OR (k1 = v1 AND k2 > v2) ...` with each key's own direction. */
function after(keys: KeyColumn[], values: unknown[]): Prisma.Sql {
  const branches = keys.map((key, index) => {
    const equal = keys.slice(0, index).map((previous, i) => Prisma.sql`${previous.sql} = ${cast(previous.type, values[i])}`);
    const op = key.dir === 'asc' ? Prisma.sql`>` : Prisma.sql`<`;
    return Prisma.sql`(${Prisma.join([...equal, Prisma.sql`${key.sql} ${op} ${cast(key.type, values[index])}`], ' AND ')})`;
  });
  return Prisma.sql`(${Prisma.join(branches, ' OR ')})`;
}

export interface KeysetInput {
  /** Table and alias, e.g. `"posts" p`. */
  from: Prisma.Sql;
  /** The alias' id column, e.g. `p."id"`. */
  idColumn: Prisma.Sql;
  where: Prisma.Sql[];
  /** Sort keys, every one non-null; the id is appended as the last (ascending) tiebreaker. */
  keys: KeyColumn[];
  limit: number;
  cursor: string | null;
}

export async function keysetIds(input: KeysetInput): Promise<{ids: string[]; nextCursor: string | null}> {
  const keys: KeyColumn[] = [...input.keys, {sql: input.idColumn, dir: 'asc', type: 'text'}];
  const values = decode(input.cursor, keys);
  const conditions = [...input.where, ...(values ? [after(keys, values)] : [])];
  const select = Prisma.join(keys.map((key, index) => Prisma.sql`${key.sql} AS ${Prisma.raw(`"k${index}"`)}`), ', ');
  const order = Prisma.join(keys.map(key => Prisma.sql`${key.sql} ${Prisma.raw(key.dir === 'asc' ? 'ASC' : 'DESC')}`), ', ');
  const rows = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT ${select} FROM ${input.from}
    WHERE ${Prisma.join(conditions, ' AND ')}
    ORDER BY ${order}
    LIMIT ${input.limit + 1}`;
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > input.limit && last
      ? Buffer.from(JSON.stringify(keys.map((key, index) => (key.type === 'ts' ? (last[`k${index}`] as Date).toISOString() : last[`k${index}`]))), 'utf8').toString('base64url')
      : null;
  return {ids: page.map(row => String(row[`k${keys.length - 1}`])), nextCursor};
}

