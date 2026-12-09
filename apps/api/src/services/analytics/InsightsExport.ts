/**
 * Exports of the results (TryPost `BuildInsightsExport`, `InsightsExportWriter`; `INV-M 7`). CSV (UTF-8 with BOM, text cells that start
 * with `= + - @` get a leading `'`) and Markdown. TryPost builds it in the request; here a small export streams back at once and a
 * large one is built by a job in pages of 500 posts, stored and returned as a URL (plan D2, CLAUDE.md: nothing heavy in a request).
 */
import {randomUUID} from 'node:crypto';

import {type InsightsExportFormat, type InsightsExportStatus, PERFORMANCE_METRICS, type WorkspaceInsightsReport} from '@plunk/types';

import {ANALYTICS_EXPORT_INLINE_MAX_ROWS} from '../../app/constants.js';
import {redis} from '../../database/redis.js';
import * as S3Service from '../S3Service.js';
import {analyticsQueue} from '../Stage6Queues.js';
import {countPublications, exportPage, type PublicationFilter} from './InsightsQueries.js';
import {loadWorkspaceReport, type ReportOptions} from './InsightsReport.js';
import {DateRange, installationTimeZone, localDate} from './InsightsRange.js';
import {engagementRate} from './metrics.js';

export const EXPORT_FORMATS: readonly InsightsExportFormat[] = ['csv', 'md'];
export const EXPORT_PAGE = 500;
/** Metrics always listed in the summary even without data. */
const DEFAULT_SUMMARY = new Set(['posts', 'followers', 'reactions', 'comments', 'engagement_rate']);
const POST_COLUMNS = ['published_at', 'channel', 'network', 'type', 'text', 'link', 'reactions', 'comments', 'engagement_rate', 'reposts', 'impressions', 'clicks', 'views', 'shares', 'saves', 'reach'] as const;
const CONTENT_TYPE: Record<InsightsExportFormat, string> = {csv: 'text/csv; charset=UTF-8', md: 'text/markdown; charset=UTF-8'};

type Cell = string | number | null;
export interface Section {
  title: string;
  header: string[];
  rows: Cell[][];
}

/** A text cell that a spreadsheet would run as a formula is made inert. */
export const neutralize = (cell: Cell): Cell => (typeof cell === 'string' && /^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell);

const csvCell = (cell: Cell): string => {
  const value = neutralize(cell);
  if (value === null) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const mdCell = (cell: Cell): string => (cell === null ? '—' : String(cell).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '));

export const BOM = '﻿';

export function sectionToText(format: InsightsExportFormat, section: Section): string {
  if (format === 'csv') return [csvCell(section.title), section.header.map(csvCell).join(','), ...section.rows.map(row => row.map(csvCell).join(',')), ''].join('\n') + '\n';
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  return [`## ${section.title}`, '', line(section.header.map(mdCell)), line(section.header.map(() => '---')), ...section.rows.map(row => line(row.map(mdCell))), '', ''].join('\n');
}

const label = (key: string) => key.replace(/_/g, ' ');
const channelName = (row: {name: string | null; username: string | null; platform: string}) => row.name ?? row.username ?? row.platform;

/** The three report sections; the Posts section is paged separately. */
export function reportSections(report: WorkspaceInsightsReport): Section[] {
  const summary: Section = {
    title: 'Summary',
    header: ['Metric', 'Value', 'Previous period', 'Change (%)'],
    rows: report.summary.filter(card => DEFAULT_SUMMARY.has(card.key) || card.figure.current !== null).map(card => [label(card.key), card.figure.current, card.figure.previous, card.figure.change]),
  };
  const performance: Section = {
    title: 'Performance by channel',
    header: ['Channel', 'Network', ...PERFORMANCE_METRICS.map(label)],
    rows: report.performance.map(row => [channelName(row), row.platform, ...PERFORMANCE_METRICS.map(metric => row.metrics[metric].current)]),
  };
  const followers: Section = {
    title: 'Followers',
    header: ['Channel', 'Network', 'Followers', 'Growth'],
    rows: report.followers.accounts.map(row => [channelName(row), row.platform, row.followers, row.growth]),
  };
  return [summary, performance, followers];
}

const metricOf = (metrics: unknown, key: string): number | null => {
  const entry = (metrics as Record<string, {value: number | null; availability: string}> | null)?.[key];
  return entry && entry.availability === 'available' && typeof entry.value === 'number' ? entry.value : null;
};

/** The Posts section, a page at a time by cursor `(publishedAt, id)` newest first. */
export async function* postRows(workspaceId: string, range: DateRange, filter: PublicationFilter): AsyncGenerator<Cell[][]> {
  let after: {at: Date; id: string} | null = null;
  for (;;) {
    const rows = await exportPage(workspaceId, range.startsAt, range.endsBefore, filter, after, EXPORT_PAGE);
    if (rows.length === 0) return;
    yield rows.map(row => [
      new Date(row.providerPublishedAt).toISOString(),
      row.accountDisplayName ?? row.accountUsername ?? row.platform,
      row.platform,
      row.contentType,
      row.excerpt,
      row.permalink,
      row.reactionsCount,
      row.commentsCount,
      engagementRate(row.engagementCount, row.exposureCount),
      metricOf(row.metrics, 'reposts'),
      row.impressionsCount,
      metricOf(row.metrics, 'clicks') ?? metricOf(row.metrics, 'link_clicks'),
      row.viewsCount,
      row.sharesCount,
      row.savesCount,
      row.reachCount,
    ]);
    if (rows.length < EXPORT_PAGE) return;
    const last = rows.at(-1)!;
    after = {at: new Date(last.providerPublishedAt), id: last.id};
  }
}

export interface ExportRequest {
  workspaceId: string;
  options: ReportOptions;
  format: InsightsExportFormat;
}

export const exportFilename = (format: InsightsExportFormat, timeZone: string, now = new Date()) => `plunk-insights-${localDate(now, timeZone)}.${format === 'md' ? 'md' : 'csv'}`;

/** Builds the whole export text; the Posts section is written a page at a time. */
export async function buildExport(request: ExportRequest, now = new Date()): Promise<{text: string; filename: string; contentType: string}> {
  const {workspaceId, format} = request;
  const report = await loadWorkspaceReport(workspaceId, {...request.options, now, fresh: true});
  const range = new DateRange(report.range.start, report.range.end, report.range.timeZone);
  const filter: PublicationFilter = {
    accountKeys: request.options.channels?.length ? report.channels.filter(c => request.options.channels!.includes(c.id)).map(c => c.key) : null,
    labelIds: request.options.labels,
    untagged: request.options.untagged,
    contentTypes: request.options.contentTypes,
  };
  const head =
    format === 'csv'
      ? `${BOM}${csvCell('Plunk insights')}\n${csvCell('Period')},${csvCell(`${report.range.start} to ${report.range.end}`)}\n${csvCell('Compared with')},${csvCell(`${report.range.previousStart} to ${report.range.previousEnd}`)}\n${csvCell('Generated at')},${csvCell(now.toISOString())}\n\n`
      : `# Plunk insights\n\n- Period: ${report.range.start} to ${report.range.end}\n- Compared with: ${report.range.previousStart} to ${report.range.previousEnd}\n- Generated at: ${now.toISOString()}\n\n`;
  const chunks = [head, ...reportSections(report).map(section => sectionToText(format, section))];
  const postsHeader = [...POST_COLUMNS].map(label);
  const body: Cell[][] = [];
  for await (const page of postRows(workspaceId, range, filter)) body.push(...page);
  chunks.push(sectionToText(format, {title: 'Posts', header: postsHeader, rows: body}));
  return {text: chunks.join(''), filename: exportFilename(format, report.range.timeZone, now), contentType: CONTENT_TYPE[format]};
}

// Background export -----------------------------------------------------------------------------------------------------------------

const statusKey = (id: string) => `insights-export:${id}`;
const dataKey = (id: string) => `insights-export-data:${id}`;
const EXPORT_TTL_SECONDS = 3600;

/** Whether the export fits in the request: at most `ANALYTICS_EXPORT_INLINE_MAX_ROWS` posts in the window. */
export async function fitsInline(workspaceId: string, request: ExportRequest, now = new Date()): Promise<boolean> {
  const report = await loadWorkspaceReport(workspaceId, {...request.options, now});
  const range = new DateRange(report.range.start, report.range.end, report.range.timeZone);
  const keys = request.options.channels?.length ? report.channels.filter(c => request.options.channels!.includes(c.id)).map(c => c.key) : null;
  return (await countPublications(workspaceId, range.startsAt, range.endsBefore, {accountKeys: keys, labelIds: request.options.labels, untagged: request.options.untagged, contentTypes: request.options.contentTypes}, ANALYTICS_EXPORT_INLINE_MAX_ROWS + 1)) <= ANALYTICS_EXPORT_INLINE_MAX_ROWS;
}

export async function queueExport(request: ExportRequest, now = new Date()): Promise<InsightsExportStatus> {
  const id = randomUUID();
  const timeZone = request.options.timeZone ?? installationTimeZone();
  const status: InsightsExportStatus = {id, status: 'queued', format: request.format, filename: exportFilename(request.format, timeZone, now), url: null};
  await redis.set(statusKey(id), JSON.stringify({status, request: {...request, options: {...request.options, now: undefined}}}), 'EX', EXPORT_TTL_SECONDS);
  await analyticsQueue.add('insights-export', {kind: 'insights-export', exportId: id}, {jobId: `analytics-export-${id}`, attempts: 1, removeOnComplete: {age: 3600}, removeOnFail: {age: 86_400}});
  return status;
}

/** The job: builds the text and stores it (S3 when enabled, else Redis for an hour), then marks the export ready. */
export async function runExport(exportId: string, now = new Date()): Promise<InsightsExportStatus | null> {
  const raw = await redis.get(statusKey(exportId));
  if (!raw) return null;
  const stored = JSON.parse(raw) as {status: InsightsExportStatus; request: ExportRequest};
  try {
    const built = await buildExport(stored.request, now);
    let url: string;
    if (S3Service.isS3Enabled()) {
      const key = S3Service.objectKey(stored.request.workspaceId, `exports/${exportId}-${built.filename}`);
      await S3Service.putObject(key, Buffer.from(built.text, 'utf8'), built.contentType);
      url = S3Service.publicUrlFor(key);
    } else {
      await redis.set(dataKey(exportId), JSON.stringify({text: built.text, contentType: built.contentType}), 'EX', EXPORT_TTL_SECONDS);
      url = `/workspaces/${stored.request.workspaceId}/insights/exports/${exportId}/download`;
    }
    const done: InsightsExportStatus = {...stored.status, status: 'ready', filename: built.filename, url};
    await redis.set(statusKey(exportId), JSON.stringify({...stored, status: done}), 'EX', EXPORT_TTL_SECONDS);
    return done;
  } catch (error) {
    const failed: InsightsExportStatus = {...stored.status, status: 'failed'};
    await redis.set(statusKey(exportId), JSON.stringify({...stored, status: failed}), 'EX', EXPORT_TTL_SECONDS);
    throw error;
  }
}

export async function exportStatus(workspaceId: string, exportId: string): Promise<InsightsExportStatus | null> {
  const raw = await redis.get(statusKey(exportId));
  if (!raw) return null;
  const stored = JSON.parse(raw) as {status: InsightsExportStatus; request: ExportRequest};
  return stored.request.workspaceId === workspaceId ? stored.status : null;
}

export async function exportContent(workspaceId: string, exportId: string): Promise<{text: string; contentType: string; filename: string} | null> {
  const status = await exportStatus(workspaceId, exportId);
  const raw = status?.status === 'ready' ? await redis.get(dataKey(exportId)) : null;
  if (!status || !raw) return null;
  const {text, contentType} = JSON.parse(raw) as {text: string; contentType: string};
  return {text, contentType, filename: status.filename};
}
