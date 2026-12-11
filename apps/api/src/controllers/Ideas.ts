import {Controller, Delete, Get, Middleware, Post, Put} from '@overnightjs/core';
import {ideaFilterValues} from '@plunk/shared';
import type {NextFunction, Request, Response} from 'express';

import {NotFound} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {mediaImportRateLimit} from '../middleware/rateLimit.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {buildIdeasPage, ideaColumn} from '../services/ideas/IdeaBoard.js';
import {loadIdea} from '../services/ideas/IdeaRecords.js';
import {createIdea, deleteIdeas, duplicateIdea, importIdeaImage, linkIdea, moveIdea, updateIdea} from '../services/ideas/Ideas.js';
import {createStage, deleteStage, renameStage, reorderStages} from '../services/ideas/IdeaStages.js';
import {toCompletedUpload} from '../services/media/MediaImports.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const guard = [isAuthenticated, requireWorkspaceMember];
const workspaceOf = (req: Request): string => req.params.workspaceId as string;
const userOf = (res: Response): string => res.locals.auth.userId;
const cursorOf = (req: Request): string | null => (typeof req.query.cursor === 'string' && req.query.cursor !== '' ? req.query.cursor : null);

/**
 * The ideas board of the Create area (TryPost `IdeaController` and `IdeaStageController`): any member lists, creates, edits, moves and deletes.
 * Redirects and Inertia props become JSON. Lists are keyset pages, never offsets; a foreign id is a 404 and a stale order a 422 that changes nothing.
 */
@Controller('workspaces')
export class Ideas {
  @Get(':workspaceId/create/ideas')
  @Middleware(guard)
  @CatchAsync
  public async index(req: Request, res: Response, _next: NextFunction) {
    const view = req.query.view === 'gallery' ? 'gallery' : 'board';
    return res.set('Cache-Control', 'no-store').json({success: true, data: await buildIdeasPage(workspaceOf(req), view, ideaFilterValues(req.query), cursorOf(req))});
  }

  @Get(':workspaceId/create/idea-columns/:stageKey')
  @Middleware(guard)
  @CatchAsync
  public async column(req: Request, res: Response, _next: NextFunction) {
    return res.set('Cache-Control', 'no-store').json({success: true, data: await ideaColumn(workspaceOf(req), req.params.stageKey as string, ideaFilterValues(req.query), cursorOf(req))});
  }

  @Get(':workspaceId/create/ideas/:ideaId')
  @Middleware(guard)
  @CatchAsync
  public async show(req: Request, res: Response, _next: NextFunction) {
    const idea = await loadIdea(workspaceOf(req), req.params.ideaId as string);
    if (!idea) throw new NotFound('Idea');
    return res.set('Cache-Control', 'no-store').json({success: true, data: idea});
  }

  @Post(':workspaceId/create/ideas')
  @Middleware(guard)
  @CatchAsync
  public async store(req: Request, res: Response, _next: NextFunction) {
    return res.status(201).json({success: true, data: await createIdea(workspaceOf(req), userOf(res), req.body)});
  }

  @Put(':workspaceId/create/ideas/:ideaId')
  @Middleware(guard)
  @CatchAsync
  public async update(req: Request, res: Response, _next: NextFunction) {
    return res.json({success: true, data: await updateIdea(workspaceOf(req), req.params.ideaId as string, req.body)});
  }

  @Delete(':workspaceId/create/ideas/:ideaId')
  @Middleware(guard)
  @CatchAsync
  public async destroy(req: Request, res: Response, _next: NextFunction) {
    const ideaId = req.params.ideaId as string;
    if (!(await loadIdea(workspaceOf(req), ideaId))) throw new NotFound('Idea');
    await deleteIdeas(workspaceOf(req), {idea_ids: [ideaId]});
    return res.status(204).end();
  }

  @Delete(':workspaceId/create/ideas')
  @Middleware(guard)
  @CatchAsync
  public async bulkDestroy(req: Request, res: Response, _next: NextFunction) {
    return res.json({success: true, data: {deleted: await deleteIdeas(workspaceOf(req), req.body)}});
  }

  @Post(':workspaceId/create/ideas/:ideaId/duplicate')
  @Middleware(guard)
  @CatchAsync
  public async duplicate(req: Request, res: Response, _next: NextFunction) {
    return res.status(201).json({success: true, data: await duplicateIdea(workspaceOf(req), userOf(res), req.params.ideaId as string)});
  }

  /** The idea becomes a post: imports the image link as a temporary upload; `data` is null when there is nothing to import or it cannot be had. */
  @Post(':workspaceId/create/ideas/:ideaId/image')
  @Middleware([...guard, mediaImportRateLimit])
  @CatchAsync
  public async image(req: Request, res: Response, _next: NextFunction) {
    const media = await importIdeaImage(workspaceOf(req), req.params.ideaId as string);
    return res.json({success: true, data: media ? toCompletedUpload(media) : null});
  }

  @Put(':workspaceId/create/ideas/:ideaId/move')
  @Middleware(guard)
  @CatchAsync
  public async move(req: Request, res: Response, _next: NextFunction) {
    await moveIdea(workspaceOf(req), req.params.ideaId as string, req.body);
    return res.status(204).end();
  }

  @Put(':workspaceId/create/ideas/:ideaId/link')
  @Middleware(guard)
  @CatchAsync
  public async link(req: Request, res: Response, _next: NextFunction) {
    return res.json({success: true, data: await linkIdea(workspaceOf(req), req.params.ideaId as string, req.body)});
  }

  @Post(':workspaceId/create/idea-stages')
  @Middleware(guard)
  @CatchAsync
  public async storeStage(req: Request, res: Response, _next: NextFunction) {
    return res.status(201).json({success: true, data: await createStage(workspaceOf(req), req.body)});
  }

  @Put(':workspaceId/create/idea-stages/order')
  @Middleware(guard)
  @CatchAsync
  public async reorderStages(req: Request, res: Response, _next: NextFunction) {
    await reorderStages(workspaceOf(req), req.body);
    return res.status(204).end();
  }

  @Put(':workspaceId/create/idea-stages/:stageId')
  @Middleware(guard)
  @CatchAsync
  public async updateStage(req: Request, res: Response, _next: NextFunction) {
    return res.json({success: true, data: await renameStage(workspaceOf(req), req.params.stageId as string, req.body)});
  }

  @Delete(':workspaceId/create/idea-stages/:stageId')
  @Middleware(guard)
  @CatchAsync
  public async destroyStage(req: Request, res: Response, _next: NextFunction) {
    await deleteStage(workspaceOf(req), req.params.stageId as string);
    return res.status(204).end();
  }
}
