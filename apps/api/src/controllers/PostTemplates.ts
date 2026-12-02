import {Controller, Delete, Get, Middleware} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {isAuthenticated} from '../middleware/auth.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {resolveLocale} from '../services/ai/AiService.js';
import {buildTemplatePicker, deleteTemplate} from '../services/templates/PostTemplates.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/**
 * Post templates behind the composer's Templates panel (TryPost `PostTemplateController::picker` and `destroy`, `BuildTemplatePickerData`).
 * Any member reads the picker; a team template is deleted by any member, a personal one by its creator. Create, edit and duplicate come with D10.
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
}
