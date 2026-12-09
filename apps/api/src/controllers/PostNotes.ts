import {Controller, Delete, Get, Middleware, Post, Put} from '@overnightjs/core';
import {isUuid} from '@plunk/shared';
import type {NextFunction, Request, Response} from 'express';

import {NotFound} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {addReaction, createNote, deleteNote, listMentionables, listNotes, notePostFor, removeReaction, showNote, updateNote} from '../services/posts/PostNotes.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const bodyOf = (req: Request): Record<string, unknown> => (req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {});
const scalar = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

async function scope(req: Request, res: Response) {
  const userId = res.locals.auth.userId as string;
  const postId = req.params.postId as string;
  if (!isUuid(postId)) throw new NotFound('Post');
  return {userId, post: await notePostFor(req.params.workspaceId as string, postId, userId)};
}

/**
 * Notes on a post, with mentions and reactions. Session only; every member who sees the post reads and writes, and only a
 * note's author edits or deletes it. Ported from TryPost `PostNoteController`, `PostNoteReactionController` and
 * `PostNoteMentionableController`.
 */
@Controller('workspaces')
export class PostNotes {
  @Get(':workspaceId/posts/:postId/notes')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async index(req: Request, res: Response, _next: NextFunction) {
    const {post} = await scope(req, res);
    return res.set('Cache-Control', 'no-store').json({success: true, data: await listNotes(post, {cursor: scalar(req.query.cursor), noteId: scalar(req.query.note)})});
  }

  @Get(':workspaceId/posts/:postId/mentionables')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async mentionables(req: Request, res: Response, _next: NextFunction) {
    const {post} = await scope(req, res);
    return res.json({success: true, data: await listMentionables(post)});
  }

  @Post(':workspaceId/posts/:postId/notes')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async store(req: Request, res: Response, _next: NextFunction) {
    const {userId, post} = await scope(req, res);
    return res.status(201).json({success: true, data: await createNote(post, userId, bodyOf(req))});
  }

  @Get(':workspaceId/posts/:postId/notes/:noteId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async show(req: Request, res: Response, _next: NextFunction) {
    const {post} = await scope(req, res);
    return res.json({success: true, data: await showNote(post, req.params.noteId as string)});
  }

  @Put(':workspaceId/posts/:postId/notes/:noteId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async update(req: Request, res: Response, _next: NextFunction) {
    const {userId, post} = await scope(req, res);
    return res.json({success: true, data: await updateNote(post, req.params.noteId as string, userId, bodyOf(req))});
  }

  @Delete(':workspaceId/posts/:postId/notes/:noteId')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async destroy(req: Request, res: Response, _next: NextFunction) {
    const {userId, post} = await scope(req, res);
    await deleteNote(post, req.params.noteId as string, userId);
    return res.status(204).end();
  }

  @Put(':workspaceId/posts/:postId/notes/:noteId/reaction')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async react(req: Request, res: Response, _next: NextFunction) {
    const {userId, post} = await scope(req, res);
    return res.json({success: true, data: await addReaction(post, req.params.noteId as string, userId, bodyOf(req).emoji)});
  }

  @Delete(':workspaceId/posts/:postId/notes/:noteId/reaction')
  @Middleware([isAuthenticated])
  @CatchAsync
  public async unreact(req: Request, res: Response, _next: NextFunction) {
    const {userId, post} = await scope(req, res);
    return res.json({success: true, data: await removeReaction(post, req.params.noteId as string, userId, bodyOf(req).emoji)});
  }
}
