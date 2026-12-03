/** The inbox of a member (decision D6): newest first by cursor, unread count, mark one or all as read. Across workspaces, like the e-mail switches. */
import type {InAppNotification} from '@plunk/db';

import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';

export interface InAppNotificationDto {
  id: string;
  type: string;
  title: string;
  body: string | null;
  url: string | null;
  workspace_id: string | null;
  read_at: string | null;
  created_at: string;
}

export function toInAppDto(row: InAppNotification): InAppNotificationDto {
  const data = (row.data ?? {}) as {title?: string; body?: string | null; url?: string | null};
  return {id: row.id, type: row.type, title: data.title ?? '', body: data.body ?? null, url: data.url ?? null, workspace_id: row.workspaceId, read_at: row.readAt?.toISOString() ?? null, created_at: row.createdAt.toISOString()};
}

export async function listInbox(userId: string, query: {cursor?: string; limit?: unknown; unread?: boolean} = {}) {
  const size = Number.isInteger(Number(query.limit)) && Number(query.limit) > 0 ? Math.min(Number(query.limit), 50) : 20;
  const [at, id] = query.cursor ? Buffer.from(query.cursor, 'base64url').toString().split('|') : [];
  const createdAt = new Date(at ?? '');
  const cursor = id && !Number.isNaN(createdAt.getTime()) ? {createdAt, id} : null;
  const rows = await prisma.inAppNotification.findMany({
    where: {userId, ...(query.unread ? {readAt: null} : {}), ...(cursor ? {OR: [{createdAt: {lt: cursor.createdAt}}, {createdAt: cursor.createdAt, id: {lt: cursor.id}}]} : {})},
    orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
    take: size + 1,
  });
  const items = rows.slice(0, size);
  const last = items.at(-1);
  return {items, nextCursor: rows.length > size && last ? Buffer.from(`${last.createdAt.toISOString()}|${last.id}`).toString('base64url') : null};
}

export const unreadCount = (userId: string): Promise<number> => prisma.inAppNotification.count({where: {userId, readAt: null}});

export async function markRead(userId: string, id: string): Promise<void> {
  const {count} = await prisma.inAppNotification.updateMany({where: {id, userId}, data: {readAt: new Date()}});
  if (count === 0 && !(await prisma.inAppNotification.findFirst({where: {id, userId}, select: {id: true}}))) throw new NotFound('Notification');
}

export async function markAllRead(userId: string): Promise<number> {
  return (await prisma.inAppNotification.updateMany({where: {userId, readAt: null}, data: {readAt: new Date()}})).count;
}
