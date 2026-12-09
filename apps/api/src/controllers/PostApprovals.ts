import {Controller, Delete, Middleware, Put, Post} from '@overnightjs/core';
import {isUuid} from '@plunk/shared';
import type {NextFunction, Request, Response} from 'express';

import {prisma} from '../database/prisma.js';
import {NotFound, ValidationError} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {approvePost, rejectPost} from '../services/posts/Approvals.js';
import {toPostDto} from '../services/posts/PostDto.js';
import {fieldError, messageFor} from '../services/posts/PostErrors.js';
import {assertPostAccess} from '../services/posts/PostPolicy.js';
import {setPostRecurrence} from '../services/posts/PostRecurrence.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const bodyOf = (req: Request): Record<string, unknown> => (req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {});

async function access(req: Request, res: Response): Promise<{workspaceId: string; userId: string; postId: string}> {
  const workspaceId = req.params.workspaceId as string;
  const userId = res.locals.auth.userId as string;
  await MembershipService.requireAccess(userId, workspaceId);
  const postId = req.params.postId as string;
  if (!isUuid(postId)) throw new NotFound('Post');
  await assertPostAccess(workspaceId, postId, userId);
  return {workspaceId, userId, postId};
}

/**
 * Approval of posts, post recurrence and the membership switch "needs approval". Session only; the rules live in the
 * services, shared by every entry point. Ported from TryPost `PostApprovalController` (approve, reject),
 * `PostRecurrenceController` and the team screen's approval switch.
 */
@Controller('workspaces')
export class PostApprovals {
  @Post(':workspaceId/posts/:postId/approve')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async approve(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId, postId} = await access(req, res);
    const result = await approvePost(workspaceId, postId, userId, bodyOf(req));
    return res.json({success: true, data: {post: toPostDto(result.post), action: result.action}});
  }

  @Post(':workspaceId/posts/:postId/reject')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async reject(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId, postId} = await access(req, res);
    return res.json({success: true, data: {post: toPostDto(await rejectPost(workspaceId, postId, userId))}});
  }

  @Put(':workspaceId/posts/:postId/recurrence')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async setRecurrence(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId, postId} = await access(req, res);
    return res.json({success: true, data: toPostDto(await setPostRecurrence(workspaceId, postId, userId, bodyOf(req)))});
  }

  @Delete(':workspaceId/posts/:postId/recurrence')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async stopRecurrence(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId, postId} = await access(req, res);
    return res.json({success: true, data: toPostDto(await setPostRecurrence(workspaceId, postId, userId, null))});
  }

  /** Owners and admins choose which members need approval (the team screen's switch). Owners and admins themselves never do. */
  @Put(':workspaceId/members/:userId/requires-approval')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async requiresApproval(req: Request, res: Response, _next: NextFunction) {
    const workspaceId = req.params.workspaceId as string;
    await MembershipService.requireAdminAccess(res.locals.auth.userId as string, workspaceId);
    const value = bodyOf(req).requires_approval;
    if (typeof value !== 'boolean') throw new ValidationError([fieldError('requires_approval', value === undefined ? 'validation.required' : 'validation.boolean')], messageFor('validation.boolean'));
    const userId = req.params.userId as string;
    const target = await prisma.membership.findUnique({where: {userId_workspaceId: {userId, workspaceId}}, select: {role: true}});
    if (!target) throw new NotFound('Member');
    if (target.role !== 'MEMBER' && value) throw new ValidationError([{field: 'requires_approval', message: 'Owners and admins always publish directly.', code: 'validation.in'}], 'Owners and admins always publish directly.');
    await prisma.membership.update({where: {userId_workspaceId: {userId, workspaceId}}, data: {requiresApproval: value}});
    await MembershipService.invalidateCache(workspaceId, userId);
    return res.json({success: true, data: {userId, requiresApproval: value}});
  }
}
