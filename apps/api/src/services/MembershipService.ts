import type {Membership, Prisma} from '@plunk/db';
import type {DisabledWorkspaceInfo, MemberWithEmail, OwnerInfo} from '@plunk/types';

import {prisma} from '../database/prisma.js';
import {redis, REDIS_ONE_MINUTE, wrapRedis} from '../database/redis.js';
import {HttpException} from '../exceptions/index.js';
import {Keys} from './keys.js';

const FIVE_MINUTES_IN_SECONDS = 5 * 60;

/**
 * Service for managing workspace memberships
 * Centralizes all membership-related database queries with caching
 */
export class MembershipService {
  // ============================================
  // AUTHORIZATION METHODS (Cached)
  // ============================================

  /**
   * Check if user has any access to a workspace (any role)
   * CACHED (1 min TTL) - called on every authenticated request
   */
  public static async hasAccess(userId: string, workspaceId: string): Promise<boolean> {
    return wrapRedis(
      Keys.Membership.access(userId, workspaceId),
      async () => {
        const membership = await prisma.membership.findUnique({
          where: {
            userId_workspaceId: {
              userId,
              workspaceId,
            },
          },
        });
        return membership !== null;
      },
      REDIS_ONE_MINUTE,
    );
  }

  /**
   * Check if user has admin or owner access to a workspace
   * CACHED (1 min TTL) - called before write operations
   */
  public static async hasAdminAccess(userId: string, workspaceId: string): Promise<boolean> {
    return wrapRedis(
      Keys.Membership.admin(userId, workspaceId),
      async () => {
        const membership = await prisma.membership.findFirst({
          where: {
            userId,
            workspaceId,
            role: {
              in: ['ADMIN', 'OWNER'],
            },
          },
        });
        return membership !== null;
      },
      REDIS_ONE_MINUTE,
    );
  }

  /**
   * Get user's membership with role info
   * CACHED (1 min TTL) - returns full membership or null
   */
  public static async getMembership(userId: string, workspaceId: string): Promise<Membership | null> {
    return wrapRedis(
      Keys.Membership.full(userId, workspaceId),
      async () => {
        return prisma.membership.findUnique({
          where: {
            userId_workspaceId: {
              userId,
              workspaceId,
            },
          },
        });
      },
      REDIS_ONE_MINUTE,
    );
  }

  /**
   * Require membership or throw 404
   * Uses cached getMembership internally
   */
  public static async requireAccess(userId: string, workspaceId: string): Promise<Membership> {
    const membership = await this.getMembership(userId, workspaceId);

    if (!membership) {
      throw new HttpException(404, 'Workspace not found or you do not have access');
    }

    return membership;
  }

  /**
   * Require admin/owner access or throw 403
   * Uses cached hasAdminAccess internally
   */
  public static async requireAdminAccess(userId: string, workspaceId: string): Promise<Membership> {
    const membership = await this.getMembership(userId, workspaceId);

    if (!membership) {
      throw new HttpException(404, 'Workspace not found or you do not have access');
    }

    if (membership.role !== 'ADMIN' && membership.role !== 'OWNER') {
      throw new HttpException(403, 'Insufficient permissions. Admin or owner access required.');
    }

    return membership;
  }

  // ============================================
  // MEMBER LISTING (Not Cached - Dynamic Data)
  // ============================================

  /**
   * Get all members of a workspace with user info
   * NOT CACHED - returns fresh data for member management UI
   */
  public static async getMembers(workspaceId: string): Promise<MemberWithEmail[]> {
    const memberships = await prisma.membership.findMany({
      where: {
        workspaceId,
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
          },
        },
      },
      orderBy: {
        createdAt: 'asc',
      },
    });

    return memberships.map(m => ({
      userId: m.userId,
      email: m.user.email,
      role: m.role,
      createdAt: m.createdAt,
      requiresApproval: m.requiresApproval,
    }));
  }

  /**
   * Get workspace owner
   * CACHED (5 min TTL) - owner rarely changes
   */
  public static async getOwner(workspaceId: string): Promise<OwnerInfo> {
    return wrapRedis(
      Keys.Membership.owner(workspaceId),
      async () => {
        const ownerMembership = await prisma.membership.findFirst({
          where: {
            workspaceId,
            role: 'OWNER',
          },
          include: {
            user: {
              select: {
                id: true,
                email: true,
              },
            },
          },
        });

        if (!ownerMembership) {
          throw new HttpException(404, 'Workspace owner not found');
        }

        return {
          userId: ownerMembership.userId,
          email: ownerMembership.user.email,
        };
      },
      FIVE_MINUTES_IN_SECONDS,
    );
  }

  // ============================================
  // CRUD OPERATIONS (Invalidate Cache)
  // ============================================

  /**
   * Add a member to a workspace
   * Invalidates cache for the workspace
   */
  public static async addMember(workspaceId: string, userId: string, role: 'ADMIN' | 'MEMBER'): Promise<Membership> {
    // Check if membership already exists
    const existingMembership = await prisma.membership.findUnique({
      where: {
        userId_workspaceId: {
          userId,
          workspaceId,
        },
      },
    });

    if (existingMembership) {
      throw new HttpException(409, 'User is already a member of this workspace');
    }

    // Create new membership
    const newMembership = await prisma.membership.create({
      data: {
        userId,
        workspaceId,
        role,
      },
    });

    // Invalidate cache
    await this.invalidateCache(workspaceId, userId);

    return newMembership;
  }

  /**
   * Update a member's role
   * Throws if trying to change OWNER role
   * Invalidates cache
   */
  public static async updateRole(workspaceId: string, userId: string, newRole: 'ADMIN' | 'MEMBER'): Promise<Membership> {
    // Get existing membership
    const existingMembership = await prisma.membership.findUnique({
      where: {
        userId_workspaceId: {
          userId,
          workspaceId,
        },
      },
    });

    if (!existingMembership) {
      throw new HttpException(404, 'Membership not found');
    }

    // Prevent changing OWNER role
    if (existingMembership.role === 'OWNER') {
      throw new HttpException(403, 'Cannot change the role of the workspace owner');
    }

    // Update role. Links made by someone who is no longer an admin die with the demotion.
    const updatedMembership = await prisma.$transaction(async tx => {
      const updated = await tx.membership.update({
        where: {
          userId_workspaceId: {
            userId,
            workspaceId,
          },
        },
        data: {
          role: newRole,
        },
      });

      if (newRole === 'MEMBER') {
        await this.revokePendingInvitationsBy(tx, workspaceId, userId);
      }

      return updated;
    });

    // Invalidate cache
    await this.invalidateCache(workspaceId, userId);

    return updatedMembership;
  }

  /**
   * Remove a member from a workspace
   * Throws if trying to remove OWNER
   * Invalidates cache
   */
  public static async removeMember(workspaceId: string, userId: string): Promise<void> {
    // Get existing membership
    const existingMembership = await prisma.membership.findUnique({
      where: {
        userId_workspaceId: {
          userId,
          workspaceId,
        },
      },
    });

    if (!existingMembership) {
      throw new HttpException(404, 'Membership not found');
    }

    // Prevent removing OWNER
    if (existingMembership.role === 'OWNER') {
      throw new HttpException(403, 'Cannot remove the workspace owner');
    }

    // Delete membership, and the links this person made (they would otherwise outlive their access)
    await prisma.$transaction(async tx => {
      await tx.membership.delete({
        where: {
          userId_workspaceId: {
            userId,
            workspaceId,
          },
        },
      });

      await this.revokePendingInvitationsBy(tx, workspaceId, userId);
    });

    // Invalidate cache
    await this.invalidateCache(workspaceId, userId);
  }

  /** Revoke the PENDING invitations `userId` issued in `workspaceId`. */
  private static async revokePendingInvitationsBy(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    userId: string,
  ): Promise<void> {
    await tx.workspaceInvitation.updateMany({
      where: {workspaceId, invitedByUserId: userId, status: 'PENDING'},
      data: {status: 'REVOKED'},
    });
  }

  // ============================================
  // UTILITY METHODS
  // ============================================

  /**
   * Check if user is member of any disabled workspace
   * NOT CACHED - security-critical check
   */
  public static async userHasDisabledWorkspace(userId: string): Promise<DisabledWorkspaceInfo> {
    const disabledMemberships = await prisma.membership.findMany({
      where: {
        userId,
        workspace: {
          disabled: true,
        },
      },
      include: {
        workspace: {
          select: {
            name: true,
          },
        },
      },
    });

    return {
      hasDisabledWorkspace: disabledMemberships.length > 0,
      disabledWorkspaceNames: disabledMemberships.map(m => m.workspace.name),
    };
  }

  // ============================================
  // PRIVATE CACHE MANAGEMENT
  // ============================================

  /**
   * Invalidate all caches for a workspace and user
   * Called after membership changes
   */
  public static async invalidateCache(workspaceId: string, userId?: string): Promise<void> {
    const keysToDelete: string[] = [];

    if (userId) {
      // Invalidate user-specific caches
      keysToDelete.push(
        Keys.Membership.access(userId, workspaceId),
        Keys.Membership.admin(userId, workspaceId),
        Keys.Membership.full(userId, workspaceId),
      );
    }

    // Invalidate workspace-wide caches
    keysToDelete.push(Keys.Membership.owner(workspaceId));

    // Delete all keys
    if (keysToDelete.length > 0) {
      await redis.del(...keysToDelete);
    }
  }
}
