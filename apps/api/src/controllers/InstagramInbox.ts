import {Controller, Get, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';
import {z} from 'zod';

import {BadRequest} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {InstagramInboxService} from '../services/social/InstagramInboxService.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const inbox = ':workspaceId/social-channels/:accountId/inbox';
const cursorSchema = z.string().min(1).max(2_048).optional();
export const conversationSchema = z.string().min(1).max(255)
  // eslint-disable-next-line no-control-regex -- rejecting control characters is intentional
  .refine(id => id !== '.' && id !== '..' && id.trim() === id && !/[\x00-\x1f\x7f]/.test(id));
const sendSchema = z.object({text: z.string().trim().min(1).max(1_000)}).strict();
const keySchema = z.string().min(1).max(255).regex(/^[\x21-\x7e]+$/);

async function authorize(req: Request, res: Response) {
  const workspaceId = req.params.workspaceId as string;
  await MembershipService.requireAccess(res.locals.auth.userId, workspaceId);
  return {workspaceId, socialAccountId: req.params.accountId as string};
}

function conversationId(req: Request) {
  const id = conversationSchema.safeParse(req.params.conversationId);
  if (!id.success) throw new BadRequest('Invalid Instagram conversation ID');
  return id.data;
}

@Controller('workspaces')
export class InstagramInbox {
  @Get(inbox)
  @Middleware([isAuthenticated])
  @CatchAsync
  public async list(req: Request, res: Response, _next: NextFunction) {
    const scope = await authorize(req, res);
    const cursor = cursorSchema.safeParse(req.query.after);
    if (!cursor.success) throw new BadRequest('Invalid Instagram inbox cursor');
    const data = await InstagramInboxService.list(scope, cursor.data);
    return res.status(200).json({success: true, data});
  }

  @Get(`${inbox}/:conversationId`)
  @Middleware([isAuthenticated])
  @CatchAsync
  public async detail(req: Request, res: Response, _next: NextFunction) {
    const scope = await authorize(req, res);
    const data = await InstagramInboxService.detail(scope, conversationId(req));
    return res.status(200).json({success: true, data});
  }

  @Post(`${inbox}/:conversationId/messages`)
  @Middleware([isAuthenticated])
  @CatchAsync
  public async send(req: Request, res: Response, _next: NextFunction) {
    const scope = await authorize(req, res);
    const body = sendSchema.safeParse(req.body);
    const key = keySchema.safeParse(req.get('Idempotency-Key'));
    if (!body.success || !key.success) throw new BadRequest('Provide text and an Idempotency-Key');
    const data = await InstagramInboxService.send(scope, conversationId(req), key.data, body.data.text);
    return res.status(data.status === 'SENT' ? 200 : 202).json({success: true, data});
  }
}
