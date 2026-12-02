import {Controller, Delete, Get, Middleware, Post, Put} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {isAuthenticated} from '../middleware/auth.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {resolveLocale} from '../services/ai/AiService.js';
import {buildTemplatePicker, deleteTemplate} from '../services/templates/PostTemplates.js';
import {buildTemplatesPage, createTemplate, duplicateLibraryTemplate, duplicateTemplate, updateTemplate} from '../services/templates/TemplatesPage.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/**
 * Post templates behind the composer's Templates panel (TryPost `PostTemplateController::picker` and `destroy`, `BuildTemplatePickerData`).
 * Any member reads the picker and the Templates page; a team template is edited, duplicated and deleted by any member, a personal one by its creator
 * (only the creator moves the visibility). The reader's language comes from `locale` (query or body) or `Accept-Language`: Plunk keeps no language per user.
 */
@Controller('workspaces')
export class PostTemplates {
  @Get(':workspaceId/post-templates/picker')
  @Middleware([isAuthenticated, requireWorkspaceMember])
  @CatchAsync
  public async picker(req: Request, res: Response, _next: NextFunction) {
    const locale = resolveLocale(req.query.locale ?? req.headers['accept-language']);
    const data = await buildTemplatePicker(req.params.workspaceId as string, res.locals.auth.userId, req.query, locale);
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Delete(':workspaceId/post-templates/:templateId')
  @Middleware([isAuthenticated, requireWorkspaceMember])
  @CatchAsync
  public async destroy(req: Request, res: Response, _next: NextFunction) {
    await deleteTemplate(req.params.workspaceId as string, res.locals.auth.userId, req.params.templateId as string);
    return res.status(204).end();
  }

  @Get(':workspaceId/create/templates')
  @Middleware([isAuthenticated, requireWorkspaceMember])
  @CatchAsync
  public async page(req: Request, res: Response, _next: NextFunction) {
    const data = await buildTemplatesPage(req.params.workspaceId as string, res.locals.auth.userId, req.query, resolveLocale(req.query.locale ?? req.headers['accept-language']));
    return res.set('Cache-Control', 'no-store').json({success: true, data});
  }

  @Post(':workspaceId/post-templates')
  @Middleware([isAuthenticated, requireWorkspaceMember])
  @CatchAsync
  public async store(req: Request, res: Response, _next: NextFunction) {
    return res.status(201).json({success: true, data: await createTemplate(req.params.workspaceId as string, res.locals.auth.userId, req.body)});
  }

  @Put(':workspaceId/post-templates/:templateId')
  @Middleware([isAuthenticated, requireWorkspaceMember])
  @CatchAsync
  public async update(req: Request, res: Response, _next: NextFunction) {
    return res.json({success: true, data: await updateTemplate(req.params.workspaceId as string, res.locals.auth.userId, req.params.templateId as string, req.body)});
  }

  @Post(':workspaceId/post-templates/library/:key/duplicate')
  @Middleware([isAuthenticated, requireWorkspaceMember])
  @CatchAsync
  public async duplicateLibrary(req: Request, res: Response, _next: NextFunction) {
    const locale = resolveLocale(req.body?.locale ?? req.headers['accept-language']);
    return res.status(201).json({success: true, data: await duplicateLibraryTemplate(req.params.workspaceId as string, res.locals.auth.userId, req.params.key as string, req.body, locale)});
  }

  @Post(':workspaceId/post-templates/:templateId/duplicate')
  @Middleware([isAuthenticated, requireWorkspaceMember])
  @CatchAsync
  public async duplicate(req: Request, res: Response, _next: NextFunction) {
    const locale = resolveLocale(req.body?.locale ?? req.headers['accept-language']);
    return res.status(201).json({success: true, data: await duplicateTemplate(req.params.workspaceId as string, res.locals.auth.userId, req.params.templateId as string, req.body, locale)});
  }
}
