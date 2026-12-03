import {Controller, Get, Middleware, Post, Put} from '@overnightjs/core';
import {blocksEditing, isUuid, SCHEDULE_CEILING} from '@plunk/shared';
import type {PostScheduleActionValue} from '@plunk/types';
import type {NextFunction, Request, Response} from 'express';

import {prisma} from '../database/prisma.js';
import {NotFound, ValidationError} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {MembershipService} from '../services/MembershipService.js';
import {assertPostAccess} from '../services/posts/PostPolicy.js';
import {moveToSlot} from '../services/posts/MoveToSlot.js';
import {toPostDto} from '../services/posts/PostDto.js';
import {fieldError, messageFor, postValidation} from '../services/posts/PostErrors.js';
import {listFreeQueueSlots} from '../services/posts/QueueTimeline.js';
import {reorderQueue} from '../services/posts/ReorderQueue.js';
import {reschedulePost} from '../services/posts/ReschedulePost.js';
import {retryFailedPost} from '../services/posts/RetryFailedPost.js';
import {startManualRetry} from '../services/publishing/PostPublishQueue.js';
import {updatePost} from '../services/posts/UpdatePost.js';
import {CatchAsync} from '../utils/asyncHandler.js';

export const SCHEDULE_ACTIONS: readonly PostScheduleActionValue[] = ['draft', 'publish_now', 'queue_next', 'queue_top', 'reschedule'];

/** What `UpdatePost` receives for an action that only changes the post's status or queue position (`ScheduleAction::postChanges`). */
export const SCHEDULE_CHANGES: Record<Exclude<PostScheduleActionValue, 'reschedule'>, Record<string, unknown>> = {
  draft: {status: 'draft'},
  publish_now: {status: 'publishing'},
  queue_next: {status: 'scheduled', queue: 'next'},
  queue_top: {status: 'scheduled', queue: 'top'},
};

/** What the toast says once the action puts the post in the queue (`ScheduleAction::queuedMessage`). */
export const QUEUE_NOTICES: Partial<Record<PostScheduleActionValue, 'queue_added' | 'queue_moved_to_top'>> = {queue_next: 'queue_added', queue_top: 'queue_moved_to_top'};

const input = (req: Request): Record<string, unknown> => {
  if (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) throw new ValidationError([fieldError('body', 'validation.array')]);
  return req.body as Record<string, unknown>;
};

async function access(req: Request, res: Response): Promise<{workspaceId: string; userId: string; canManageAccounts: boolean}> {
  const workspaceId = req.params.workspaceId as string;
  const userId = res.locals.auth.userId as string;
  const membership = await MembershipService.requireAccess(userId, workspaceId);
  return {workspaceId, userId, canManageAccounts: membership.role === 'ADMIN' || membership.role === 'OWNER'};
}

/** The instant a reschedule asks for: a date string in the future and before the 2038 ceiling, or null. */
function rescheduleInput(data: Record<string, unknown>, now: Date): {scheduledAt: Date | null; queueSlot: boolean} {
  if (!Object.prototype.hasOwnProperty.call(data, 'scheduled_at')) throw postValidation('scheduled_at', 'validation.required');
  const raw = data.scheduled_at;
  let scheduledAt: Date | null = null;
  if (raw !== null) {
    scheduledAt = typeof raw === 'string' ? new Date(raw) : null;
    if (scheduledAt === null || Number.isNaN(scheduledAt.getTime())) throw postValidation('scheduled_at', 'validation.date');
    if (scheduledAt.getTime() <= now.getTime()) throw postValidation('scheduled_at', 'calendar.reschedule.errors.past');
    if (scheduledAt.getTime() >= SCHEDULE_CEILING) throw postValidation('scheduled_at', 'calendar.reschedule.errors.too_far');
  }
  if (data.queue_slot !== undefined && typeof data.queue_slot !== 'boolean') throw new ValidationError([{field: 'queue_slot', message: 'This must be true or false.', code: 'validation.boolean'}]);
  return {scheduledAt, queueSlot: data.queue_slot === true};
}

/**
 * Scheduling endpoints: a post's schedule action and the per-channel queue (reorder, move to a slot, free slots).
 * Session only. Ported from TryPost `PostScheduleController` and `ChannelQueueController`.
 */
@Controller('workspaces')
export class PostsSchedule {
  @Put(':workspaceId/posts/:postId/schedule')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async schedule(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId, canManageAccounts} = await access(req, res);
    const postId = req.params.postId as string;
    const data = input(req);
    const action = data.action;
    if (typeof action !== 'string' || !(SCHEDULE_ACTIONS as readonly string[]).includes(action)) {
      throw new ValidationError([fieldError('action', action === undefined ? 'validation.required' : 'validation.in')], messageFor('validation.in'));
    }
    const kind = action as PostScheduleActionValue;
    await assertPostAccess(workspaceId, postId, userId);
    const post = await prisma.post.findFirst({where: {id: postId, workspaceId}, select: {id: true, status: true, socialAccountId: true}});
    if (!post) throw new NotFound('Post');

    let result;
    if (kind === 'reschedule') {
      const {scheduledAt, queueSlot} = rescheduleInput(data, new Date());
      result = await reschedulePost(workspaceId, postId, scheduledAt, userId, {queueSlot});
    } else {
      // Publishing a stored post needs its channel (TryPost `assertStoredPostPublishable`).
      if (kind === 'publish_now' && !blocksEditing(post) && !post.socialAccountId) throw postValidation('social_account_id', 'posts.errors.choose_channel');
      result = await updatePost(workspaceId, postId, SCHEDULE_CHANGES[kind], userId, {canManageAccounts});
    }
    return res.json({success: true, data: {post: toPostDto(result.post), action: result.action, notice: result.action === 'finalized' ? null : (QUEUE_NOTICES[kind] ?? null)}});
  }

  /** Manual retry of a failed post (TryPost `posts:retry`). */
  @Post(':workspaceId/posts/:postId/retry')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async retry(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await access(req, res);
    const body = req.body === undefined || req.body === null ? {} : input(req);
    if (body.confirm_comment_checked !== undefined && typeof body.confirm_comment_checked !== 'boolean') throw postValidation('confirm_comment_checked', 'validation.boolean');
    const result = await retryFailedPost(workspaceId, req.params.postId as string, {commentChecked: body.confirm_comment_checked === true, dispatch: startManualRetry});
    return res.json({success: true, data: {post: toPostDto(result.post), resuming: result.resuming}});
  }

  @Get(':workspaceId/social-channels/:accountId/queue/slots')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async slots(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await access(req, res);
    const slots = await listFreeQueueSlots(workspaceId, req.params.accountId as string);
    return res.json({success: true, data: {slots: slots.map(slot => slot.toISOString())}});
  }

  @Put(':workspaceId/social-channels/:accountId/queue/order')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async reorder(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await access(req, res);
    const ids = input(req).post_ids;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 500 || ids.some(id => typeof id !== 'string' || !isUuid(id))) {
      throw new ValidationError([fieldError('post_ids', Array.isArray(ids) ? 'validation.uuid' : 'validation.required')], messageFor('validation.required'));
    }
    if (new Set(ids).size !== ids.length) throw postValidation('post_ids', 'validation.distinct');
    await reorderQueue(workspaceId, req.params.accountId as string, ids as string[]);
    return res.json({success: true});
  }

  @Put(':workspaceId/social-channels/:accountId/queue/slot')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async moveToSlot(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId} = await access(req, res);
    const data = input(req);
    if (typeof data.post_id !== 'string' || !isUuid(data.post_id)) throw postValidation('post_id', data.post_id === undefined ? 'validation.required' : 'validation.uuid');
    const slotAt = typeof data.slot_at === 'string' ? new Date(data.slot_at) : null;
    if (!slotAt || Number.isNaN(slotAt.getTime())) throw postValidation('slot_at', data.slot_at === undefined ? 'validation.required' : 'validation.date');
    const result = await moveToSlot(workspaceId, req.params.accountId as string, data.post_id, slotAt, userId);
    return res.json({success: true, data: {post: toPostDto(result.post), action: result.action}});
  }
}
