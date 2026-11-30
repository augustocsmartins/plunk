import {Controller, Get} from '@overnightjs/core';
import type {Request, Response} from 'express';
import {FacebookConnection, facebookConfig} from '../services/social/FacebookConnection.js';
import {CatchAsync} from '../utils/asyncHandler.js';

@Controller('facebook')
export class FacebookOAuth {
  @Get('callback')
  @CatchAsync
  public async callback(req: Request, res: Response) {
    const config = facebookConfig();
    if (!config) return res.status(404).json({success: false});
    return FacebookConnection.callback(req, res, config);
  }
}
