/**
 * The public, read-only report of an Instagram automation (OpenReply `lib/reports/{data,share}.ts`): no log rows, no
 * commenters, no message text, no tracked-link slug and no destination path (only the host); never branded.
 */
import {randomBytes} from 'node:crypto';

import {DASHBOARD_URI} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';

import {loadWorkflowReportStats, type StatsOptions} from './LinkStats.js';

/** 9 random bytes, base64url (12 characters). */
export const generateReportShareSlug = (): string => randomBytes(9).toString('base64url');

export function buildReportUrl(slug: string, baseUrl: string = DASHBOARD_URI): string {
  return `${baseUrl.replace(/\/+$/, '')}/reports/${slug}`;
}

/** This build never brands the report. */
export const isReportBranded = (): boolean => false;

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

function triggerOf(config: unknown): {keywords: string[]; scope: string | null; socialAccountId: string | null} {
  const trigger = (config ?? {}) as {socialAccountId?: unknown; commentScope?: {type?: unknown}; match?: {keywords?: unknown}};
  return {
    keywords: Array.isArray(trigger.match?.keywords) ? trigger.match.keywords.filter((k): k is string => typeof k === 'string') : [],
    scope: typeof trigger.commentScope?.type === 'string' ? trigger.commentScope.type : null,
    socialAccountId: typeof trigger.socialAccountId === 'string' ? trigger.socialAccountId : null,
  };
}

export async function getReportBySlug(shareSlug: string, options: StatsOptions = {}) {
  const workflow = await prisma.workflow.findFirst({
    where: {reportShareSlug: shareSlug, reportShareEnabled: true, triggerType: 'INSTAGRAM'},
    select: {id: true, workspaceId: true, publishedVersionId: true, name: true, description: true, enabled: true, triggerConfig: true, createdAt: true, updatedAt: true, reportShareSlug: true, workspace: {select: {name: true}}},
  });
  if (!workflow?.reportShareSlug) return null;
  const trigger = triggerOf(workflow.triggerConfig);
  const [account, links, stats] = await Promise.all([
    trigger.socialAccountId ? prisma.socialAccount.findFirst({where: {id: trigger.socialAccountId, workspaceId: workflow.workspaceId}, select: {username: true}}) : null,
    prisma.trackedLink.findMany({where: {workflowId: workflow.id, workspaceId: workflow.workspaceId, ...(workflow.publishedVersionId ? {workflowVersionId: workflow.publishedVersionId} : {})}, orderBy: [{position: 'asc'}, {id: 'asc'}], select: {id: true, destinationUrl: true}}),
    loadWorkflowReportStats({workspaceId: workflow.workspaceId, workflowId: workflow.id}, options),
  ]);
  return {
    shareSlug: workflow.reportShareSlug,
    reportUrl: buildReportUrl(workflow.reportShareSlug),
    generatedAt: new Date(),
    branded: isReportBranded(),
    workspace: {name: workflow.workspace.name},
    campaign: {
      name: workflow.name,
      goal: workflow.description,
      keywords: trigger.keywords,
      commentScope: trigger.scope,
      isActive: workflow.enabled,
      createdAt: workflow.createdAt,
      updatedAt: workflow.updatedAt,
      instagramUsername: account?.username ?? null,
    },
    metrics: stats.metrics,
    topKeywords: stats.topKeywords,
    daily: stats.daily,
    trackedLinks: links.map(link => ({destinationHost: hostOf(link.destinationUrl), clicks: stats.clicksByLink[link.id] ?? 0})),
  };
}

export interface ReportShareState {
  reportShareSlug: string | null;
  reportShareEnabled: boolean;
  reportUrl: string | null;
}

export const reportShareState = (row: {reportShareSlug: string | null; reportShareEnabled: boolean}): ReportShareState => ({
  reportShareSlug: row.reportShareSlug,
  reportShareEnabled: row.reportShareEnabled,
  reportUrl: row.reportShareSlug ? buildReportUrl(row.reportShareSlug) : null,
});

/** Turns the link on or off; the slug is created the first time it is turned on, and `regenerate` replaces it (the old link dies). */
export async function updateReportShare(workspaceId: string, workflowId: string, input: {enabled?: boolean; regenerate?: boolean}): Promise<ReportShareState> {
  const workflow = await prisma.workflow.findFirst({where: {id: workflowId, workspaceId, triggerType: 'INSTAGRAM'}, select: {id: true, reportShareSlug: true, reportShareEnabled: true}});
  if (!workflow) throw new NotFound('Workflow');
  const enabled = input.enabled ?? workflow.reportShareEnabled;
  const needsSlug = (enabled && workflow.reportShareSlug === null) || input.regenerate === true;
  const updated = await prisma.workflow.update({
    where: {id: workflow.id},
    data: {reportShareEnabled: enabled, ...(needsSlug ? {reportShareSlug: generateReportShareSlug()} : {})},
    select: {reportShareSlug: true, reportShareEnabled: true},
  });
  return reportShareState(updated);
}
