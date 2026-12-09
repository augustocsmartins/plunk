import type {ChannelMetric, InsightsFigure, PerformanceMetric} from '@plunk/types';

import {getIntlLocale, t} from '../../../lib/i18n';
import {formatCount} from '../metrics';

/** Labels of the results metrics (TryPost `lang/en/analytics.php`); Threads calls shares "reposts". */
export const metricLabel = (metric: ChannelMetric | PerformanceMetric | string, platform?: string): string => {
  if (metric === 'shares' && platform?.toUpperCase().startsWith('THREADS')) return t('Reposts');
  const labels: Record<string, string> = {
    posts: t('Posts'),
    followers: t('Followers'),
    net_followers: t('Net followers'),
    reactions: t('Reactions'),
    comments: t('Comments'),
    engagement_rate: t('Engagement rate'),
    reposts: t('Reposts'),
    quotes: t('Quotes'),
    impressions: t('Impressions'),
    clicks: t('Clicks'),
    views: t('Views'),
    shares: t('Shares'),
    saves: t('Saves'),
    follows_gained: t('Follows gained'),
    profile_visits: t('Profile visits'),
    reach: t('Reach'),
    watch_time_minutes: t('Watch time'),
    average_watch_time_seconds: t('Average watch time'),
  };
  return labels[metric] ?? metric;
};

export const formatPercent = (value: number): string => `${new Intl.NumberFormat(getIntlLocale(), {maximumFractionDigits: 2}).format(value)}%`;

/** A figure as text: counts grouped, rates in percent, watch time in minutes and seconds. */
export function formatMetric(metric: string, value: number | null): string {
  if (value === null) return '—';
  if (metric === 'engagement_rate') return formatPercent(value);
  if (metric === 'watch_time_minutes') return t('{value} min', {value: new Intl.NumberFormat(getIntlLocale(), {maximumFractionDigits: 1}).format(value)});
  if (metric === 'average_watch_time_seconds') return t('{value} s', {value: new Intl.NumberFormat(getIntlLocale(), {maximumFractionDigits: 1}).format(value)});
  return formatCount(value);
}

/** The change against the earlier period: percent for most, an absolute difference for followers. */
export function formatChange(metric: string, figure: InsightsFigure): {label: string; tone: 'up' | 'down' | 'flat'} | null {
  if (figure.change === null) return null;
  const absolute = metric === 'followers' || metric === 'net_followers';
  const sign = figure.change > 0 ? '+' : figure.change < 0 ? '−' : '';
  const size = Math.abs(figure.change);
  const label = absolute ? `${sign}${formatCount(size)}` : `${sign}${new Intl.NumberFormat(getIntlLocale(), {maximumFractionDigits: 1}).format(size)}%`;
  return {label, tone: figure.change > 0 ? 'up' : figure.change < 0 ? 'down' : 'flat'};
}

export const CHANGE_TONE = {up: 'text-emerald-700', down: 'text-red-600', flat: 'text-neutral-400'} as const;

/** The network of a stored platform ("instagram-facebook" is Instagram). */
export const networkKey = (platform: string): string => platform.split('-')[0]!.toUpperCase();

export const CONTENT_TYPE_LABELS: Record<string, string> = {
  text: 'Text', image: 'Image', carousel: 'Carousel', video: 'Video', reel: 'Reel', story: 'Story', short: 'Short', link: 'Link', poll: 'Poll', unknown: 'Other',
};
export const contentTypeLabel = (type: string): string => t(CONTENT_TYPE_LABELS[type] ?? type);
