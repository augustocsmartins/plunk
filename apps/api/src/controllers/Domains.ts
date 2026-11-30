import {Controller, Delete, Get, Middleware, Post} from '@overnightjs/core';
import {DomainSchemas, UtilitySchemas} from '@plunk/shared';
import type {NextFunction, Request, Response} from 'express';

import {redis} from '../database/redis.js';
import {NotAllowed, NotFound} from '../exceptions/index.js';
import {requireAuth, requireEmailVerified} from '../middleware/auth.js';
import {DomainService} from '../services/DomainService.js';
import {Keys} from '../services/keys.js';
import {MembershipService} from '../services/MembershipService.js';
import {SecurityService} from '../services/SecurityService.js';
import {CatchAsync} from '../utils/asyncHandler.js';

@Controller('domains')
export class Domains {
  /**
   * Get all domains for a workspace
   */
  @Get('workspace/:workspaceId')
  @Middleware([requireAuth, requireEmailVerified])
  @CatchAsync
  public async getWorkspaceDomains(_req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;

    const domains = await DomainService.getWorkspaceDomains(auth.workspaceId!);

    return res.status(200).json(domains);
  }

  /**
   * Add a new domain to a workspace
   */
  @Post('')
  @Middleware([requireAuth, requireEmailVerified])
  @CatchAsync
  public async addDomain(req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;
    const {domain} = DomainSchemas.create.parse(req.body);
    const workspaceId = auth.workspaceId!;

    // Require admin role for JWT users (API keys bypass — workspace-scoped by design)
    if (auth.type === 'jwt') {
      await MembershipService.requireAdminAccess(auth.userId!, workspaceId);
    }

    // Block domain changes on disabled workspaces
    const isDisabled = await SecurityService.isWorkspaceDisabled(workspaceId);
    if (isDisabled) {
      throw new NotAllowed(
        'This workspace has been disabled. Please contact support for assistance.',
      );
    }

    // Block subdomains whose root domain belongs to a disabled workspace
    const rootCheck = await DomainService.checkSubdomainOfDisabledRoot(domain);
    if (rootCheck.blocked) {
      throw new NotAllowed(
        'This domain cannot be added at this time. Please contact support for assistance.',
      );
    }

    // Check if domain is already linked to another workspace
    const ownershipCheck = await DomainService.checkDomainOwnership(domain, auth.userId);

    if (ownershipCheck.exists) {
      if (ownershipCheck.workspaceId === workspaceId) {
        return res.status(400).json({
          error: 'This domain is already linked to this workspace.',
        });
      }

      // If domain exists and user is a member of that workspace, allow it
      if (ownershipCheck.isMember) {
        return res.status(400).json({
          error: `This domain is already linked to workspace "${ownershipCheck.workspaceName}". You are a member of that workspace, so you can use the domain from there.`,
        });
      }

      // Domain exists but user is not a member - deny access
      return res.status(403).json({
        error: 'This domain is already linked to another workspace. Only members of that workspace can use this domain.',
      });
    }

    try {
      const newDomain = await DomainService.addDomain(workspaceId, domain);

      await redis.del(Keys.Domain.workspace(workspaceId));

      return res.status(201).json(newDomain);
    } catch (error) {
      if (error instanceof Error) {
        return res.status(400).json({error: error.message});
      }
      throw error;
    }
  }

  /**
   * Check verification status for a domain
   */
  @Get(':id/verify')
  @Middleware([requireAuth, requireEmailVerified])
  @CatchAsync
  public async checkVerification(req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;
    const {id} = UtilitySchemas.id.parse(req.params);

    const domain = await DomainService.id(id);

    if (!domain || domain.workspaceId !== auth.workspaceId) {
      throw new NotFound('Domain not found');
    }

    const verificationStatus = await DomainService.checkVerification(id);

    // Invalidate cache if status changed
    await redis.del(Keys.Domain.id(id));
    await redis.del(Keys.Domain.workspace(domain.workspaceId));

    return res.status(200).json(verificationStatus);
  }

  /**
   * Remove a domain from a workspace
   */
  @Delete(':id')
  @Middleware([requireAuth, requireEmailVerified])
  @CatchAsync
  public async removeDomain(req: Request, res: Response, _next: NextFunction) {
    const auth = res.locals.auth;
    const {id} = UtilitySchemas.id.parse(req.params);

    const domain = await DomainService.id(id);

    if (!domain || domain.workspaceId !== auth.workspaceId) {
      throw new NotFound('Domain not found');
    }

    // Require admin role for JWT users (API keys bypass — workspace-scoped by design)
    if (auth.type === 'jwt') {
      await MembershipService.requireAdminAccess(auth.userId!, domain.workspaceId);
    }

    // Block domain changes on disabled workspaces
    const isDisabled = await SecurityService.isWorkspaceDisabled(domain.workspaceId);
    if (isDisabled) {
      throw new NotAllowed(
        'This workspace has been disabled. Please contact support for assistance.',
      );
    }

    await DomainService.removeDomain(id);

    await redis.del(Keys.Domain.id(id));
    await redis.del(Keys.Domain.workspace(domain.workspaceId));

    return res.status(200).json({success: true});
  }
}
