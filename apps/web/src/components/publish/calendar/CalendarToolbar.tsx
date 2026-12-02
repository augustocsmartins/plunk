import type {CalendarStatusFilter, CalendarView, PublishChannelSummary} from '@plunk/types';
import {Button, Checkbox, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Popover, PopoverContent, PopoverTrigger, Switch} from '@plunk/ui';
import {CalendarClock, Check, ChevronDown, ChevronLeft, ChevronRight, Filter, Layers, SlidersHorizontal} from 'lucide-react';
import {type ReactNode, useState} from 'react';

import {CALENDAR_STATUSES} from '../../../lib/calendar/query';
import {useTranslation} from '../../../lib/i18n';
import {NetworkIcon, networkLabel} from '../NetworkIcon';

const VIEW_LABELS: Record<CalendarView, string> = {days: '3 days', week: 'Week', month: 'Month'};
const STATUS_LABELS: Record<CalendarStatusFilter, string> = {all: 'All posts', drafts: 'Drafts', scheduled: 'Scheduled', sent: 'Sent'};

/**
 * Previous, next, the period's title, Today and the view menu; on a phone one button with the title opens a panel with the three views,
 * a day picker and Today (TryPost `CalendarPeriodPicker`). Three days is the phone's view: only the phone panel offers it.
 */
export function CalendarPeriodPicker({view, title, phone, selectedDay, onNavigate, onToday, onChangeView, onPickDay}: {view: CalendarView; title: string; phone: boolean; selectedDay: string; onNavigate: (direction: number) => void; onToday: () => void; onChangeView: (view: CalendarView) => void; onPickDay: (day: string) => void}) {
  const {t} = useTranslation();
  const [open, setOpen] = useState(false);
  if (phone) {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" className="-ms-2 inline-flex h-9 min-w-0 items-center gap-1.5 rounded-lg px-2 text-base font-medium capitalize hover:bg-neutral-100" data-testid="calendar-period-trigger">
            <span className="truncate" data-testid="calendar-title">{title}</span>
            <ChevronDown className="size-4 shrink-0 text-neutral-500" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 bg-neutral-50 p-3" data-testid="calendar-period-picker">
          <div className="flex rounded-lg border bg-white p-[3px]" role="group" aria-label={t('Calendar')}>
            {(['days', 'week', 'month'] as const).map(option => (
              <button key={option} type="button" aria-pressed={view === option} className={`h-9 flex-1 rounded-md text-sm font-medium ${view === option ? 'bg-primary/10 text-primary' : 'hover:bg-neutral-100'}`} data-testid={`calendar-view-${option}`} onClick={() => onChangeView(option)}>{t(VIEW_LABELS[option])}</button>
            ))}
          </div>
          <div className="mt-4 rounded-xl bg-white p-4" data-testid="calendar-period-calendar">
            <input type="date" value={selectedDay} aria-label={t('Calendar')} className="w-full rounded-md border px-2 py-2 text-base" data-testid="calendar-pick-day" onChange={event => {
              if (!event.target.value) return;
              setOpen(false);
              onPickDay(event.target.value);
            }} />
            <div className="mt-4 border-t pt-4">
              <Button type="button" variant="outline" className="w-full" data-testid="calendar-today" onClick={() => {
                setOpen(false);
                onToday();
              }}>{t('Today')}</Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <div className="flex h-12 min-w-0 items-center gap-2">
      <div className="flex min-w-0 items-center">
        <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label={t('Previous')} data-testid="calendar-previous" onClick={() => onNavigate(-1)}><ChevronLeft className="size-4" /></Button>
        <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label={t('Next')} data-testid="calendar-next" onClick={() => onNavigate(1)}><ChevronRight className="size-4" /></Button>
        <h2 className="ms-1 truncate text-base font-medium capitalize leading-5" data-testid="calendar-title">{title}</h2>
      </div>
      <Button type="button" variant="outline" className="shrink-0" data-testid="calendar-today" onClick={onToday}>{t('Today')}</Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" className="shrink-0 data-[state=open]:bg-neutral-100" data-testid="calendar-view-trigger">{t(VIEW_LABELS[view])}<ChevronDown className="size-4 text-neutral-500" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {(['week', 'month'] as const).map(option => (
            <DropdownMenuItem key={option} data-testid={`calendar-view-${option}`} onSelect={() => onChangeView(option)}>
              <Check className={`size-4 ${view === option ? '' : 'invisible'}`} />{t(VIEW_LABELS[option])}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function CalendarStatusMenu({status, onChange}: {status: CalendarStatusFilter; onChange: (status: CalendarStatusFilter) => void}) {
  const {t} = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" className="shrink-0 data-[state=open]:bg-neutral-100" aria-label={t('Status')} data-testid="calendar-status-filter"><Layers className="size-4 text-neutral-500" />{t(STATUS_LABELS[status])}<ChevronDown className="size-4 text-neutral-500" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {CALENDAR_STATUSES.map(option => (
          <DropdownMenuItem key={option} data-testid={`calendar-status-${option}`} onSelect={() => onChange(option)}>
            <Check className={`size-4 ${status === option ? '' : 'invisible'}`} />{t(STATUS_LABELS[option])}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The channels the all-channels calendar shows (TryPost `PostChannelFilter`); none ticked means every channel. */
export function CalendarChannelFilter({channels, selected, onChange}: {channels: PublishChannelSummary[]; selected: string[]; onChange: (ids: string[]) => void}) {
  const {t} = useTranslation();
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id]);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" className="shrink-0 data-[state=open]:bg-neutral-100" data-testid="calendar-channel-filter">
          <Filter className="size-4 text-neutral-500" /><span className="max-sm:sr-only">{t('Channels')}</span>
          {selected.length > 0 && <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-neutral-200 px-1 text-xs font-medium" data-testid="calendar-channel-filter-count">{selected.length}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[70dvh] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto p-2">
        {channels.map(channel => (
          <label key={channel.id} className="flex min-h-9 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm hover:bg-neutral-100" data-testid={`calendar-channel-option-${channel.id}`}>
            <Checkbox checked={selected.includes(channel.id)} onCheckedChange={() => toggle(channel.id)} />
            <NetworkIcon platform={channel.platform} colored className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{channel.displayName || channel.username || networkLabel(channel.platform)}</span>
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The calendar's filter menu (TryPost `PublishFilterMenu`): status, the display time zone, "show posting times" and, on a phone, the No Date panel.
 * On a desktop the status sits in the toolbar; this menu is the one that holds the rest.
 */
export function CalendarFilterMenu({status, onStatus, timezone, timezones, onTimezone, showSlots, onShowSlots, manageSlotsHref, children}: {status: CalendarStatusFilter; onStatus: (status: CalendarStatusFilter) => void; timezone: string; timezones: string[]; onTimezone: (zone: string) => void; showSlots: boolean; onShowSlots: (value: boolean) => void; manageSlotsHref: string | null; children?: ReactNode}) {
  const {t} = useTranslation();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" className="shrink-0 data-[state=open]:bg-neutral-100" aria-label={t('Filter')} data-testid="calendar-menu-trigger"><SlidersHorizontal className="size-4 text-neutral-500" /></Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-1 p-2" data-testid="calendar-menu">
        <div className="md:hidden">
          <p className="px-2 pb-1 text-xs font-medium text-neutral-500">{t('Status')}</p>
          {CALENDAR_STATUSES.map(option => (
            <button key={option} type="button" className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-sm hover:bg-neutral-100" data-testid={`calendar-menu-status-${option}`} aria-pressed={status === option} onClick={() => onStatus(option)}>
              <Check className={`size-4 ${status === option ? '' : 'invisible'}`} />{t(STATUS_LABELS[option])}
            </button>
          ))}
        </div>
        <label className="block px-2 pt-1 text-xs font-medium text-neutral-500" htmlFor="calendar-timezone">{t('Time zone')}</label>
        <select id="calendar-timezone" className="w-full rounded-md border bg-white px-2 py-2 text-sm" value={timezone} data-testid="publish-timezone-select" onChange={event => onTimezone(event.target.value)}>
          {[...new Set([timezone, ...timezones])].map(zone => <option key={zone} value={zone}>{zone}</option>)}
        </select>
        <label className="flex min-h-9 cursor-pointer items-center justify-between gap-3 rounded-lg px-2 text-sm">
          <span className="flex items-center gap-2"><CalendarClock className="size-4 text-neutral-500" />{t('Show posting times')}</span>
          <Switch checked={showSlots} onCheckedChange={onShowSlots} data-testid="calendar-toggle-slots" aria-label={t('Show posting times')} />
        </label>
        {manageSlotsHref && <a href={manageSlotsHref} className="flex min-h-9 items-center rounded-lg px-2 text-sm hover:bg-neutral-100" data-testid="calendar-manage-slots">{t('Manage posting times')}</a>}
        {children}
      </PopoverContent>
    </Popover>
  );
}
