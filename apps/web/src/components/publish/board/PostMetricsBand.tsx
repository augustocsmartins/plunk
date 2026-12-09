import type {PublicationAnalytics} from '@plunk/types';
import {Skeleton} from '@plunk/ui';
import useSWR from 'swr';

import {t} from '../../../lib/i18n';
import {formatMetric, metricLabel} from '../../analytics/social/insightsFormat';

/** The metrics shown in the band of a published post, in the fixed order of its network and type (TryPost `publicationMetrics.ts`). */
const FEED = ['reactions', 'comments', 'engagement_rate', 'views', 'shares', 'saves', 'follows', 'reach'];
const VIDEO = ['reactions', 'comments', 'engagement_rate', 'views', 'shares', 'saves', 'watch_time_milliseconds', 'average_watch_time_milliseconds', 'reach'];
const STORY = ['views', 'reach', 'comments', 'engagement_rate', 'reactions'];
const BY_NETWORK: Record<string, string[]> = {
  FACEBOOK: ['reactions', 'comments', 'engagement_rate', 'impressions', 'shares', 'clicks'],
  THREADS: ['reactions', 'comments', 'engagement_rate', 'views', 'quotes', 'shares'],
  PINTEREST: ['saves', 'comments', 'engagement_rate', 'impressions', 'reactions', 'video_views', 'pin_clicks', 'outbound_clicks'],
  TIKTOK: ['reactions', 'comments', 'engagement_rate', 'views', 'shares', 'reach', 'watch_time_milliseconds', 'average_watch_time_milliseconds'],
  YOUTUBE: ['reactions', 'comments', 'engagement_rate', 'views', 'shares', 'saves', 'watch_time_milliseconds', 'average_watch_time_milliseconds', 'engaged_views', 'average_percentage_viewed', 'subscribers_gained'],
};

export function bandMetrics(platform: string, contentType: string | null): string[] {
  const type = contentType ?? '';
  if (/story/.test(type)) return STORY;
  if (platform === 'FACEBOOK' && /reel|video/.test(type)) return VIDEO;
  if (BY_NETWORK[platform]) return BY_NETWORK[platform]!;
  return /reel|video|short/.test(type) ? VIDEO : FEED;
}

const LABELS: Record<string, () => string> = {
  watch_time_milliseconds: () => t('Watch time'),
  average_watch_time_milliseconds: () => t('Average watch time'),
  video_views: () => t('Video views'),
  pin_clicks: () => t('Pin clicks'),
  outbound_clicks: () => t('Outbound clicks'),
  engaged_views: () => t('Engaged views'),
  average_percentage_viewed: () => t('Average % viewed'),
  subscribers_gained: () => t('Subscribers gained'),
  follows: () => t('Follows'),
};

/** Milliseconds read as minutes (watch time) or seconds (the mean), a percentage with its sign. */
export function formatBandValue(key: string, value: number, unit: string): string {
  if (key === 'watch_time_milliseconds') return formatMetric('watch_time_minutes', Math.round((value / 60000) * 10) / 10);
  if (key === 'average_watch_time_milliseconds') return formatMetric('average_watch_time_seconds', Math.round((value / 1000) * 10) / 10);
  if (unit === 'percent') return formatMetric('engagement_rate', value);
  return formatMetric(key, value);
}

/** The result of a published post under its details: a few figures and when they were read, "awaiting metrics" before the first read. */
export function PostMetricsBand({workspaceId, postId, platform, contentType}: {workspaceId: string; postId: string; platform: string; contentType: string | null}) {
  const {data, error} = useSWR<{data: PublicationAnalytics}>(`/workspaces/${encodeURIComponent(workspaceId)}/posts/${encodeURIComponent(postId)}/metrics`, {revalidateOnFocus: false});
  if (error) return null;
  const analytics = data?.data;
  const frame = (children: React.ReactNode) => <section aria-label={t('Post metrics')} data-testid={`post-metrics-${postId}`} className="rounded-lg border border-neutral-200 px-3 py-2.5">{children}</section>;
  if (!analytics) return frame(<Skeleton className="h-10 w-full" />);
  if (analytics.status === 'unavailable') {
    return frame(<p className="text-sm text-neutral-500">{analytics.reason === 'platform_not_supported' ? t('Metrics are not available for this network.') : analytics.reason === 'publication_deleted' ? t('This post was deleted on the network.') : t('Metrics are not available for this post.')}</p>);
  }
  if (analytics.status === 'pending') return frame(<p className="text-sm text-neutral-500">{t('Awaiting metrics')}</p>);
  const byKey = new Map(analytics.metrics.filter(metric => metric.availability === 'available' && metric.value !== null).map(metric => [metric.key, metric]));
  const shown = bandMetrics(platform, contentType).filter(key => byKey.has(key));
  return frame(
    <>
      <dl className="grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-4">
        {shown.map(key => (
          <div key={key}>
            <dt className="text-xs text-neutral-500">{LABELS[key]?.() ?? metricLabel(key, platform)}</dt>
            <dd className="text-sm font-medium tabular-nums">{formatBandValue(key, byKey.get(key)!.value!, byKey.get(key)!.unit)}</dd>
          </div>
        ))}
      </dl>
      {analytics.collectedAt && <p className="mt-2 text-xs text-neutral-400">{t('Updated {when}', {when: new Date(analytics.collectedAt).toLocaleString()})}</p>}
    </>,
  );
}
