import {AI_IDEA_TITLE_MAX_LENGTH, AI_PROMPT_MAX_LENGTH} from '@plunk/shared';
import type {InsightsAiSummary, InsightsFigure, InsightsPostRow, WorkspaceInsightsReport} from '@plunk/types';

import {loadWorkspaceReport, type ReportOptions} from '../analytics/InsightsReport.js';
import {AI_MESSAGES, badGateway, failWith, fieldError} from './AiErrors.js';
import {AiError, chat, parseJsonObject, promptLanguage} from './AiService.js';
import {dataMessage} from './messagingPrompts.js';
import {redactPersonalData} from './PersonalData.js';
import {clipCaption, resultsInstructions, SUMMARY_IDEAS, SUMMARY_MAX_LENGTH} from './resultsPrompts.js';
import {clip} from './suggestions.js';

const keep = (figure: InsightsFigure): InsightsFigure | null => (figure.current === null && figure.previous === null ? null : {current: figure.current, previous: figure.previous, change: figure.change});

function figures(entries: Array<[string, InsightsFigure]>): Record<string, InsightsFigure> {
  return Object.fromEntries(entries.flatMap(([key, figure]) => { const kept = keep(figure); return kept ? [[key, kept] as const] : []; }));
}

/** A top post as the provider sees it: the internal publication id, its network, format, own caption (personal data removed, clipped) and metrics. */
function topPost(post: InsightsPostRow) {
  return {
    id: post.id,
    network: post.platform,
    content_type: post.contentType,
    published_at: post.publishedAt,
    caption: clipCaption(redactPersonalData(post.excerpt ?? '')),
    reactions: post.reactions,
    comments: post.comments,
    views: post.views,
    reach: post.reach,
    shares: post.shares,
    saves: post.saves,
    engagement_rate: post.engagementRate,
  };
}

/**
 * What is sent to the provider (decision D3, design 5.2): aggregated numbers of the report the dashboard already shows (cached by block D,
 * no raw rows are read here) and the top posts. Never a channel name, handle, link or avatar, and nothing about a contact or whoever commented.
 */
export function resultsData(report: WorkspaceInsightsReport): Record<string, unknown> {
  const followersOf = new Map(report.followers.accounts.map(account => [account.key, account]));
  return {
    period: {start: report.range.start, end: report.range.end, previous_start: report.range.previousStart, previous_end: report.range.previousEnd},
    totals: figures(report.summary.map(card => [card.key, card.figure])),
    networks: report.performance.map(row => {
      const followers = followersOf.get(row.key);
      return {network: row.platform, metrics: figures(Object.entries(row.metrics)), ...(followers && followers.followers !== null ? {followers: {current: followers.followers, net: followers.net}} : {})};
    }),
    top_posts_by_reactions: report.topPosts.reactions.map(topPost),
    top_posts_by_comments: report.topPosts.comments.map(topPost),
  };
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** One provider call over a report; the answer is read leniently and clipped. Nothing is stored. */
export async function summarizeReport(report: WorkspaceInsightsReport, locale: string): Promise<InsightsAiSummary> {
  if (report.posts.total === 0 && report.topPosts.reactions.length === 0 && report.topPosts.comments.length === 0) {
    return failWith([fieldError('range', AI_MESSAGES.noResults, 'ai.no_results')]);
  }
  let answer: Record<string, unknown> | null;
  try {
    answer = parseJsonObject(await chat({instructions: resultsInstructions(promptLanguage(locale)), prompt: dataMessage(resultsData(report)), temperature: 0.5}));
  } catch (error) {
    if (error instanceof AiError) throw badGateway(AI_MESSAGES.resultsError);
    throw error;
  }
  const summary = clip(text(answer?.summary), SUMMARY_MAX_LENGTH);
  if (summary === '') throw badGateway(AI_MESSAGES.resultsError);
  const ideas = (Array.isArray(answer?.ideas) ? answer.ideas : []).flatMap(item => {
    const idea = item !== null && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const title = clip(text(idea.title), AI_IDEA_TITLE_MAX_LENGTH);
    return title === '' ? [] : [{title, body: clip(text(idea.body), AI_PROMPT_MAX_LENGTH)}];
  });
  return {summary, ideas: ideas.slice(0, SUMMARY_IDEAS)};
}

/**
 * The summary of a period: reads the report through the loader the results screen and `GET /analytics/social` use (cached in Redis for
 * `ANALYTICS_REPORT_CACHE_SECONDS`, aggregated by the database), so a request within the TTL of any of them reuses the cache. Never raw rows.
 */
export async function summarizeResults(workspaceId: string, options: ReportOptions, locale: string): Promise<InsightsAiSummary> {
  return summarizeReport(await loadWorkspaceReport(workspaceId, options), locale);
}
