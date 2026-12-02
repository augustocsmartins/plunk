import type {DmLogPageDto, DmLogRowDto, DmLogStatus} from '@plunk/types';
import {Button, Card, IconSpinner} from '@plunk/ui';
import {NextSeo} from 'next-seo';
import Link from 'next/link';
import {useRouter} from 'next/router';
import {useCallback, useEffect, useState} from 'react';

import {DM_STATUS, DM_STATUS_FILTERS} from '../../components/analytics/automation/automationLabels';
import {DashboardLayout} from '../../components/DashboardLayout';
import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {useSocialChannels} from '../../lib/hooks/useSocialChannels';
import {getIntlLocale, t} from '../../lib/i18n';
import {network} from '../../lib/network';

const PAGE = 20;

/** DM logs (OpenReply "Logs"): filter by status and account, 20 per page, newest first; older pages by cursor, no total. */
export default function DmLogs() {
  const router = useRouter();
  const {activeWorkspace} = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? '';
  const {channels} = useSocialChannels(workspaceId);
  const accounts = channels.filter(channel => channel.platform.toUpperCase() === 'INSTAGRAM');
  const workflowId = typeof router.query.workflowId === 'string' ? router.query.workflowId : undefined;

  const [status, setStatus] = useState<'ALL' | DmLogStatus>('ALL');
  const [accountId, setAccountId] = useState('all');
  const [rows, setRows] = useState<DmLogRowDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(
    async (after: string | null) => {
      if (!workspaceId) return;
      const query = new URLSearchParams({limit: String(PAGE)});
      if (status !== 'ALL') query.set('status', status);
      if (accountId !== 'all') query.set('socialAccountId', accountId);
      if (workflowId) query.set('workflowId', workflowId);
      if (after) query.set('cursor', after);
      setLoading(true);
      setFailed(false);
      try {
        const res = await network.fetch<{success: true; data: DmLogPageDto}>('GET', `/workspaces/${encodeURIComponent(workspaceId)}/instagram/dm-logs?${query}`);
        setRows(current => (after ? [...current, ...res.data.logs] : res.data.logs));
        setCursor(res.data.nextCursor);
      } catch {
        setFailed(true);
      } finally {
        setLoading(false);
      }
    },
    [workspaceId, status, accountId, workflowId],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  const locale = getIntlLocale();
  const columns = [t('Commenter'), t('Comment'), t('Campaign'), t('Account'), t('Status'), t('Time')];

  return (
    <DashboardLayout>
      <NextSeo title={t('DM logs')} />
      <div className="space-y-6">
        <div>
          <Link href="/workflows" className="text-sm text-neutral-500 hover:underline">{t('Workflows')}</Link>
          <h1 className="text-2xl font-bold text-neutral-900">{t('DM logs')}</h1>
        </div>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex flex-wrap gap-2">
            {DM_STATUS_FILTERS.map(option => (
              <button
                key={option}
                type="button"
                aria-pressed={status === option}
                onClick={() => setStatus(option)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${status === option ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 text-neutral-600 hover:border-neutral-400'}`}
              >
                {option === 'ALL' ? t('All') : DM_STATUS[option].label()}
              </button>
            ))}
          </div>
          {accounts.length > 1 && (
            <select aria-label={t('Account')} className="rounded-md border border-neutral-200 px-3 py-1.5 text-sm" value={accountId} onChange={event => setAccountId(event.target.value)}>
              <option value="all">{t('All accounts')}</option>
              {accounts.map(account => <option key={account.id} value={account.id}>@{account.username}</option>)}
            </select>
          )}
        </div>

        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-neutral-200 text-left">
                  {columns.map(column => <th key={column} className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-neutral-500">{column}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {rows.map(log => (
                  <tr key={log.id}>
                    <td className="px-4 py-3 font-medium">@{log.commenterName ?? log.commenterId.slice(0, 8)}</td>
                    <td className="max-w-[200px] px-4 py-3"><span className="block truncate text-neutral-500">{log.commentText}</span></td>
                    <td className="px-4 py-3 text-neutral-500">{log.workflow.name}</td>
                    <td className="px-4 py-3 text-neutral-500">@{log.socialAccount.username}</td>
                    <td className={`px-4 py-3 ${DM_STATUS[log.status].className}`}>{DM_STATUS[log.status].label()}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-neutral-500">
                      {new Date(log.createdAt).toLocaleString(locale, {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'})}
                    </td>
                  </tr>
                ))}
                {!loading && rows.length === 0 && (
                  <tr><td colSpan={columns.length} className="px-4 py-12 text-center text-neutral-500">{failed ? t('Could not load the logs.') : t('No logs found')}</td></tr>
                )}
              </tbody>
            </table>
          </div>
          {loading && <div className="flex justify-center py-6"><IconSpinner /></div>}
          {!loading && cursor && (
            <div className="flex justify-center border-t border-neutral-100 px-4 py-3">
              <Button variant="outline" size="sm" onClick={() => void load(cursor)}>{t('Show older')}</Button>
            </div>
          )}
        </Card>
      </div>
    </DashboardLayout>
  );
}
