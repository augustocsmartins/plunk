/** Responses of the results of the social networks (stage 6, block D; TryPost `Insights`, `Channel insights`). */

export type InsightsRangePreset = '7d' | '30d' | 'mtd' | 'custom';
export type InsightsExportFormat = 'csv' | 'md';

export interface InsightsRangeDto {
  preset: InsightsRangePreset;
  start: string;
  end: string;
  previousStart: string;
  previousEnd: string;
  timeZone: string;
}

/** A figure with the earlier period and the change in percent (null when either is missing or the earlier is zero). */
export interface InsightsFigure {
  current: number | null;
  previous: number | null;
  change: number | null;
}

export const PERFORMANCE_METRICS = [
  'posts', 'reactions', 'comments', 'engagement_rate', 'reposts', 'impressions', 'clicks', 'views',
  'shares', 'saves', 'follows_gained', 'reach', 'watch_time_minutes', 'average_watch_time_seconds',
] as const;
export type PerformanceMetric = (typeof PERFORMANCE_METRICS)[number];

export interface InsightsChannelRef {
  key: string;
  platform: string;
  name: string | null;
  username: string | null;
  avatarUrl: string | null;
}

export interface InsightsPerformanceRow extends InsightsChannelRef {
  metrics: Record<PerformanceMetric, InsightsFigure>;
}

export interface InsightsPostRow {
  id: string;
  postId: string | null;
  accountKey: string;
  platform: string;
  name: string | null;
  username: string | null;
  avatarUrl: string | null;
  origin: string;
  contentType: string;
  availability: string;
  publishedAt: string;
  permalink: string | null;
  excerpt: string | null;
  thumbnailUrl: string | null;
  reactions: number | null;
  comments: number | null;
  views: number | null;
  impressions: number | null;
  reach: number | null;
  shares: number | null;
  saves: number | null;
  engagementRate: number | null;
  collectedAt: string | null;
}

export interface InsightsFollowerRow extends InsightsChannelRef {
  followers: number | null;
  growth: number | null;
  net: number | null;
}

export interface InsightsPostsBucket {
  start: string;
  end: string;
  total: number;
  accounts: Record<string, number>;
}

export interface InsightsSyncStatus {
  /** `pending` or `running` while a backfill is going; `idle` otherwise. */
  status: 'pending' | 'running' | 'idle';
  lastSuccessAt: string | null;
  metricsDays: number;
}

export interface InsightsSummaryCard {
  key: string;
  figure: InsightsFigure;
}

export interface WorkspaceInsightsReport {
  range: InsightsRangeDto;
  summary: InsightsSummaryCard[];
  followers: {
    currentTotal: number | null;
    previousTotal: number | null;
    currentNet: number | null;
    previousNet: number | null;
    accounts: InsightsFollowerRow[];
    growthRate: Array<{month: string; rate: number | null}>;
  };
  posts: {resolution: 'daily' | 'weekly' | 'monthly'; total: number; accounts: Array<InsightsChannelRef & {count: number}>; buckets: InsightsPostsBucket[]};
  topPosts: {reactions: InsightsPostRow[]; comments: InsightsPostRow[]};
  performance: InsightsPerformanceRow[];
  channels: Array<InsightsChannelRef & {id: string; status: string; supported: boolean}>;
  labels: Array<{id: string; name: string; color: string}>;
  sync: InsightsSyncStatus;
}

/** The AI summary of a period (stage 6, H2): a short reading of the numbers and ideas that follow from them. The summary call saves nothing; the person may save an idea afterwards. */
export interface InsightsAiSummary {
  summary: string;
  ideas: Array<{title: string; body: string}>;
}

export const CHANNEL_METRICS = [
  'posts', 'followers', 'net_followers', 'reactions', 'comments', 'engagement_rate', 'reposts', 'quotes', 'impressions',
  'clicks', 'views', 'shares', 'saves', 'follows_gained', 'profile_visits', 'reach', 'watch_time_minutes', 'average_watch_time_seconds',
] as const;
export type ChannelMetric = (typeof CHANNEL_METRICS)[number];

export interface ChannelSeriesPoint {
  start: string;
  end: string;
  values: Partial<Record<ChannelMetric, number | null>>;
}

export interface PostingActivityDto {
  start: string;
  end: string;
  days: Array<{date: string; count: number}>;
  total: number;
  maxCount: number;
  currentStreak: number;
  bestStreak: number;
}

export interface ChannelInsights {
  range: InsightsRangeDto;
  channel: InsightsChannelRef & {id: string; status: string};
  /** False for a network without results (Telegram): the screen shows "not supported". */
  supported: boolean;
  missingPermissions: Partial<Record<'followers' | 'post_insights' | 'post_history', {message: string; memberMessage: string}>>;
  available: ChannelMetric[];
  summary: Array<{key: ChannelMetric; figure: InsightsFigure}>;
  contentTypes: string[];
  sync: InsightsSyncStatus;
}

export interface ChannelPublicationsPage {
  sort: string;
  posts: InsightsPostRow[];
}

export interface PublicationMetricView {
  key: string;
  value: number | null;
  unit: 'count' | 'milliseconds' | 'percent';
  availability: string;
}

export interface PublicationAnalytics {
  status: 'available' | 'pending' | 'unavailable';
  reason: 'platform_not_supported' | 'not_collected_yet' | 'publication_deleted' | 'no_permission' | null;
  publicationId: string | null;
  collectedAt: string | null;
  metrics: PublicationMetricView[];
}

export interface InsightsExportStatus {
  id: string;
  status: 'queued' | 'ready' | 'failed';
  format: InsightsExportFormat;
  filename: string;
  url: string | null;
}
