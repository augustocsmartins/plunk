import {randomBytes} from 'node:crypto';

import type {Prisma, Role, WorkspaceInvitation} from '@plunk/db';
import type {AcceptedInvitation, InvitationPreview, InvitationRole, WorkspaceInvitationPage, WorkspaceInvitationSummary} from '@plunk/types';

import {DASHBOARD_URI} from '../app/constants.js';
import {prisma} from '../database/prisma.js';
import {ErrorCode, HttpException} from '../exceptions/index.js';
import {MembershipService} from './MembershipService.js';

const INVITE_TTL_DAYS = 14;

export const INVALID_INVITATION_MESSAGE = 'This invitation is invalid or has expired';

/** What a valid invitation looks like to callers; `workspaceId`, `id` and `token` stay internal (the controller strips them). */
export interface ValidInvitation extends InvitationPreview {
  id: string;
  workspaceId: string;
  token: string;
}

function invalid(): HttpException {
  // One answer for unknown, revoked, accepted and expired: nothing to learn by probing.
  return new HttpException(404, INVALID_INVITATION_MESSAGE);
}

/**
 * Invite by link. The link is a bearer token, so every rule below exists to make it
 * useful only to the person it was made for: unguessable, single use, bound to one
 * normalized e-mail, time limited, revocable, and never able to grant OWNER.
 */
export class InvitationService {
  public static normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  /** 18 random bytes (144 bits) as 24 base64url characters */
  public static generateToken(): string {
    return randomBytes(18).toString('base64url');
  }

  public static expiry(from = new Date()): Date {
    const expiresAt = new Date(from);
    expiresAt.setUTCDate(expiresAt.getUTCDate() + INVITE_TTL_DAYS);
    return expiresAt;
  }

  public static buildUrl(token: string): string {
    // The token goes in the fragment: browsers never send it, so web server and proxy logs cannot record it.
    return `${DASHBOARD_URI.replace(/\/+$/, '')}/auth/signup#invite=${encodeURIComponent(token)}`;
  }

  public static toSummary(invitation: WorkspaceInvitation): WorkspaceInvitationSummary {
    return {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role as InvitationRole,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      createdAt: invitation.createdAt,
      inviteUrl: this.buildUrl(invitation.token),
    };
  }

  /**
   * Create an invitation, or renew the existing row for the same e-mail in this workspace
   * (new token, new expiry, back to PENDING, so the old link stops working).
   */
  public static async create(
    workspaceId: string,
    invitedByUserId: string,
    rawEmail: string,
    role: InvitationRole,
  ): Promise<WorkspaceInvitation> {
    if (role !== 'ADMIN' && role !== 'MEMBER') {
      throw new HttpException(400, 'Invitations can only grant the ADMIN or MEMBER role');
    }

    const workspace = await prisma.workspace.findUnique({where: {id: workspaceId}, select: {disabled: true}});

    if (!workspace) {
      throw new HttpException(404, 'Workspace not found');
    }

    if (workspace.disabled) {
      throw new HttpException(
        403,
        'This workspace has been disabled. Please contact support for assistance.',
        ErrorCode.WORKSPACE_DISABLED,
      );
    }

    const email = this.normalizeEmail(rawEmail);

    const alreadyMember = await prisma.membership.findFirst({
      where: {workspaceId, user: {email: {equals: email, mode: 'insensitive'}}},
      select: {userId: true},
    });

    if (alreadyMember) {
      throw new HttpException(409, 'User is already a member of this workspace');
    }

    return prisma.workspaceInvitation.upsert({
      where: {workspaceId_email: {workspaceId, email}},
      create: {
        workspaceId,
        email,
        role,
        token: this.generateToken(),
        invitedByUserId,
        expiresAt: this.expiry(),
      },
      update: {
        role,
        status: 'PENDING',
        token: this.generateToken(),
        invitedByUserId,
        expiresAt: this.expiry(),
        acceptedAt: null,
      },
    });
  }

  /** Pending, unexpired invitations of one workspace, newest first, keyset-paginated by `cursor` (an invitation id). */
  public static async list(workspaceId: string, cursor: string | undefined, limit: number): Promise<WorkspaceInvitationPage> {
    const rows = await prisma.workspaceInvitation.findMany({
      where: {workspaceId, status: 'PENDING', expiresAt: {gt: new Date()}},
      orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
      take: limit + 1,
      ...(cursor ? {cursor: {id: cursor}, skip: 1} : {}),
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;

    return {
      invitations: page.map(row => this.toSummary(row)),
      cursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
      hasMore,
    };
  }

  /** Revoke a PENDING invitation of this workspace. The workspace id is part of the match, so ids of other workspaces are 404. */
  public static async revoke(workspaceId: string, invitationId: string): Promise<void> {
    const result = await prisma.workspaceInvitation.updateMany({
      where: {id: invitationId, workspaceId, status: 'PENDING'},
      data: {status: 'REVOKED'},
    });

    if (result.count !== 1) {
      throw new HttpException(404, 'Invitation not found');
    }
  }

  /** The invitation behind `token` if it can still be accepted; marks it EXPIRED when it ran out. */
  public static async findValid(token: string): Promise<ValidInvitation | null> {
    const invitation = await prisma.workspaceInvitation.findUnique({
      where: {token},
      include: {workspace: {select: {name: true, disabled: true}}},
    });

    // A disabled workspace takes no new people: same answer as any other unusable link.
    if (!invitation || invitation.status !== 'PENDING' || invitation.workspace.disabled) {
      return null;
    }

    if (invitation.expiresAt.getTime() <= Date.now()) {
      await prisma.workspaceInvitation.updateMany({
        where: {id: invitation.id, status: 'PENDING'},
        data: {status: 'EXPIRED'},
      });
      return null;
    }

    return {
      id: invitation.id,
      workspaceId: invitation.workspaceId,
      token: invitation.token,
      email: invitation.email,
      role: invitation.role as InvitationRole,
      workspaceName: invitation.workspace.name,
    };
  }

  /** Accept as an existing, logged-in user. The session e-mail must equal the invited one. */
  public static async accept(token: string, userId: string, userEmail: string): Promise<AcceptedInvitation> {
    const invitation = await this.findValid(token);

    if (!invitation) {
      throw invalid();
    }

    if (this.normalizeEmail(userEmail) !== invitation.email) {
      throw new HttpException(403, 'This invitation was issued to a different e-mail address');
    }

    const role = await prisma.$transaction(tx => this.claim(tx, invitation, userId));
    await MembershipService.invalidateCache(invitation.workspaceId, userId);

    return {workspaceId: invitation.workspaceId, workspaceName: invitation.workspaceName, role};
  }

  /**
   * Accept inside the signup transaction, so the account and its membership exist together or not at all.
   * Re-reads the invitation in `tx`; throws the same generic 404 for every reason it cannot be used.
   */
  public static async acceptForNewUser(
    tx: Prisma.TransactionClient,
    token: string,
    userId: string,
    userEmail: string,
  ): Promise<{workspaceId: string}> {
    const row = await tx.workspaceInvitation.findUnique({
      where: {token},
      include: {workspace: {select: {disabled: true}}},
    });

    if (
      !row ||
      row.workspace.disabled ||
      row.status !== 'PENDING' ||
      row.expiresAt.getTime() <= Date.now() ||
      row.email !== this.normalizeEmail(userEmail)
    ) {
      throw invalid();
    }

    await this.claim(tx, {id: row.id, workspaceId: row.workspaceId, token: row.token, role: row.role}, userId);
    return {workspaceId: row.workspaceId};
  }

  /**
   * Single-use claim. `updateMany` with `status: PENDING` is the lock: of two concurrent claims
   * the second waits for the first to commit, re-evaluates the condition and matches nothing.
   * The claim matches id AND token: a link renewed after the invitation was read no longer
   * matches, so the old link cannot finish an acceptance the admin already revoked.
   * Never creates an OWNER membership and never changes the role of an existing member
   * (an invitation can add people, not promote or demote them).
   */
  private static async claim(
    tx: Prisma.TransactionClient,
    invitation: {id: string; workspaceId: string; token: string; role: Role},
    userId: string,
  ): Promise<Role> {
    const now = new Date();
    const claimed = await tx.workspaceInvitation.updateMany({
      where: {id: invitation.id, token: invitation.token, status: 'PENDING', expiresAt: {gt: now}},
      data: {status: 'ACCEPTED', acceptedAt: now},
    });

    if (claimed.count !== 1) {
      throw invalid();
    }

    const role: Role = invitation.role === 'ADMIN' ? 'ADMIN' : 'MEMBER';
    const existing = await tx.membership.findUnique({
      where: {userId_workspaceId: {userId, workspaceId: invitation.workspaceId}},
    });

    if (!existing) {
      await tx.membership.create({data: {userId, workspaceId: invitation.workspaceId, role}});
      return role;
    }

    return existing.role;
  }
}
