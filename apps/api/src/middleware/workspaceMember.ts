import type {NextFunction, Request, Response} from 'express';

import {MembershipService} from '../services/MembershipService.js';

/** Membership is checked before a rate limit, so outsiders can never spend a workspace's budget. */
export const requireWorkspaceMember = async (req: Request, res: Response, next: NextFunction) => {
  try {
    await MembershipService.requireAccess(res.locals.auth?.userId, req.params.workspaceId as string);
    next();
  } catch (error) {
    next(error);
  }
};
