import {Controller, Get} from '@overnightjs/core';
import type {Request, Response} from 'express';

import {PinterestConnection, pinterestConfig} from '../services/social/PinterestConnection.js';
import {CatchAsync} from '../utils/asyncHandler.js';

@Controller('pinterest')
export class PinterestOAuth {
  @Get('callback')
  @CatchAsync
  public async callback(req: Request, res: Response) {
    const config = pinterestConfig();
    if (!config) return res.status(404).json({success: false});
    return PinterestConnection.callback(req, res, config);
  }
}
