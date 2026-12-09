import type {ReportShareDto, WorkflowStatsDto} from '@plunk/types';
import {Button, Card, CardContent, CardDescription, CardHeader, CardTitle, IconSpinner, Switch} from '@plunk/ui';
import {Copy} from 'lucide-react';
import Link from 'next/link';
import {useMemo, useState} from 'react';
import {toast} from 'sonner';
import useSWR from 'swr';

import {t} from '../../../lib/i18n';
import {network} from '../../../lib/network';
import {AutomationBars, KeywordList, MetricCard} from './AutomationBars';
import {browserTimeZone} from './automationLabels';

interface Envelope<T> {
  success: true;
  data: T;
}

/** Results of one Instagram automation (OpenReply campaign page): sends, skips, failures, clicks, CTR, 7 days, keywords and the public report link. */
export function InstagramWorkflowStats({workspaceId, workflowId}: {workspaceId: string; workflowId: string}) {
  const tz = useMemo(browserTimeZone, []);
  const base = `/workspaces/${encodeURIComponent(workspaceId)}/instagram`;
  const key = `${base}/workflows/${encodeURIComponent(workflowId)}/stats${tz ? `?tz=${encodeURIComponent(tz)}` : ''}`;
  const {data, error, mutate} = useSWR<Envelope<WorkflowStatsDto>>(key, {revalidateOnFocus: false});
  const [saving, setSaving] = useState(false);

  async function updateShare(body: {enabled?: boolean; regenerate?: boolean}) {
    setSaving(true);
    try {
      const result = await network.fetch<Envelope<ReportShareDto>>('PUT', `${base}/workflows/${encodeURIComponent(workflowId)}/report-share`, body as never);
      await mutate(current => (current ? {...current, data: {...current.data, share: result.data}} : current), {revalidate: false});
    } catch (caught) {
      toast.error((caught as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t('Report link copied'));
    } catch {
      toast.error(t('Could not copy the link'));
    }
  }

  if (error) return <p className="text-sm text-red-600">{t('Could not load the results.')}</p>;
  if (!data) return <div className="flex justify-center py-12"><IconSpinner /></div>;

  const {metrics, topKeywords, daily, share} = data.data;
  const shared = share.reportShareEnabled && share.reportUrl !== null;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <MetricCard label={t('DMs sent')} value={metrics.sent} helper={t('Private replies successfully sent.')} />
        <MetricCard label={t('Skipped')} value={metrics.skipped} helper={t('Duplicates, limits, or no-send outcomes.')} />
        <MetricCard label={t('Failed')} value={metrics.failed} helper={t('Replies that need operational review.')} />
        <MetricCard label={t('Clicks')} value={metrics.clicks} helper={t('Tracked link visits from replies.')} />
        <MetricCard label={t('CTR')} value={`${metrics.ctr}%`} helper={t('Clicks divided by sent replies.')} />
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.35fr_0.65fr]">
        <Card>
          <CardHeader>
            <CardTitle>{t('Last 7 Days')}</CardTitle>
            <CardDescription>{t('Sent replies and tracked clicks by day.')}</CardDescription>
          </CardHeader>
          <CardContent><AutomationBars daily={daily} /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>{t('Top Keywords')}</CardTitle></CardHeader>
          <CardContent><KeywordList keywords={topKeywords} /></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('Client report')}</CardTitle>
          <CardDescription>{t('A read-only page with these numbers, without logs or message text, that you can send to a client.')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="flex items-center gap-3 text-sm">
            <Switch checked={share.reportShareEnabled && share.reportShareSlug !== null} disabled={saving} onCheckedChange={enabled => void updateShare({enabled})} aria-label={t('Share report')} />
            {t('Share report')}
          </label>
          {shared && (
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-neutral-100 px-2 py-1 text-xs">{share.reportUrl}</code>
              <Button variant="outline" size="sm" onClick={() => void copy(share.reportUrl!)}><Copy className="mr-1 h-4 w-4" />{t('Copy link')}</Button>
              <Button variant="outline" size="sm" disabled={saving} onClick={() => void updateShare({regenerate: true})}>{t('New link')}</Button>
            </div>
          )}
        </CardContent>
      </Card>

      <p className="text-sm">
        <Link className="underline" href={`/workflows/dm-logs?workflowId=${encodeURIComponent(workflowId)}`}>{t('See activity')}</Link>
      </p>
    </div>
  );
}
