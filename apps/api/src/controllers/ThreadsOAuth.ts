import {Controller, Get} from '@overnightjs/core';
import type {Request, Response} from 'express';

import {ThreadsConnection, threadsConfig} from '../services/social/ThreadsConnection.js';
import {CatchAsync} from '../utils/asyncHandler.js';

@Controller('threads')
export class ThreadsOAuth {
  @Get('callback')
  @CatchAsync
  public async callback(req: Request, res: Response) {
    const config = threadsConfig();
    if (!config) return res.status(404).json({success: false});
    return ThreadsConnection.callback(req, res, config);
  }
}
