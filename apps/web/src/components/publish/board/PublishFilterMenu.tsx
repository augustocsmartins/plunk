import {Button, Popover, PopoverContent, PopoverTrigger, Switch} from '@plunk/ui';
import {CalendarClock, SlidersHorizontal} from 'lucide-react';
import Link from 'next/link';
import type {ReactNode} from 'react';

import {useTranslation} from '../../../lib/i18n';

/** The filter menu of the list and the board (TryPost `PublishFilterMenu`): the display time zone, "show posting times" on a channel's page, and a link to manage them. */
export function PublishFilterMenu({testId, timezone, timezones, onTimezone, showSlots = null, onShowSlots, manageSlotsHref = null, children}: {
  testId: string;
  timezone: string;
  timezones: string[];
  onTimezone: (zone: string) => void;
  /** `null` where the page has no posting times to show (all channels, the board). */
  showSlots?: boolean | null;
  onShowSlots?: (value: boolean) => void;
  manageSlotsHref?: string | null;
  children?: ReactNode;
}) {
  const {t} = useTranslation();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" className="shrink-0 data-[state=open]:bg-neutral-100" aria-label={t('Filter')} data-testid={`${testId}-menu-trigger`}><SlidersHorizontal className="size-4 text-neutral-500" /></Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-1 p-2" data-testid={`${testId}-menu`}>
        <label className="block px-2 pt-1 text-xs font-medium text-neutral-500" htmlFor={`${testId}-timezone`}>{t('Time zone')}</label>
        <select id={`${testId}-timezone`} className="w-full rounded-md border bg-white px-2 py-2 text-sm" value={timezone} data-testid={`${testId}-timezone-select`} onChange={event => onTimezone(event.target.value)}>
          {[...new Set([timezone, ...timezones])].map(zone => <option key={zone} value={zone}>{zone}</option>)}
        </select>
        {showSlots !== null && (
          <label className="flex min-h-9 cursor-pointer items-center justify-between gap-3 rounded-lg px-2 text-sm">
            <span className="flex items-center gap-2"><CalendarClock className="size-4 text-neutral-500" />{t('Show posting times')}</span>
            <Switch checked={showSlots} onCheckedChange={value => onShowSlots?.(value)} data-testid={`${testId}-toggle-slots`} aria-label={t('Show posting times')} />
          </label>
        )}
        {manageSlotsHref && <Link href={manageSlotsHref} className="flex min-h-9 items-center rounded-lg px-2 text-sm hover:bg-neutral-100" data-testid={`${testId}-manage-slots`}>{t('Manage posting times')}</Link>}
        {children}
      </PopoverContent>
    </Popover>
  );
}
