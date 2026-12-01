import {Controller, Delete, Get, Middleware, Patch, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';
import {InvitationSchemas, MembershipSchemas, UtilitySchemas} from '@plunk/shared';

import {prisma} from '../database/prisma.js';
import {HttpException} from '../exceptions/index.js';
import {isAuthenticated, requireAuth, requireEmailVerified} from '../middleware/auth.js';
import {DomainService} from '../services/DomainService.js';
import {InvitationService} from '../services/InvitationService.js';
import {MembershipService} from '../services/MembershipService.js';
import {WorkspaceService} from '../services/WorkspaceService.js';
import {SecurityService} from '../services/SecurityService.js';
import {CatchAsync} from '../utils/asyncHandler.js';

// Workspace metadata can be read before a dashboard user has selected a workspace.
export const authenticateWorkspaceMetadata = (req: Request, res: Response, next: NextFunction) => {
  if (req.headers.authorization) return requireAuth(req, res, next);
  try {
    return isAuthenticated(req, res, next);
  } catch (error) {
    return next(error);
  }
};

@Controller('workspaces')
export class Workspaces {
  /**
   * Get all workspaces for the authenticated user (JWT) or single workspace (API key)
   * GET /workspaces
   */
  @Get('')
  @Middleware([authenticateWorkspaceMetadata])
  @CatchAsync
  private async list(req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;

    // For API key auth, return the single workspace
    if (auth.type === 'apiKey' && auth.workspaceId) {
      const workspace = await WorkspaceService.id(auth.workspaceId);
      if (!workspace) {
        throw new HttpException(404, 'Workspace not found');
      }

      // Get first verified domain as default sender domain
      const verifiedDomains = await DomainService.getVerifiedDomains(auth.workspaceId);
      const defaultSenderDomain = verifiedDomains.length > 0 ? verifiedDomains[0]!.domain : null;

      return res.json({
        success: true,
        data: {
          id: workspace.id,
          name: workspace.name,
          defaultSenderDomain,
          createdAt: workspace.createdAt,
        },
      });
    }

    // For JWT auth, return all workspaces the user has access to
    if (auth.type === 'jwt' && auth.userId) {
      const memberships = await prisma.membership.findMany({
        where: {userId: auth.userId},
        include: {
          workspace: true,
        },
        orderBy: {
          createdAt: 'desc',
        },
      });

      // Get verified domains for all workspaces in parallel
      const workspacesWithDomains = await Promise.all(
        memberships.map(async membership => {
          const verifiedDomains = await DomainService.getVerifiedDomains(membership.workspaceId);
          const defaultSenderDomain = verifiedDomains.length > 0 ? verifiedDomains[0]!.domain : null;

          return {
            id: membership.workspace.id,
            name: membership.workspace.name,
            defaultSenderDomain,
            createdAt: membership.workspace.createdAt,
          };
        }),
      );

      return res.json({
        success: true,
        data: workspacesWithDomains,
      });
    }

    throw new HttpException(401, 'Authentication required');
  }

  /**
   * Get workspace setup state for dashboard quick start
   * GET /workspaces/:id/setup-state
   */
  @Get(':id/setup-state')
  @Middleware([requireAuth, requireEmailVerified])
  @CatchAsync
  private async getSetupState(req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;
    const {id} = UtilitySchemas.id.parse(req.params);

    // Verify user has access to this workspace
    await MembershipService.requireAccess(auth.userId!, id);

    // Get workspace with relevant data
    const workspace = await prisma.workspace.findUnique({
      where: {id},
      select: {
        subscription: true,
        _count: {
          select: {
            contacts: true,
            domains: {
              where: {verified: true},
            },
            workflows: {
              where: {enabled: true},
            },
          },
        },
      },
    });

    if (!workspace) {
      throw new HttpException(404, 'Workspace not found');
    }

    // Get last sent campaign
    const lastCampaign = await prisma.campaign.findFirst({
      where: {
        workspaceId: id,
        status: 'SENT',
        sentAt: {not: null},
      },
      orderBy: {
        sentAt: 'desc',
      },
      select: {
        sentAt: true,
      },
    });

    return res.json({
      success: true,
      data: {
        hasSubscription: !!workspace.subscription,
        hasVerifiedDomain: workspace._count.domains > 0,
        contactCount: workspace._count.contacts,
        lastCampaignSentAt: lastCampaign?.sentAt || null,
        hasEnabledWorkflow: workspace._count.workflows > 0,
      },
    });
  }

  /**
   * Get workspace security metrics
   * GET /workspaces/:id/security
   */
  @Get(':id/security')
  @Middleware([requireAuth, requireEmailVerified])
  @CatchAsync
  private async getSecurityMetrics(req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;
    const {id} = UtilitySchemas.id.parse(req.params);

    // Verify user has access to this workspace
    await MembershipService.requireAccess(auth.userId!, id);

    // Use existing SecurityService
    const metrics = await SecurityService.getWorkspaceSecurityMetrics(id);

    return res.json({
      success: true,
      data: metrics,
    });
  }

  /**
   * Get all members of a workspace
   * GET /workspaces/:id/members
   */
  @Get(':id/members')
  @Middleware([requireAuth, requireEmailVerified])
  @CatchAsync
  private async getMembers(req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;
    const {id} = UtilitySchemas.id.parse(req.params);

    // Verify user has access to this workspace
    await MembershipService.requireAccess(auth.userId!, id);

    // Get all members of the workspace
    const members = await MembershipService.getMembers(id);

    return res.json({
      success: true,
      data: members,
    });
  }

  /**
   * Add a member to a workspace by email
   * POST /workspaces/:id/members
   * Body: { email: string, role?: 'ADMIN' | 'MEMBER' }
   */
  @Post(':id/members')
  @Middleware([requireAuth, requireEmailVerified])
  @CatchAsync
  private async addMember(req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;
    const {id} = UtilitySchemas.id.parse(req.params);

    // Validate params
    if (!id) {
      throw new HttpException(400, 'Workspace ID is required');
    }

    // Validate and parse request body
    const parseResult = MembershipSchemas.addMember.safeParse(req.body);
    if (!parseResult.success) {
      throw new HttpException(400, parseResult.error.errors[0]?.message || 'Invalid request body');
    }

    const {email, role} = parseResult.data;

    // Verify current user is ADMIN or OWNER
    await MembershipService.requireAdminAccess(auth.userId!, id);

    // Find user by email
    const userToAdd = await prisma.user.findUnique({
      where: {email: email.toLowerCase()},
      select: {id: true, email: true},
    });

    if (!userToAdd) {
      throw new HttpException(404, 'User with this email does not have an account');
    }

    // Add member to workspace
    const newMembership = await MembershipService.addMember(id, userToAdd.id, role);

    return res.json({
      success: true,
      data: {
        userId: userToAdd.id,
        email: userToAdd.email,
        role: newMembership.role,
      },
    });
  }

  /**
   * Update a member's role
   * PATCH /workspaces/:id/members/:userId
   * Body: { role: 'ADMIN' | 'MEMBER' }
   */
  @Patch(':id/members/:userId')
  @Middleware([requireAuth, requireEmailVerified])
  @CatchAsync
  private async updateMemberRole(req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;
    const {id, userId} = req.params;

    // Validate params
    if (!id) {
      throw new HttpException(400, 'Workspace ID is required');
    }
    if (!userId) {
      throw new HttpException(400, 'User ID is required');
    }

    // Validate and parse request body
    const parseResult = MembershipSchemas.updateRole.safeParse(req.body);
    if (!parseResult.success) {
      throw new HttpException(400, parseResult.error.errors[0]?.message || 'Invalid request body');
    }

    const {role} = parseResult.data;

    // Verify current user is ADMIN or OWNER
    await MembershipService.requireAdminAccess(auth.userId!, id);

    // Get user info
    const user = await prisma.user.findUnique({
      where: {id: userId},
      select: {id: true, email: true},
    });

    if (!user) {
      throw new HttpException(404, 'User not found');
    }

    // Update role (service handles validation)
    await MembershipService.updateRole(id, userId, role);

    return res.json({
      success: true,
      data: {
        userId: user.id,
        email: user.email,
        role,
      },
    });
  }

  /**
   * Remove a member from a workspace
   * DELETE /workspaces/:id/members/:userId
   */
  @Delete(':id/members/:userId')
  @Middleware([requireAuth, requireEmailVerified])
  @CatchAsync
  private async removeMember(req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;
    const {id, userId} = req.params;

    // Validate params
    if (!id) {
      throw new HttpException(400, 'Workspace ID is required');
    }
    if (!userId) {
      throw new HttpException(400, 'User ID is required');
    }

    // Verify current user is ADMIN or OWNER
    await MembershipService.requireAdminAccess(auth.userId!, id);

    // Cannot remove yourself
    if (userId === auth.userId) {
      throw new HttpException(403, 'You cannot remove yourself from the workspace');
    }

    // Remove member (service handles validation)
    await MembershipService.removeMember(id, userId);

    return res.json({
      success: true,
      data: {message: 'Member removed successfully'},
    });
  }

  /**
   * Invite someone by link (no e-mail is sent; the admin copies the link)
   * POST /workspaces/:id/invitations
   * Body: { email: string, role?: 'ADMIN' | 'MEMBER' }
   * Session users only: an invitation is attributed to a person.
   */
  @Post(':id/invitations')
  @Middleware([isAuthenticated, requireEmailVerified])
  @CatchAsync
  private async createInvitation(req: Request, res: Response, _next: NextFunction) {
    const userId = res.locals.auth.userId as string;
    const {id} = UtilitySchemas.id.parse(req.params);

    const parseResult = MembershipSchemas.invite.safeParse(req.body);
    if (!parseResult.success) {
      throw new HttpException(400, parseResult.error.errors[0]?.message || 'Invalid request body');
    }

    // 404 for non-members, 403 for MEMBER: only ADMIN/OWNER of THIS workspace may invite
    await MembershipService.requireAdminAccess(userId, id);

    const invitation = await InvitationService.create(id, userId, parseResult.data.email, parseResult.data.role);

    return res.json({success: true, data: InvitationService.toSummary(invitation)});
  }

  /**
   * Pending invitations, newest first
   * GET /workspaces/:id/invitations?cursor=<last id>&limit=20
   * Response data: { invitations: WorkspaceInvitationSummary[], cursor: string | null, hasMore: boolean }
   */
  @Get(':id/invitations')
  @Middleware([isAuthenticated, requireEmailVerified])
  @CatchAsync
  private async listInvitations(req: Request, res: Response, _next: NextFunction) {
    const userId = res.locals.auth.userId as string;
    const {id} = UtilitySchemas.id.parse(req.params);
    const {cursor, limit} = InvitationSchemas.list.parse(req.query);

    await MembershipService.requireAdminAccess(userId, id);

    // The links are bearer tokens: never cache them
    res.set('Cache-Control', 'no-store');
    return res.json({success: true, data: await InvitationService.list(id, cursor, limit)});
  }

  /**
   * Revoke a pending invitation
   * DELETE /workspaces/:id/invitations/:invitationId
   */
  @Delete(':id/invitations/:invitationId')
  @Middleware([isAuthenticated, requireEmailVerified])
  @CatchAsync
  private async revokeInvitation(req: Request, res: Response, _next: NextFunction) {
    const userId = res.locals.auth.userId as string;
    const {id, invitationId} = InvitationSchemas.revoke.parse(req.params);

    await MembershipService.requireAdminAccess(userId, id);
    await InvitationService.revoke(id, invitationId);

    return res.json({success: true, data: {message: 'Invitation revoked'}});
  }

  /**
   * Get a specific workspace by ID
   * GET /workspaces/:id
   * Note: This must come after all specific routes like :id/setup-state, :id/security, etc.
   */
  @Get(':id')
  @Middleware([authenticateWorkspaceMetadata])
  @CatchAsync
  private async get(req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;
    const {id} = UtilitySchemas.id.parse(req.params);

    // For API key auth, verify the workspace ID matches
    if (auth.type === 'apiKey' && auth.workspaceId) {
      if (auth.workspaceId !== id) {
        throw new HttpException(403, 'You can only access your own workspace');
      }
    }

    // For JWT auth, verify user has access
    if (auth.type === 'jwt' && auth.userId) {
      await MembershipService.requireAccess(auth.userId, id);
    }

    const workspace = await WorkspaceService.id(id);
    if (!workspace) {
      throw new HttpException(404, 'Workspace not found');
    }

    // Get first verified domain as default sender domain
    const verifiedDomains = await DomainService.getVerifiedDomains(id);
    const defaultSenderDomain = verifiedDomains.length > 0 ? verifiedDomains[0]!.domain : null;

    return res.json({
      success: true,
      data: {
        id: workspace.id,
        name: workspace.name,
        defaultSenderDomain,
        createdAt: workspace.createdAt,
      },
    });
  }
}
