import type {InsightsFigure, InsightsPostRow, PostingActivityDto, WorkspaceInsightsReport} from '@plunk/types';
import {Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {Info} from 'lucide-react';
import Link from 'next/link';

import {type SocialInsightsFilters, useSocialInsightsData} from '../../../lib/hooks/useSocialInsights';
import {t} from '../../../lib/i18n';
import {NetworkIcon, networkLabel} from '../../publish/NetworkIcon';
import {ChartSkeleton, FigureBand, Panel, PanelEmpty, PanelError, RowsSkeleton} from '../primitives';
import {CHANGE_TONE, contentTypeLabel, formatChange, formatMetric, metricLabel, networkKey} from './insightsFormat';
import {ResultsAiSummary} from './ResultsAiSummary';
import {ActivityGrid, PostsChart} from './SocialCharts';

type Report = ReturnType<typeof useSocialInsightsData<WorkspaceInsightsReport>>;

const channelName = (row: {name: string | null; username: string | null; platform: string}) => row.name ?? row.username ?? networkLabel(networkKey(row.platform));

export function Change({metric, figure}: {metric: string; figure: InsightsFigure}) {
  const change = formatChange(metric, figure);
  if (!change) return <span className="text-xs text-neutral-400">{t('No earlier data')}</span>;
  return <span className={`text-xs tabular-nums ${CHANGE_TONE[change.tone]}`}>{change.label}</span>;
}

/** The popover that explains how often the numbers refresh (the text TryPost shows, corrected: discovery runs every few hours). */
export function SyncStatus({sync}: {sync: WorkspaceInsightsReport['sync']}) {
  const running = sync.status !== 'idle';
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="inline-flex items-center gap-1.5 text-xs text-neutral-500 hover:text-neutral-900">
          <Info className="size-3.5" />
          {running ? t('Importing your posts…') : sync.lastSuccessAt ? t('Updated {when}', {when: new Date(sync.lastSuccessAt).toLocaleString()}) : t('How insights update')}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 text-xs leading-5 text-neutral-600">
        <ul className="list-disc space-y-1 ps-4">
          <li>{t('New posts are found every few hours.')}</li>
          <li>{t('Post metrics update every day for up to {days} days after publishing.', {days: sync.metricsDays})}</li>
          <li>{t('Followers are saved once a day.')}</li>
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export function WorkspaceInsights({filters, report}: {filters: SocialInsightsFilters; report: Report}) {
  const {data, error, mutate} = report;
  const activity = useSocialInsightsData<PostingActivityDto>('/insights/activity', filters.query, 15 * 60 * 1000);
  const empty = data && data.channels.length === 0;

  return (
    <div className="space-y-6">
      {data && <div className="flex justify-end"><SyncStatus sync={data.sync} /></div>}
      <FigureBand
        failed={!!error && !data}
        figures={(data?.summary ?? [undefined, undefined, undefined, undefined, undefined]).map((card, index) =>
          card
            ? {label: metricLabel(card.key), value: formatMetric(card.key, card.figure.current), detail: <Change metric={card.key} figure={card.figure} />}
            : {label: [t('Posts'), t('Followers'), t('Reactions'), t('Comments'), t('Engagement rate')][index]!},
        )}
      />
      {empty ? (
        <Panel title={t('Social networks')}>
          <PanelEmpty height={160}>
            {t('Connect a channel to see how your posts perform.')} <Link href="/settings?tab=channels" className="ms-1 font-medium text-neutral-900 underline underline-offset-4">{t('Connect a channel')}</Link>
          </PanelEmpty>
        </Panel>
      ) : (
        <>
          <ResultsAiSummary query={filters.query} />
          <Panel title={t('Top posts')} description={t('The posts with the most reactions and comments in this period.')}>
            {error && !data ? <PanelError onRetry={() => void mutate()} /> : !data ? <RowsSkeleton /> : <TopPosts reactions={data.topPosts.reactions} comments={data.topPosts.comments} />}
          </Panel>
          <Panel title={t('Performance by channel')} description={t('Each figure is the current total of the posts published in this period, compared with the period before.')}>
            {error && !data ? <PanelError onRetry={() => void mutate()} /> : !data ? <RowsSkeleton /> : <PerformanceTable rows={data.performance} />}
          </Panel>
          <div className="grid gap-6 lg:grid-cols-2">
            <Panel title={t('Followers')} description={t('The last count of each channel in this period.')}>
              {!data ? <RowsSkeleton rows={3} /> : <FollowersTable followers={data.followers} />}
            </Panel>
            <Panel title={t('Posts published')}>
              {!data ? <ChartSkeleton height={220} /> : <PostsChart buckets={data.posts.buckets} accounts={data.posts.accounts} resolution={data.posts.resolution} />}
            </Panel>
          </div>
          <Panel title={t('Posting activity')} description={t('Posts published per day over the last year.')}>
            {!activity.data ? <ChartSkeleton height={100} /> : <ActivityGrid activity={activity.data} />}
          </Panel>
        </>
      )}
    </div>
  );
}

export function PostLine({post}: {post: InsightsPostRow}) {
  const open = post.permalink;
  return (
    <div className="flex min-w-0 items-center gap-3">
      {/* The network's own thumbnail (a signed URL): not run through the image optimizer. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {post.thumbnailUrl ? <img src={post.thumbnailUrl} alt="" className="size-9 shrink-0 rounded object-cover" /> : <span className="size-9 shrink-0 rounded bg-neutral-100" />}
      <span className="min-w-0">
        <span className="block truncate text-sm text-neutral-900">{open ? <a href={open} target="_blank" rel="noopener noreferrer" className="hover:underline">{post.excerpt || t('No content')}</a> : post.excerpt || t('No content')}</span>
        <span className="block truncate text-xs text-neutral-500">
          {channelName(post)} · {contentTypeLabel(post.contentType)} · {new Date(post.publishedAt).toLocaleDateString()}
        </span>
      </span>
    </div>
  );
}

function TopPosts({reactions, comments}: {reactions: InsightsPostRow[]; comments: InsightsPostRow[]}) {
  if (reactions.length === 0 && comments.length === 0) return <PanelEmpty>{t('No post has reactions or comments yet.')}</PanelEmpty>;
  const list = (title: string, posts: InsightsPostRow[], key: 'reactions' | 'comments') => (
    <div className="min-w-0">
      <h3 className="px-5 pb-1 text-xs font-medium text-neutral-500">{title}</h3>
      <ol className="divide-y divide-neutral-100">
        {posts.map((post, index) => (
          <li key={post.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
            <span className="flex min-w-0 items-center gap-3"><span className="w-4 text-xs tabular-nums text-neutral-400">{index + 1}</span><PostLine post={post} /></span>
            <span className="text-sm font-medium tabular-nums">{formatMetric(key, post[key])}</span>
          </li>
        ))}
      </ol>
    </div>
  );
  return (
    <div className="grid gap-6 pb-4 lg:grid-cols-2">
      {list(t('By reactions'), reactions, 'reactions')}
      {list(t('By comments'), comments, 'comments')}
    </div>
  );
}

const PERFORMANCE_COLUMNS = ['posts', 'reactions', 'comments', 'engagement_rate', 'reposts', 'impressions', 'clicks', 'views', 'shares', 'saves', 'follows_gained', 'reach', 'watch_time_minutes', 'average_watch_time_seconds'] as const;

function PerformanceTable({rows}: {rows: WorkspaceInsightsReport['performance']}) {
  if (rows.length === 0) return <PanelEmpty>{t('No posts were published in this period.')}</PanelEmpty>;
  // A column is shown only when some channel has a value for it.
  const columns = PERFORMANCE_COLUMNS.filter(metric => metric === 'posts' || rows.some(row => row.metrics[metric].current !== null));
  return (
    <div className="overflow-x-auto border-t border-neutral-100">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-neutral-500">
            <th className="px-5 py-2 font-medium">{t('Channel')}</th>
            {columns.map(metric => <th key={metric} className="px-3 py-2 text-right font-medium">{metricLabel(metric)}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-neutral-100">
          {rows.map(row => (
            <tr key={row.key}>
              <td className="px-5 py-2.5"><span className="inline-flex items-center gap-2"><NetworkIcon platform={networkKey(row.platform)} colored />{channelName(row)}</span></td>
              {columns.map(metric => (
                <td key={metric} className="px-3 py-2.5 text-right tabular-nums">
                  <span className="block">{formatMetric(metric, row.metrics[metric].current)}</span>
                  <Change metric={metric} figure={row.metrics[metric]} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FollowersTable({followers}: {followers: WorkspaceInsightsReport['followers']}) {
  if (followers.accounts.length === 0) return <PanelEmpty>{t('Followers appear after the first daily read.')}</PanelEmpty>;
  return (
    <div className="border-t border-neutral-100">
      <div className="flex items-baseline justify-between px-5 py-3">
        <span className="text-2xl font-semibold tabular-nums">{formatMetric('followers', followers.currentTotal)}</span>
        {followers.currentNet !== null && <span className="text-xs text-neutral-500">{t('{value} net in this period', {value: formatChange('net_followers', {current: followers.currentNet, previous: null, change: followers.currentNet})!.label})}</span>}
      </div>
      <ul className="divide-y divide-neutral-100">
        {followers.accounts.map(row => (
          <li key={row.key} className="flex items-center justify-between px-5 py-2.5 text-sm">
            <span className="inline-flex items-center gap-2"><NetworkIcon platform={networkKey(row.platform)} colored />{channelName(row)}</span>
            <span className="tabular-nums">{formatMetric('followers', row.followers)}{row.growth !== null && <span className="ms-2 text-xs text-neutral-500">{row.growth > 0 ? '+' : ''}{row.growth}</span>}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
