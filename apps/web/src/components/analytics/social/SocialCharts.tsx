import type {ChannelMetric, ChannelSeriesPoint, InsightsChannelRef, InsightsPostsBucket, PostingActivityDto} from '@plunk/types';
import {type ChartConfig, ChartContainer, ChartTooltip, cn} from '@plunk/ui';
import dayjs from 'dayjs';
import {Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis} from 'recharts';

import {getIntlLocale, t} from '../../../lib/i18n';
import {formatCompact, formatCount} from '../metrics';
import {PanelEmpty} from '../primitives';
import {metricLabel} from './insightsFormat';

const PALETTE = ['#171717', '#525252', '#a3a3a3', '#f87171', '#fb923c', '#60a5fa', '#34d399'];
const label = (date: string, resolution: string) => dayjs(date).format(resolution === 'monthly' ? 'MMM YYYY' : 'MMM D');

/** Posts per bucket, stacked by channel (TryPost `PostsChart`). */
export function PostsChart({buckets, accounts, resolution}: {buckets: InsightsPostsBucket[]; accounts: Array<InsightsChannelRef & {count: number}>; resolution: string}) {
  if (accounts.length === 0 || buckets.every(bucket => bucket.total === 0)) return <PanelEmpty height={220}>{t('No posts were published in this period.')}</PanelEmpty>;
  const config: ChartConfig = Object.fromEntries(accounts.map((account, i) => [account.key, {label: account.name ?? account.username ?? account.platform, color: PALETTE[i % PALETTE.length]!}]));
  const rows = buckets.map(bucket => ({label: label(bucket.start, resolution), ...bucket.accounts}));
  return (
    <div className="px-2 pb-3 sm:px-3">
      <ChartContainer config={config} className="aspect-auto h-[220px] w-full" role="img" aria-label={t('Posts published')}>
        <BarChart data={rows} margin={{top: 8, right: 8, left: 0, bottom: 0}} barCategoryGap="20%">
          <CartesianGrid vertical={false} stroke="#f5f5f5" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} tick={{fill: '#a3a3a3', fontSize: 11}} />
          <YAxis tickLine={false} axisLine={false} width={32} allowDecimals={false} tick={{fill: '#a3a3a3', fontSize: 11}} />
          <ChartTooltip cursor={{fill: '#fafafa'}} />
          {accounts.map(account => (
            <Bar key={account.key} dataKey={account.key} stackId="posts" fill={`var(--color-${account.key})`} isAnimationActive={false} />
          ))}
        </BarChart>
      </ChartContainer>
    </div>
  );
}

/** The series of the channel chart: one line per chosen metric, each on its own scale-free index when more than one. */
export function ChannelMetricChart({points, metrics, platform}: {points: ChannelSeriesPoint[]; metrics: ChannelMetric[]; platform: string}) {
  const shown = metrics.filter(metric => points.some(point => point.values[metric] !== undefined && point.values[metric] !== null));
  if (shown.length === 0) return <PanelEmpty height={240}>{t('Nothing to chart for these metrics yet.')}</PanelEmpty>;
  const config: ChartConfig = Object.fromEntries(shown.map((metric, i) => [metric, {label: metricLabel(metric, platform), color: PALETTE[i % PALETTE.length]!}]));
  const rows = points.map(point => ({label: dayjs(point.start).format('MMM D'), ...point.values}));
  return (
    <div className="px-2 pb-3 sm:px-3">
      <ChartContainer config={config} className="aspect-auto h-[240px] w-full" role="img" aria-label={t('Channel metrics')}>
        <LineChart data={rows} margin={{top: 8, right: 8, left: 0, bottom: 0}}>
          <CartesianGrid vertical={false} stroke="#f5f5f5" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} tick={{fill: '#a3a3a3', fontSize: 11}} />
          <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={(v: number) => formatCompact(v)} tick={{fill: '#a3a3a3', fontSize: 11}} />
          <ChartTooltip cursor={{stroke: '#e5e5e5'}} />
          {shown.map(metric => (
            <Line key={metric} type="monotone" dataKey={metric} stroke={`var(--color-${metric})`} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
          ))}
        </LineChart>
      </ChartContainer>
    </div>
  );
}

/** The posting activity of the last 365 days as a grid of weeks (TryPost `PostingActivity`). */
export function ActivityGrid({activity}: {activity: PostingActivityDto}) {
  const first = dayjs(activity.start);
  // Columns are weeks starting on Sunday; the first column is padded so each day lands on its weekday row.
  const padded: Array<{date: string; count: number} | null> = [...Array.from({length: first.day()}, () => null), ...activity.days];
  const weeks: Array<typeof padded> = [];
  for (let i = 0; i < padded.length; i += 7) weeks.push(padded.slice(i, i + 7));
  const shade = (count: number) => (count === 0 ? 'bg-neutral-100' : count >= activity.maxCount ? 'bg-neutral-900' : count * 2 >= activity.maxCount ? 'bg-neutral-600' : 'bg-neutral-400');
  return (
    <div className="px-5 pb-5">
      <div className="flex gap-[3px] overflow-x-auto" role="img" aria-label={t('{count} posts in the last 365 days', {count: activity.total})}>
        {weeks.map((week, index) => (
          <div key={index} className="flex flex-col gap-[3px]">
            {week.map((day, row) =>
              day === null ? (
                <span key={row} className="size-2.5" />
              ) : (
                <span key={day.date} title={`${new Intl.DateTimeFormat(getIntlLocale(), {dateStyle: 'medium'}).format(new Date(`${day.date}T12:00:00`))}: ${formatCount(day.count)}`} className={cn('size-2.5 rounded-[2px]', shade(day.count))} />
              ),
            )}
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-neutral-500">
        {t('Current streak: {current} days. Best streak: {best} days.', {current: activity.currentStreak, best: activity.bestStreak})}
      </p>
    </div>
  );
}
