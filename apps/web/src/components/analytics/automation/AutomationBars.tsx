import type {AutomationDailyDto} from '@plunk/types';

import {getIntlLocale, t} from '../../../lib/i18n';
import {dayLabel} from './automationLabels';

/** The 7-day bars of OpenReply (sent replies and tracked clicks per day). */
export function AutomationBars({daily}: {daily: AutomationDailyDto[]}) {
  const max = Math.max(...daily.map(day => Math.max(day.sent, day.clicks)), 1);
  const locale = getIntlLocale();
  return (
    <div>
      <div className="grid h-40 grid-cols-7 items-end gap-1.5 sm:gap-3" role="img" aria-label={t('Last 7 Days')}>
        {daily.map(day => (
          <div key={day.date} className="flex h-full min-w-0 flex-col justify-end gap-2">
            <div className="flex min-h-0 flex-1 items-end gap-1">
              <div className="w-full rounded-sm bg-neutral-900" style={{height: `${Math.max((day.sent / max) * 100, 4)}%`}} title={t('{count} sent', {count: day.sent})} />
              <div className="w-full rounded-sm bg-emerald-500" style={{height: `${Math.max((day.clicks / max) * 100, 4)}%`}} title={t('{count} clicks', {count: day.clicks})} />
            </div>
            <p className="truncate text-center text-[11px] text-neutral-500">{dayLabel(day.date, locale)}</p>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-4 text-xs text-neutral-500">
        <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-sm bg-neutral-900" />{t('Sent replies')}</span>
        <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-sm bg-emerald-500" />{t('Link clicks')}</span>
      </div>
    </div>
  );
}

export function MetricCard({label, value, helper}: {label: string; value: string | number; helper?: string}) {
  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-4">
      <p className="text-xs font-medium text-neutral-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-neutral-900">{value}</p>
      {helper && <p className="mt-1 text-xs text-neutral-500">{helper}</p>}
    </div>
  );
}

export function KeywordList({keywords}: {keywords: Array<{keyword: string; count: number}>}) {
  if (keywords.length === 0) return <p className="py-4 text-sm text-neutral-500">{t('No matched keyword data yet.')}</p>;
  return (
    <ul className="space-y-3">
      {keywords.map(item => (
        <li key={item.keyword} className="flex items-center justify-between gap-3 border-b border-neutral-100 pb-3 last:border-0 last:pb-0">
          <span className="truncate text-sm font-medium text-neutral-900">{item.keyword}</span>
          <span className="text-sm text-neutral-500">{item.count}</span>
        </li>
      ))}
    </ul>
  );
}
