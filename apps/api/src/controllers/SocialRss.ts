import {Controller, Delete, Get, Middleware, Post, Put} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {actor, apiGuard} from '../middleware/publicApi.js';
import {addFeed, createCollection, deleteCollection, deleteFeed, findCollection, findFeed, renameCollection, requestRefresh, toCollectionDto, toFeedDto, updateFeed} from '../services/rss/RssFeeds.js';
import {buildPage, directoryFor, importItemImage, saveItemAsIdea} from '../services/rss/RssItems.js';
import {prisma} from '../database/prisma.js';
import {CatchAsync} from '../utils/asyncHandler.js';

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/**
 * RSS feeds of a workspace (TryPost `RssFeedController`, `RssFeedCollectionController`, `RssFeedItemController`): any member of the workspace
 * follows feeds, groups them in collections and saves items as ideas. A feed never publishes by itself.
 */
@Controller('social/rss')
export class SocialRss {
  @Get('')
  @Middleware(apiGuard)
  @CatchAsync
  public async page(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await actor(res);
    const data = await buildPage(workspaceId, {feedId: text(req.query.feed), collectionId: text(req.query.collection)}, {cursor: text(req.query.cursor), limit: Number(req.query.limit) || undefined});
    return res.json({success: true, data});
  }

  @Get('directory')
  @Middleware(apiGuard)
  @CatchAsync
  public async directory(_req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await actor(res);
    return res.json({success: true, data: await directoryFor(workspaceId)});
  }

  @Post('feeds')
  @Middleware(apiGuard)
  @CatchAsync
  public async addFeed(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await actor(res);
    return res.status(201).json({success: true, data: toFeedDto(await addFeed(workspaceId, req.body ?? {}))});
  }

  @Put('feeds/:feedId')
  @Middleware(apiGuard)
  @CatchAsync
  public async updateFeed(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await actor(res);
    return res.json({success: true, data: toFeedDto(await updateFeed(workspaceId, req.params.feedId as string, req.body ?? {}))});
  }

  @Delete('feeds/:feedId')
  @Middleware(apiGuard)
  @CatchAsync
  public async deleteFeed(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await actor(res);
    await deleteFeed(workspaceId, req.params.feedId as string);
    return res.status(204).end();
  }

  /** Queues a refresh of every feed outside the cooldown (of one feed or one collection when given). */
  @Post('refresh')
  @Middleware(apiGuard)
  @CatchAsync
  public async refresh(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await actor(res);
    const feedId = text(req.body?.feed_id);
    const collectionId = text(req.body?.collection_id);
    if (feedId) await findFeed(workspaceId, feedId);
    if (collectionId) await findCollection(workspaceId, collectionId);
    return res.json({success: true, data: {queued: await requestRefresh(workspaceId, {feedId, collectionId})}});
  }

  @Post('collections')
  @Middleware(apiGuard)
  @CatchAsync
  public async createCollection(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await actor(res);
    return res.status(201).json({success: true, data: toCollectionDto(await createCollection(workspaceId, req.body ?? {}), 0)});
  }

  @Put('collections/:collectionId')
  @Middleware(apiGuard)
  @CatchAsync
  public async renameCollection(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await actor(res);
    const collection = await renameCollection(workspaceId, req.params.collectionId as string, req.body ?? {});
    return res.json({success: true, data: toCollectionDto(collection, await prisma.rssFeed.count({where: {collectionId: collection.id}}))});
  }

  @Delete('collections/:collectionId')
  @Middleware(apiGuard)
  @CatchAsync
  public async deleteCollection(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await actor(res);
    await deleteCollection(workspaceId, req.params.collectionId as string);
    return res.status(204).end();
  }

  /** The image an item owns (imported on first use); `data` is null when there is nothing to import. */
  @Post('items/:itemId/image')
  @Middleware(apiGuard)
  @CatchAsync
  public async image(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId} = await actor(res);
    const media = await importItemImage(workspaceId, req.params.itemId as string);
    return res.json({success: true, data: media ? {id: media.id, path: media.path} : null});
  }

  @Post('items/:itemId/idea')
  @Middleware(apiGuard)
  @CatchAsync
  public async idea(req: Request, res: Response, _next: NextFunction) {
    const {workspaceId, userId} = await actor(res);
    return res.status(201).json({success: true, data: await saveItemAsIdea(workspaceId, userId, req.params.itemId as string)});
  }
}
