import {Controller, Delete, Get, Middleware, Post, Put} from '@overnightjs/core';
import {isUuid} from '@plunk/shared';
import type {NextFunction, Request, Response} from 'express';

import {prisma} from '../database/prisma.js';
import {NotFound, ValidationError} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {createPosts} from '../services/posts/CreatePosts.js';
import {deletePostOrFail} from '../services/posts/DeletePost.js';
import {duplicatePost} from '../services/posts/DuplicatePost.js';
import {POST_WITH_LABELS, toPostDto} from '../services/posts/PostDto.js';
import {fieldError} from '../services/posts/PostErrors.js';
import {postGroup, setPostLabels} from '../services/posts/PostGroup.js';
import {assertPostAccess} from '../services/posts/PostPolicy.js';
import {updatePost} from '../services/posts/UpdatePost.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const body = (req: Request): Record<string, unknown> => {
  if (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) throw new ValidationError([fieldError('body', 'validation.array')]);
  return req.body as Record<string, unknown>;
};

/** Where a post came from: the dashboard, the REST API (a user API key) or the MCP server (a key sent by the MCP client). */
const createdVia = (req: Request, res: Response): 'web' | 'api' | 'mcp' => (!res.locals.auth.apiKeyId ? 'web' : String(req.headers['user-agent'] ?? '').startsWith('plunk-mcp') ? 'mcp' : 'api');

/** Every member may write posts (one who needs approval has the limits of `PostPolicy`); the role only decides who may be told to reconnect a channel. */
async function access(req: Request, res: Response): Promise<{workspaceId: string; userId: string; canManageAccounts: boolean}> {
  const workspaceId = req.params.workspaceId as string;
  const userId = res.locals.auth.userId as string;
  const membership = await MembershipService.requireAccess(userId, workspaceId);
  return {workspaceId, userId, canManageAccounts: membership.role === 'ADMIN' || membership.role === 'OWNER'};
}

/**
 * Posts of the composer: create (one independent post per channel), edit, delete, duplicate, group and labels.
 * Session (JWT cookie) only. Ported from TryPost `PostController`, `PostGroupController` and `PostLabelController`.
 */
@Controller('workspaces')
export class Posts {
  @Post(':workspaceId/posts')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async create(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId, canManageAccounts} = await access(req, res);
    const posts = await createPosts(workspaceId, userId, {...body(req), created_via: createdVia(req, res)}, {canManageAccounts});
    return res.status(201).json({success: true, data: posts.map(toPostDto)});
  }

  @Get(':workspaceId/posts/:postId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async show(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId} = await access(req, res);
    await assertPostAccess(workspaceId, req.params.postId as string, userId);
    const post = await prisma.post.findFirst({where: {id: req.params.postId as string, workspaceId}, include: POST_WITH_LABELS});
    if (!post) throw new NotFound('Post');
    return res.json({success: true, data: toPostDto(post)});
  }

  @Put(':workspaceId/posts/:postId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async update(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId, canManageAccounts} = await access(req, res);
    await assertPostAccess(workspaceId, req.params.postId as string, userId);
    const result = await updatePost(workspaceId, req.params.postId as string, body(req), userId, {canManageAccounts});
    return res.json({success: true, data: {post: toPostDto(result.post), action: result.action}});
  }

  @Delete(':workspaceId/posts/:postId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async destroy(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId} = await access(req, res);
    await assertPostAccess(workspaceId, req.params.postId as string, userId, {forDelete: true});
    await deletePostOrFail(workspaceId, req.params.postId as string, {respectStatus: true});
    return res.status(204).end();
  }

  @Post(':workspaceId/posts/:postId/duplicate')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async duplicate(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId} = await access(req, res);
    const copy = await duplicatePost(workspaceId, req.params.postId as string, userId);
    return res.status(201).json({success: true, data: toPostDto(copy)});
  }

  @Get(':workspaceId/posts/:postId/group')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async group(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await access(req, res);
    return res.json({success: true, data: (await postGroup(workspaceId, req.params.postId as string)).map(toPostDto)});
  }

  @Put(':workspaceId/posts/:postId/labels')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async labels(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await access(req, res);
    const {labels} = body(req);
    if (!Array.isArray(labels)) throw new ValidationError([fieldError('labels', labels === undefined ? 'validation.required' : 'validation.array')]);
    const errors = labels.flatMap((id, index) => (typeof id === 'string' && isUuid(id) ? [] : [fieldError(`labels.${index}`, 'validation.uuid')]));
    if (new Set(labels).size !== labels.length) errors.push(fieldError('labels', 'validation.distinct'));
    if (errors.length === 0 && labels.length > 0) {
      const found = await prisma.workspaceLabel.findMany({where: {id: {in: labels as string[]}, workspaceId, deletedAt: null}, select: {id: true}});
      const known = new Set(found.map(label => label.id));
      (labels as string[]).forEach((id, index) => void (known.has(id) || errors.push(fieldError(`labels.${index}`, 'validation.exists'))));
    }
    if (errors.length > 0) throw new ValidationError(errors, errors[0]!.message);
    // 404 before anything is written: a post of another workspace never reaches the label rows.
    return res.json({success: true, data: toPostDto(await setPostLabels(workspaceId, req.params.postId as string, labels as string[]))});
  }
}
