import type {InsightsChannelRef, InsightsExportFormat, InsightsExportStatus, WorkspaceInsightsReport} from '@plunk/types';
import {Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@plunk/ui';
import {Download} from 'lucide-react';
import {useState} from 'react';
import {toast} from 'sonner';

import {API_URI} from '../../../lib/constants';
import {type SocialInsightsFilters, SOCIAL_PERIODS, useSocialInsightsData, useSocialInsightsFilters} from '../../../lib/hooks/useSocialInsights';
import {t} from '../../../lib/i18n';
import {network} from '../../../lib/network';
import {FilterPill} from '../../data-table';
import {networkLabel} from '../../publish/NetworkIcon';
import {Segmented} from '../../Segmented';
import {ChartSkeleton} from '../primitives';
import {ChannelInsightsView} from './ChannelInsightsView';
import {networkKey} from './insightsFormat';
import {WorkspaceInsights} from './WorkspaceInsights';

/**
 * The "Social networks" tab of Analytics (TryPost's Insights): results of every connected network with the channel filter inside.
 * The email tabs next to it are untouched; their period and stream filters do not apply here, so this tab brings its own.
 */
export function SocialInsightsTab() {
  const filters = useSocialInsightsFilters();
  const report = useSocialInsightsData<WorkspaceInsightsReport>('/insights', filters.query);
  const channels = report.data?.channels ?? [];
  const selected = channels.find(channel => channel.id === filters.channel) ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <ChannelFilter channels={channels} value={filters.channel} onChange={channel => void filters.setState({channel})} />
        {report.data && report.data.labels.length > 0 && (
          <FilterPill
            title={t('Labels')}
            options={[...report.data.labels.map(label => ({value: label.id, label: label.name})), {value: 'untagged', label: t('No label')}]}
            selected={[...filters.labels, ...(filters.untagged ? ['untagged'] : [])]}
            onChange={next => void filters.setState({labels: next.filter(v => v !== 'untagged'), untagged: next.includes('untagged')})}
          />
        )}
        <Segmented label={t('Period')} size="md" value={filters.period === 'custom' ? null : filters.period} options={SOCIAL_PERIODS} onChange={period => void filters.setState({period, start: null, end: null})} />
        <div className="ms-auto">
          <ExportMenu filters={filters} channelId={selected?.id ?? null} />
        </div>
      </div>
      {selected ? <ChannelInsightsView filters={filters} channel={selected} /> : filters.channel && !report.data ? <ChartSkeleton height={160} /> : <WorkspaceInsights filters={filters} report={report} />}
    </div>
  );
}

function ChannelFilter({channels, value, onChange}: {channels: Array<InsightsChannelRef & {id: string; supported: boolean}>; value: string | null; onChange: (id: string | null) => void}) {
  return (
    <FilterPill
      title={t('Channel')}
      multiple={false}
      options={channels.map(channel => ({value: channel.id, label: `${networkLabel(networkKey(channel.platform))} · ${channel.name ?? channel.username ?? ''}`.trim()}))}
      selected={value ? [value] : []}
      onChange={next => onChange(next[0] ?? null)}
    />
  );
}

/** Downloads the export; a large one is built by a job, so this follows its progress and opens the link when it is ready. */
export async function downloadInsightsExport(workspaceId: string, channelId: string | null, format: InsightsExportFormat, query: string): Promise<void> {
  const base = `/workspaces/${encodeURIComponent(workspaceId)}${channelId ? `/social-channels/${encodeURIComponent(channelId)}` : ''}/insights/export/${format}?${query}`;
  const response = await fetch(API_URI + base, {credentials: 'include', headers: {'X-Workspace-Id': workspaceId}});
  if (response.status === 202) {
    const queued = ((await response.json()) as {data: InsightsExportStatus}).data;
    for (let attempt = 0; attempt < 60; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const status = (await network.fetch<{data: InsightsExportStatus}>('GET', `/workspaces/${encodeURIComponent(workspaceId)}/insights/exports/${queued.id}`)).data;
      if (status.status === 'failed') throw new Error(t('The export could not be built.'));
      if (status.status === 'ready' && status.url) {
        window.location.href = status.url.startsWith('http') ? status.url : API_URI + status.url;
        return;
      }
    }
    throw new Error(t('The export is taking longer than expected. Try again in a moment.'));
  }
  if (!response.ok) throw new Error(t('Something went wrong!'));
  const blob = await response.blob();
  const name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? `plunk-insights.${format}`;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}

function ExportMenu({filters, channelId}: {filters: SocialInsightsFilters; channelId: string | null}) {
  const [busy, setBusy] = useState(false);
  const {workspaceId} = useSocialInsightsData<unknown>(null, '');
  async function run(format: InsightsExportFormat) {
    if (!workspaceId) return;
    setBusy(true);
    try {
      await downloadInsightsExport(workspaceId, channelId, format, filters.query);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={busy}>
          <Download className="size-4" />
          {t('Export')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void run('csv')}>{t('Download CSV')}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run('md')}>{t('Download Markdown')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
