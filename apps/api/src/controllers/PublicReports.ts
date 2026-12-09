import {Controller, Get} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {NotFound} from '../exceptions/index.js';
import {getReportBySlug} from '../services/analytics/ReportPage.js';
import {CatchAsync} from '../utils/asyncHandler.js';

/** The report of an automation shared by link (OpenReply `/reports/[shareSlug]`): no login, `noindex`, no private log data. */
@Controller('public/reports')
export class PublicReports {
  @Get(':slug')
  @CatchAsync
  public async show(req: Request, res: Response, _next: NextFunction) {
    const slug = req.params.slug as string;
    const report = /^[A-Za-z0-9_-]{6,64}$/.test(slug) ? await getReportBySlug(slug) : null;
    if (!report) throw new NotFound('Report');
    return res.set({'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow'}).json({success: true, data: report});
  }
}
