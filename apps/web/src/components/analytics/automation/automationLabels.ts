import type {DmLogStatus} from '@plunk/types';

import {t} from '../../../lib/i18n';

/** Labels and colors of the DM statuses (OpenReply `status-badge`). */
export const DM_STATUS: Record<DmLogStatus, {label: () => string; className: string}> = {
  SENT: {label: () => t('Sent'), className: 'text-green-600'},
  FAILED: {label: () => t('Failed'), className: 'text-red-600'},
  PENDING: {label: () => t('Pending'), className: 'text-amber-600'},
  SKIPPED_DEDUP: {label: () => t('Dedup'), className: 'text-neutral-500'},
  SKIPPED_RATE_LIMIT: {label: () => t('Rate limited'), className: 'text-amber-600'},
  SKIPPED_PLAN_LIMIT: {label: () => t('Skipped'), className: 'text-amber-600'},
  SKIPPED_NO_MATCH: {label: () => t('No match'), className: 'text-neutral-500'},
};

export const DM_STATUS_FILTERS: Array<'ALL' | DmLogStatus> = ['ALL', 'SENT', 'FAILED', 'PENDING', 'SKIPPED_RATE_LIMIT', 'SKIPPED_PLAN_LIMIT', 'SKIPPED_DEDUP'];

/** The browser's zone: the dashboard asks the API for days drawn in it (the workspace zone is the fallback). */
export function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** `2026-12-15` as "Dec 15" in the active language (a calendar day has no zone). */
export function dayLabel(day: string, locale: string): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date, 12)).toLocaleDateString(locale, {month: 'short', day: 'numeric', timeZone: 'UTC'});
}
