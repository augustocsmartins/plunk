import {Controller, Get} from '@overnightjs/core';
import type {Request, Response} from 'express';

import {YouTubeConnection, youtubeConfig} from '../services/social/YouTubeConnection.js';
import {CatchAsync} from '../utils/asyncHandler.js';

@Controller('youtube')
export class YouTubeOAuth {
  @Get('callback')
  @CatchAsync
  public async callback(req: Request, res: Response) {
    const config = youtubeConfig();
    if (!config) return res.status(404).json({success: false});
    return YouTubeConnection.callback(req, res, config);
  }
}
