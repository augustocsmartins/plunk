/** Results of the Instagram automations (stage 6, block B): dashboard numbers, DM logs and the public report. */

export type DmLogStatus = 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED_DEDUP' | 'SKIPPED_RATE_LIMIT' | 'SKIPPED_PLAN_LIMIT' | 'SKIPPED_NO_MATCH';

export interface DmLogRowDto {
  id: string;
  commenterId: string;
  commenterName: string | null;
  commentText: string;
  matchedKeyword: string | null;
  status: DmLogStatus;
  errorMessage: string | null;
  createdAt: string;
  workflow: {id: string; name: string};
  socialAccount: {id: string; username: string | null};
}

/** A page of logs: newest first, `nextCursor` null on the last page; there is no total (it would need a COUNT over the table). */
export interface DmLogPageDto {
  logs: DmLogRowDto[];
  nextCursor: string | null;
}

export interface AutomationDailyDto {
  /** Local day, `YYYY-MM-DD`. */
  date: string;
  sent: number;
  clicks: number;
}

export interface AutomationMetricsDto {
  sent: number;
  skipped: number;
  failed: number;
  clicks: number;
  ctr: number;
  latestSentAt: string | null;
}

export interface KeywordCountDto {
  keyword: string;
  count: number;
}

export interface ReportShareDto {
  reportShareSlug: string | null;
  reportShareEnabled: boolean;
  reportUrl: string | null;
}

/** `GET /workspaces/:id/instagram/workflows/:workflowId/stats` */
export interface WorkflowStatsDto {
  timeZone: string;
  metrics: AutomationMetricsDto;
  topKeywords: KeywordCountDto[];
  clicksByLink: Record<string, number>;
  daily: AutomationDailyDto[];
  share: ReportShareDto;
}

/** `GET /public/reports/:slug` (no private log data). */
export interface PublicReportDto {
  shareSlug: string;
  reportUrl: string;
  generatedAt: string;
  branded: boolean;
  workspace: {name: string};
  campaign: {
    name: string;
    goal: string | null;
    keywords: string[];
    commentScope: string | null;
    isActive: boolean;
    createdAt: string;
    updatedAt: string;
    instagramUsername: string | null;
  };
  metrics: AutomationMetricsDto;
  topKeywords: KeywordCountDto[];
  daily: AutomationDailyDto[];
  trackedLinks: Array<{destinationHost: string; clicks: number}>;
}
