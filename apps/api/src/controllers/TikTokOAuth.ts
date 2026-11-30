import {Controller, Get} from '@overnightjs/core';
import type {Request, Response} from 'express';

import {TikTokConnection, tiktokConfig} from '../services/social/TikTokConnection.js';
import {CatchAsync} from '../utils/asyncHandler.js';

@Controller('tiktok')
export class TikTokOAuth {
  @Get('callback')
  @CatchAsync
  public async callback(req: Request, res: Response) {
    const config = tiktokConfig();
    if (!config) return res.status(404).json({success: false});
    return TikTokConnection.callback(req, res, config);
  }
}
