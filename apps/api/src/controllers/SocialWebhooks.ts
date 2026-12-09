import {Controller, Delete, Get, Middleware, Post, Put} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {adminActor, apiGuard} from '../middleware/publicApi.js';
import {
  createWebhook,
  deleteWebhook,
  findWebhook,
  listLogs,
  listWebhooks,
  replayLog,
  rotateSecret,
  sendTest,
  toLogDto,
  toWebhookDto,
  updateWebhook,
} from '../services/webhooks/WebhookService.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const query = (req: Request) => ({cursor: req.query.cursor as string | undefined, limit: req.query.limit});

/**
 * Outgoing webhooks (TryPost `WebhookController`, `routes/api.php` `/webhooks`): the admins of the workspace create, edit, test, rotate the
 * secret, read the delivery log (kept 7 days) and replay a delivery. The list never shows the signing secret; create, show and rotate do.
 */
@Controller('social/webhooks')
export class SocialWebhooks {
  @Get('')
  @Middleware(apiGuard)
  @CatchAsync
  public async index(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await adminActor(res);
    const page = await listWebhooks(workspaceId, query(req));
    return res.set('Cache-Control', 'no-store').json({success: true, data: page.items.map(row => toWebhookDto(row)), nextCursor: page.nextCursor});
  }

  @Post('')
  @Middleware(apiGuard)
  @CatchAsync
  public async store(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await adminActor(res);
    const {webhook} = await createWebhook(workspaceId, req.body);
    return res.status(201).json({success: true, data: toWebhookDto(webhook, true)});
  }

  @Get(':webhookId')
  @Middleware(apiGuard)
  @CatchAsync
  public async show(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await adminActor(res);
    return res.set('Cache-Control', 'no-store').json({success: true, data: toWebhookDto(await findWebhook(workspaceId, req.params.webhookId as string), true)});
  }

  @Put(':webhookId')
  @Middleware(apiGuard)
  @CatchAsync
  public async update(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await adminActor(res);
    return res.json({success: true, data: toWebhookDto(await updateWebhook(workspaceId, req.params.webhookId as string, req.body))});
  }

  @Delete(':webhookId')
  @Middleware(apiGuard)
  @CatchAsync
  public async destroy(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await adminActor(res);
    await deleteWebhook(workspaceId, req.params.webhookId as string);
    return res.status(204).end();
  }

  @Post(':webhookId/send-test')
  @Middleware(apiGuard)
  @CatchAsync
  public async test(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await adminActor(res);
    await sendTest(workspaceId, req.params.webhookId as string);
    return res.json({success: true, data: {tested: true}});
  }

  @Post(':webhookId/rotate-secret')
  @Middleware(apiGuard)
  @CatchAsync
  public async rotate(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await adminActor(res);
    const {webhook} = await rotateSecret(workspaceId, req.params.webhookId as string);
    return res.json({success: true, data: toWebhookDto(webhook, true)});
  }

  @Get(':webhookId/logs')
  @Middleware(apiGuard)
  @CatchAsync
  public async logs(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await adminActor(res);
    const page = await listLogs(workspaceId, req.params.webhookId as string, query(req));
    return res.set('Cache-Control', 'no-store').json({success: true, data: page.items.map(toLogDto), nextCursor: page.nextCursor});
  }

  @Post(':webhookId/logs/:logId/replay')
  @Middleware(apiGuard)
  @CatchAsync
  public async replay(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await adminActor(res);
    await replayLog(workspaceId, req.params.webhookId as string, req.params.logId as string);
    return res.json({success: true, data: {replayed: true}});
  }
}
