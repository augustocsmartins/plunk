import {type Prisma, type Role} from '@plunk/db';

import {prisma} from '../../database/prisma.js';

import {QueueBusyError} from './PostErrors.js';
import {type Db, queueLockConfig} from './QueueLock.js';

/**
 * The one approval rule shared by every post write (TryPost `PostApproval`): a member who needs approval may save
 * drafts, and any attempt to schedule, queue or publish is stored as pending approval instead. Owners and admins always
 * publish directly (`publishesDirectlyThrough`).
 */
export interface ApprovalAccess {
  role: Role;
  requiresApproval: boolean;
}

export const publishesDirectly = (access: ApprovalAccess | null): boolean => access !== null && (access.role !== 'MEMBER' || !access.requiresApproval);

/** Whether the actor's membership makes this write wait for approval (`PostApproval::isRequired`). */
export async function requiresApprovalIn(db: Pick<Db, 'membership'>, workspaceId: string, actorId: string | null, requestedStatus: string): Promise<boolean> {
  if (actorId === null || (requestedStatus !== 'scheduled' && requestedStatus !== 'publishing')) return false;
  const membership = await db.membership.findUnique({where: {userId_workspaceId: {userId: actorId, workspaceId}}, select: {role: true, requiresApproval: true}});
  return membership !== null && !publishesDirectly(membership);
}

/** Members who may approve: those who publish directly, in a stable order (`Workspace::approvers`). */
export async function approversOf(db: Pick<Db, 'membership'>, workspaceId: string) {
  const memberships = await db.membership.findMany({
    where: {workspaceId, OR: [{role: {in: ['OWNER', 'ADMIN']}}, {requiresApproval: false}]},
    orderBy: [{createdAt: 'asc'}, {userId: 'asc'}],
    select: {user: {select: {id: true, email: true, notificationPreference: true}}},
  });
  return memberships.map(membership => membership.user);
}

export const approvalLockKey = (postId: string): string => `post-approval:${postId}`;

const isLockTimeout = (error: unknown): boolean => {
  const text = `${(error as {code?: string})?.code ?? ''} ${(error as {message?: string})?.message ?? ''} ${JSON.stringify((error as {meta?: unknown})?.meta ?? '')}`;
  return text.includes('55P03') || text.toLowerCase().includes('lock timeout');
};

/**
 * The post's approval lock for the rest of the transaction, so approving, rejecting and editing a request never
 * interleave (`PostApproval::locked`). Re-entrant inside one transaction; a wait longer than `waitMs` is a busy queue.
 */
export async function lockApproval(tx: Db, postId: string, waitMs = queueLockConfig.waitMs): Promise<void> {
  try {
    await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = ${Math.max(1, Math.trunc(waitMs))}`);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${approvalLockKey(postId)}))`;
  } catch (error) {
    if (isLockTimeout(error)) throw new QueueBusyError();
    throw error;
  }
}

type Status = 'draft' | 'pending_approval' | 'scheduled' | 'publishing' | 'published' | 'failed';

/** Approval columns to write when a post moves between two statuses (`PostApproval::transition`). */
export function approvalTransition(from: Status, to: Status, actorId: string | null, position: string | null = null): Prisma.PostUncheckedUpdateInput {
  if (to === 'pending_approval' && from !== 'pending_approval') {
    return {approvalRequestedAt: new Date(), approvalRequestedBy: actorId, approvedBy: null, approvedAt: null, approvalQueuePosition: position};
  }
  if (to === 'pending_approval') return {approvalQueuePosition: position};
  if (from === 'pending_approval' && (to === 'scheduled' || to === 'publishing')) return {approvedBy: actorId, approvedAt: new Date(), approvalQueuePosition: null};
  if (to === 'draft') return {approvalRequestedAt: null, approvalRequestedBy: null, approvedBy: null, approvedAt: null, approvalQueuePosition: null};
  return {};
}

export const isApprovalRequest = (from: Status, to: Status): boolean => to === 'pending_approval' && from !== 'pending_approval';
export const isApproval = (from: Status, to: Status): boolean => from === 'pending_approval' && (to === 'scheduled' || to === 'publishing');

/** The member the decision is reported to: who asked for approval, else the author (`Post::approvalRequester`). */
export const approvalRequesterId = (post: {approvalRequestedBy: string | null; userId: string | null}): string | null => post.approvalRequestedBy ?? post.userId;

/**
 * The pending posts a requester did not ask for are hidden from them (`scopeVisiblePendingApprovalsFor`); an approver
 * (`viewerId` null) sees every one. A post written before `approvalRequestedBy` existed counts as its author's.
 */
export function visiblePendingWhere(viewerId: string | null): Prisma.PostWhereInput {
  if (viewerId === null) return {};
  return {OR: [{status: {not: 'pending_approval'}}, {approvalRequestedBy: viewerId}, {approvalRequestedBy: null, userId: viewerId}]};
}

/**
 * What a member who needs approval may reach (`PostPolicy`): another member's pending request is not found, and they delete
 * only the posts they wrote or a request they made that is still pending. Members who publish directly are not limited.
 */
export function postAccessErrors(access: ApprovalAccess, post: {status: string; userId: string | null; approvalRequestedBy: string | null}, viewerId: string): 'not_found' | null {
  if (publishesDirectly(access)) return null;
  return post.status === 'pending_approval' && approvalRequesterId(post) !== viewerId ? 'not_found' : null;
}

export function canDeletePost(access: ApprovalAccess, post: {status: string; userId: string | null; approvalRequestedBy: string | null}, viewerId: string): boolean {
  return publishesDirectly(access) || post.userId === viewerId || (post.status === 'pending_approval' && post.approvalRequestedBy === viewerId);
}

/** The member whose own pending requests are all they see (a requester), or null for an approver (`pendingApprovalsRequester`). */
export async function pendingViewerOf(workspaceId: string, userId: string): Promise<string | null> {
  const membership = await prisma.membership.findUnique({where: {userId_workspaceId: {userId, workspaceId}}, select: {role: true, requiresApproval: true}});
  return membership !== null && !publishesDirectly(membership) ? userId : null;
}
