import type {ChannelInsights, ChannelMetric, ChannelPublicationsPage, ChannelSeriesPoint, InsightsChannelRef, PostingActivityDto} from '@plunk/types';
import Link from 'next/link';
import {useState} from 'react';

import {type SocialInsightsFilters, useSocialInsightsData} from '../../../lib/hooks/useSocialInsights';
import {t} from '../../../lib/i18n';
import useSWR from 'swr';

import {useActiveWorkspace} from '../../../lib/contexts/ActiveWorkspaceProvider';
import {useUser} from '../../../lib/hooks/useUser';
import {networkLabel} from '../../publish/NetworkIcon';
import {Segmented} from '../../Segmented';
import {ChartSkeleton, FigureBand, Panel, PanelEmpty, RowsSkeleton} from '../primitives';
import {contentTypeLabel, formatMetric, metricLabel, networkKey} from './insightsFormat';
import {ActivityGrid, ChannelMetricChart} from './SocialCharts';
import {Change, PostLine, SyncStatus} from './WorkspaceInsights';

const PRESETS: Array<{value: string; label: string; metrics: ChannelMetric[]}> = [
  {value: 'impact', label: t('Content impact'), metrics: ['posts', 'followers']},
  {value: 'audience', label: t('Audience growth'), metrics: ['followers', 'net_followers']},
  {value: 'visibility', label: t('Visibility'), metrics: ['profile_visits', 'followers']},
];

const RANK_SORTS = ['reactions', 'comments', 'engagement_rate', 'views', 'impressions', 'shares', 'saves', 'reach'] as const;
const PAGE = 10;

/** Insights of one channel (TryPost `channels/Insights`): cards, chart presets, the ranked posts and the activity. Telegram says "not supported". */
export function ChannelInsightsView({filters, channel}: {filters: SocialInsightsFilters; channel: InsightsChannelRef & {id: string; supported: boolean}}) {
  const base = `/social-channels/${encodeURIComponent(channel.id)}/insights`;
  const insights = useSocialInsightsData<ChannelInsights>(base, filters.query);
  const [preset, setPreset] = useState('impact');
  const [sort, setSort] = useState<(typeof RANK_SORTS)[number]>('reactions');
  const [page, setPage] = useState(0);
  const supported = channel.supported && insights.data?.supported !== false;
  const series = useSocialInsightsData<{points: ChannelSeriesPoint[]}>(supported ? `${base}/series` : null, filters.query);
  const posts = useSocialInsightsData<ChannelPublicationsPage>(supported ? `${base}/publications` : null, `${filters.query}&sort=${sort}`);
  const activity = useSocialInsightsData<PostingActivityDto>(supported ? '/insights/activity' : null, `${filters.query}&channels=${channel.id}`, 15 * 60 * 1000);

  if (!supported) {
    return <Panel title={networkLabel(networkKey(channel.platform))}><PanelEmpty height={160}>{t('Insights are not supported for {network}.', {network: networkLabel(networkKey(channel.platform))})}</PanelEmpty></Panel>;
  }
  const data = insights.data;
  const available = new Set<ChannelMetric>(data?.available ?? []);
  const metrics = (PRESETS.find(p => p.value === preset) ?? PRESETS[0]!).metrics.filter(metric => available.has(metric));
  const rows = posts.data?.posts ?? [];

  return (
    <div className="space-y-6">
      {data && Object.keys(data.missingPermissions).length > 0 && <PermissionNotice missing={data.missingPermissions} network={networkLabel(networkKey(channel.platform))} />}
      {data && <div className="flex justify-end"><SyncStatus sync={data.sync} /></div>}
      <FigureBand
        failed={!!insights.error && !data}
        figures={(data?.summary.slice(0, 5) ?? [undefined, undefined, undefined, undefined, undefined]).map((card, index) =>
          card ? {label: metricLabel(card.key, channel.platform), value: formatMetric(card.key, card.figure.current), detail: <Change metric={card.key} figure={card.figure} />} : {label: String(index + 1)},
        )}
      />
      {data && data.summary.length > 5 && (
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-neutral-200 bg-neutral-200 sm:grid-cols-4">
          {data.summary.slice(5).map(card => (
            <div key={card.key} className="bg-white px-4 py-3">
              <dt className="text-xs font-medium text-neutral-500">{metricLabel(card.key, channel.platform)}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums">{formatMetric(card.key, card.figure.current)}</dd>
              <dd><Change metric={card.key} figure={card.figure} /></dd>
            </div>
          ))}
        </dl>
      )}
      <Panel
        title={t('Channel metrics')}
        actions={<Segmented label={t('Chart')} value={preset} options={PRESETS.map(({value, label}) => ({value, label}))} onChange={setPreset} />}
      >
        {!series.data ? <ChartSkeleton /> : <ChannelMetricChart points={series.data.points} metrics={metrics} platform={channel.platform} />}
      </Panel>
      <Panel
        title={t('Posts')}
        description={t('The best posts of this period; at most 50.')}
        actions={<Segmented label={t('Sort by')} value={sort} options={RANK_SORTS.slice(0, 4).map(value => ({value, label: metricLabel(value, channel.platform)}))} onChange={value => { setSort(value); setPage(0); }} />}
      >
        {!posts.data ? (
          <RowsSkeleton />
        ) : rows.length === 0 ? (
          <PanelEmpty>{t('No posts were published in this period.')}</PanelEmpty>
        ) : (
          <>
            <ul className="divide-y divide-neutral-100 border-t border-neutral-100">
              {rows.slice(page * PAGE, (page + 1) * PAGE).map(post => (
                <li key={post.id} className="flex items-center justify-between gap-4 px-5 py-2.5">
                  <PostLine post={post} />
                  <span className="shrink-0 text-right text-xs text-neutral-500">
                    <span className="block text-sm font-medium tabular-nums text-neutral-900">{formatMetric(sort, sort === 'engagement_rate' ? post.engagementRate : (post[sort] as number | null))}</span>
                    {contentTypeLabel(post.contentType)}
                  </span>
                </li>
              ))}
            </ul>
            {rows.length > PAGE && (
              <div className="flex items-center justify-between border-t border-neutral-100 px-5 py-2 text-xs text-neutral-500">
                <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)} className="disabled:opacity-40">{t('Previous')}</button>
                <span>{t('Page {page} of {total}', {page: page + 1, total: Math.ceil(rows.length / PAGE)})}</span>
                <button type="button" disabled={(page + 1) * PAGE >= rows.length} onClick={() => setPage(page + 1)} className="disabled:opacity-40">{t('Next')}</button>
              </div>
            )}
          </>
        )}
      </Panel>
      <Panel title={t('Posting activity')} description={t('Posts published per day over the last year.')}>
        {!activity.data ? <ChartSkeleton height={100} /> : <ActivityGrid activity={activity.data} />}
      </Panel>
    </div>
  );
}

/** Which permission the channel lacks and how to get it back (the reconnect link lives in the channel settings). */
function PermissionNotice({missing, network}: {missing: ChannelInsights['missingPermissions']; network: string}) {
  const {activeWorkspace} = useActiveWorkspace();
  const {data: user} = useUser();
  const {data: members} = useSWR<{data: Array<{userId: string; role: string}>}>(activeWorkspace?.id ? `/workspaces/${activeWorkspace.id}/members` : null, {revalidateOnFocus: false});
  const role = members?.data.find(member => member.userId === user?.id)?.role;
  const canManage = role === 'OWNER' || role === 'ADMIN';
  const messages = [...new Set(Object.values(missing).map(entry => (canManage ? entry.message : entry.memberMessage)))];
  return (
    <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      {messages.map(message => <p key={message}>{t(message, {network})}</p>)}
      {canManage && <Link href="/settings?tab=channels" className="font-medium underline underline-offset-4">{t('Open channel settings')}</Link>}
    </div>
  );
}
