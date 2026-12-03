import {Controller, Delete, Get, Middleware, Post, Put} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {NotAllowed} from '../exceptions/index.js';
import {apiGuard} from '../middleware/publicApi.js';
import {MembershipService} from '../services/MembershipService.js';
import {publishesDirectly} from '../services/posts/PostApproval.js';
import {
  activateRepurpose,
  createRepurpose,
  deleteRepurpose,
  disableRepurpose,
  findRepurpose,
  listItems,
  listRepurposes,
  pauseRepurpose,
  resumeRepurpose,
  toRepurposeDto,
  updateRepurpose,
} from '../services/repurpose/Repurposes.js';
import {SOURCE_FORMATS, SOURCE_PLATFORMS} from '../services/repurpose/SourceFetchers.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** `manageRepurposes` (TryPost `RepurposePolicy`): who publishes directly, owners and admins included; a member who needs approval cannot. */
async function manager(res: Response): Promise<{workspaceId: string; userId: string}> {
  const {userId, workspaceId} = res.locals.auth as {userId: string; workspaceId: string};
  const membership = await MembershipService.requireAccess(userId, workspaceId);
  if (!publishesDirectly({role: membership.role, requiresApproval: (membership as {requiresApproval?: boolean}).requiresApproval ?? false})) throw new NotAllowed('You are not allowed to manage repurposes.');
  return {workspaceId, userId};
}

/**
 * Repurpose REST API (TryPost `RepurposeController`, `routes/api.php` `/repurposes`): videos published on an Instagram or Facebook account are
 * replicated onto other channels. The lifecycle moves only through the action routes; the API refuses a transition the screen would never offer.
 */
@Controller('social/repurposes')
export class SocialRepurposes {
  @Get('source-formats')
  @Middleware(apiGuard)
  @CatchAsync
  public async sourceFormats(_req: Request, res: Response, _next: NextFunction) {
    await manager(res);
    return res.json({success: true, data: SOURCE_FORMATS.map(value => ({value, platforms: [...SOURCE_PLATFORMS]}))});
  }

  @Get('')
  @Middleware(apiGuard)
  @CatchAsync
  public async index(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await manager(res);
    const page = await listRepurposes(workspaceId, {cursor: text(req.query.cursor), limit: Number(req.query.limit) || undefined});
    return res.json({success: true, data: page.items, nextCursor: page.nextCursor});
  }

  @Post('')
  @Middleware(apiGuard)
  @CatchAsync
  public async store(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId} = await manager(res);
    return res.status(201).json({success: true, data: toRepurposeDto(await createRepurpose(workspaceId, userId, req.body ?? {}))});
  }

  @Get(':repurposeId')
  @Middleware(apiGuard)
  @CatchAsync
  public async show(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await manager(res);
    return res.json({success: true, data: toRepurposeDto(await findRepurpose(workspaceId, req.params.repurposeId as string))});
  }

  @Put(':repurposeId')
  @Middleware(apiGuard)
  @CatchAsync
  public async update(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await manager(res);
    return res.json({success: true, data: toRepurposeDto(await updateRepurpose(workspaceId, req.params.repurposeId as string, req.body ?? {}))});
  }

  @Delete(':repurposeId')
  @Middleware(apiGuard)
  @CatchAsync
  public async destroy(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await manager(res);
    await deleteRepurpose(workspaceId, req.params.repurposeId as string);
    return res.status(204).end();
  }

  @Post(':repurposeId/activate')
  @Middleware(apiGuard)
  @CatchAsync
  public async activate(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await manager(res);
    return res.json({success: true, data: toRepurposeDto(await activateRepurpose(workspaceId, req.params.repurposeId as string))});
  }

  @Post(':repurposeId/pause')
  @Middleware(apiGuard)
  @CatchAsync
  public async pause(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await manager(res);
    return res.json({success: true, data: toRepurposeDto(await pauseRepurpose(workspaceId, req.params.repurposeId as string))});
  }

  @Post(':repurposeId/resume')
  @Middleware(apiGuard)
  @CatchAsync
  public async resume(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await manager(res);
    return res.json({success: true, data: toRepurposeDto(await resumeRepurpose(workspaceId, req.params.repurposeId as string))});
  }

  @Post(':repurposeId/disable')
  @Middleware(apiGuard)
  @CatchAsync
  public async disable(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await manager(res);
    return res.json({success: true, data: toRepurposeDto(await disableRepurpose(workspaceId, req.params.repurposeId as string))});
  }

  @Get(':repurposeId/items')
  @Middleware(apiGuard)
  @CatchAsync
  public async items(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await manager(res);
    const page = await listItems(workspaceId, req.params.repurposeId as string, {cursor: text(req.query.cursor), limit: Number(req.query.limit) || undefined});
    return res.json({success: true, data: page.items, nextCursor: page.nextCursor});
  }
}
