import type {CalendarCard, CalendarSlot} from '@plunk/types';
import {ChevronDown, Plus} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';

import {type CalendarItem, calendarItems} from '../../../lib/calendar/cards';
import {dayNumber, formatHourLabel, weekdayName} from '../../../lib/calendar/dates';
import {calendarTargetKey, DRAFT_DAY_CLOCK, wallClockIn, wallClockToUtc} from '../../../lib/calendar/drop';
import {useTranslation} from '../../../lib/i18n';
import {CalendarCampaignChip, CalendarPostChip, CalendarSlotChip} from './CalendarChips';
import {useCalendarDragState, useCalendarEnv, useDropTarget} from './CalendarContext';

const ROW_HEIGHT = 106;
const HOURS = Array.from({length: 24}, (_, hour) => hour);
const MAX_CHIPS = 3;
const pad = (hour: number): string => String(hour).padStart(2, '0');

type Posts = Record<string, CalendarCard[]>;
type Slots = Record<string, CalendarSlot[]>;

function Item({item, compact, className}: {item: CalendarItem; compact: boolean; className: string}) {
  const env = useCalendarEnv();
  if (item.card?.type === 'post') return <CalendarPostChip post={item.card} compact={compact} className={className} />;
  if (item.card?.type === 'campaign') return <CalendarCampaignChip campaign={item.card} compact={compact} className={className} />;
  if (item.slot) return <CalendarSlotChip slot={item.slot} channel={env.channels[item.slot.channelId] ?? null} compact={compact} className={className} />;
  return null;
}

function HourCell({dayKey, hour, column, items, past, stacked, expanded, onExpand, iconOnly}: {dayKey: string; hour: number; column: number; items: CalendarItem[]; past: boolean; stacked: boolean; expanded: boolean; onExpand: () => void; iconOnly: boolean}) {
  const {t} = useTranslation();
  const env = useCalendarEnv();
  const {overTarget, draggingPostId} = useCalendarDragState();
  const start = wallClockToUtc(dayKey, `${pad(hour)}:00:00`, env.timezone);
  // The hour a daylight saving change skips has no start of its own: it is no drop target and offers no new post.
  const exists = wallClockIn(start, env.timezone).hour === hour;
  const target = exists ? ({kind: 'hour', at: new Date(start).toISOString().replace('.000Z', 'Z')} as const) : null;
  const ref = useDropTarget<HTMLDivElement>(target);
  const over = target !== null && overTarget === calendarTargetKey(target);
  const visible = items.length > MAX_CHIPS && !expanded ? items.slice(0, MAX_CHIPS - 1) : items;
  const chipClass = iconOnly ? '' : stacked ? 'w-full shrink-0' : 'flex-1';
  return (
    <div
      ref={ref}
      className={`group relative flex items-start justify-between gap-1 px-1 py-2 md:px-3 ${past ? 'bg-neutral-100' : ''} ${over ? 'bg-primary/15' : ''} ${hour > 0 && (column > 0 || hour % 2 === 1) ? 'border-t' : ''} ${column > 0 ? 'border-l' : ''}`}
      style={{height: `${ROW_HEIGHT}px`}}
      data-drop-over={over || undefined}
      data-testid={`calendar-slot-${dayKey}-${pad(hour)}`}
    >
      {column === 0 && hour > 0 && hour % 2 === 0 && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex h-px items-center" aria-hidden="true">
          <span className="whitespace-nowrap px-2 text-xs font-medium leading-[15px] text-neutral-500 max-sm:px-1">{formatHourLabel(hour, env.locale)}</span>
          <span className="h-px flex-1 bg-neutral-200" />
        </div>
      )}
      <div className={`flex min-w-0 flex-1 ${stacked ? `flex-col gap-0.5 ${expanded ? 'max-h-full overflow-y-auto overscroll-contain' : ''}` : 'flex-nowrap'}`}>
        {visible.map(item => <Item key={item.key} item={item} compact={iconOnly} className={`${chipClass} ${over && !(item.card?.type === 'post' && item.card.id === draggingPostId) ? 'opacity-50' : ''}`} />)}
        {!expanded && items.length > MAX_CHIPS && (
          <button type="button" className="flex h-7 w-full shrink-0 items-center rounded-lg px-1.5 text-xs font-medium text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900" data-testid={`calendar-more-${dayKey}-${pad(hour)}`} onClick={onExpand}>
            +{items.length - MAX_CHIPS + 1}
          </button>
        )}
      </div>
      {env.canCreatePost && target && !past && !draggingPostId && (
        <button type="button" aria-label={t('New Post')} className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-dashed text-neutral-500 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-neutral-100 focus-visible:opacity-100 max-md:hidden [@media(hover:none)]:opacity-100" data-testid={`calendar-add-${dayKey}-${pad(hour)}`} onClick={() => env.onCompose(target.at)}>
          <Plus className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/**
 * The days and week views (TryPost `CalendarTimeGrid`): a column per day, a row per hour (106 px), posts and posting times in their hour,
 * stacked as compact rows when they share it and "+N" to expand an hour in place; past hours are shaded; it opens scrolled to the current hour.
 */
export function CalendarTimeGrid({days, posts, slots}: {days: string[]; posts: Posts; slots: Slots}) {
  const env = useCalendarEnv();
  const scroller = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const today = wallClockIn(env.now, env.timezone);
  const iconOnly = !env.isDesktop && days.length === 7;
  const columns = useMemo(
    () =>
      days.map(key => {
        const byHour = new Map<number, CalendarItem[]>();
        for (const item of calendarItems(posts[key] ?? [], slots[key] ?? [])) {
          const hour = wallClockIn(item.at, env.timezone).hour;
          byHour.set(hour, [...(byHour.get(hour) ?? []), item]);
        }
        return {key, byHour, isToday: key === today.date};
      }),
    [days, posts, slots, env.timezone, today.date],
  );

  // A new first day closes what was expanded (adjusted while rendering, not in an effect).
  const [firstDay, setFirstDay] = useState(days[0]);
  if (firstDay !== days[0]) {
    setFirstDay(days[0]);
    setExpanded([]);
  }

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = today.hour * ROW_HEIGHT;
  }, [days[0]]); // eslint-disable-line react-hooks/exhaustive-deps

  const template = {gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`};
  return (
    <div ref={scroller} className="flex-1 overflow-y-auto overscroll-contain" data-calendar-scroller data-testid="calendar-time-grid">
      <div className="sticky top-0 z-20 grid border-b bg-white" style={template}>
        {columns.map((column, index) => (
          <div key={column.key} className={`-mb-px flex flex-col items-center justify-center border-b p-1.5 text-sm font-medium capitalize md:flex-row md:gap-3 md:p-2.5 ${index > 0 ? 'border-l' : ''} ${column.isToday ? 'border-b-primary text-primary' : 'border-b-transparent text-neutral-500'}`} data-testid={`calendar-column-${column.key}`}>
            <span>{weekdayName(column.key, env.locale, env.isDesktop ? 'long' : 'short')}</span>
            <span>{dayNumber(column.key)}</span>
          </div>
        ))}
      </div>
      <div className="grid" style={template}>
        {columns.map((column, index) => (
          <div key={column.key} className="relative">
            {HOURS.map(hour => {
              const items = column.byHour.get(hour) ?? [];
              const id = `${column.key}-${hour}`;
              const start = wallClockToUtc(column.key, `${pad(hour)}:00:00`, env.timezone);
              return <HourCell key={hour} dayKey={column.key} hour={hour} column={index} items={items} past={start < env.now.getTime()} stacked={items.length > 1} expanded={expanded.includes(id)} onExpand={() => setExpanded(current => [...current, id])} iconOnly={iconOnly} />;
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

function DayCell({dayKey, index, month, items, expanded, onToggle}: {dayKey: string; index: number; month: string; items: CalendarItem[]; expanded: boolean; onToggle: () => void}) {
  const {t} = useTranslation();
  const env = useCalendarEnv();
  const {overTarget, draggingPostId} = useCalendarDragState();
  const target = {kind: 'day', dayKey} as const;
  const ref = useDropTarget<HTMLDivElement>(target);
  const over = overTarget === calendarTargetKey(target);
  const todayKey = wallClockIn(env.now, env.timezone).date;
  const isToday = dayKey === todayKey;
  const past = dayKey < todayKey;
  const inMonth = dayKey.slice(0, 7) === month.slice(0, 7);
  const chips = env.isDesktop ? 4 : 3;
  const hidden = items.length - chips;
  const visible = expanded ? items : items.slice(0, chips);
  const moreText = expanded ? t('Show less') : t('+{count} more', {count: hidden});
  return (
    <div ref={ref} className={`group flex min-h-0 min-w-0 flex-col gap-1 p-1 md:p-2 ${index > 0 ? 'border-l' : ''} ${past ? 'bg-neutral-100' : ''} ${over ? 'bg-primary/15' : ''}`} data-drop-over={over || undefined} data-testid={`calendar-day-${dayKey}`}>
      <div className="flex items-center justify-between">
        <span className={`inline-flex size-6 items-center justify-center rounded-full text-sm font-medium ${isToday ? 'bg-primary text-white' : inMonth ? 'text-neutral-500' : 'text-neutral-400'}`}>{dayNumber(dayKey)}</span>
        {env.canCreatePost && !past && !draggingPostId && (
          <button type="button" aria-label={t('New Post')} className="flex size-6 items-center justify-center rounded-md border bg-white text-neutral-500 opacity-0 transition-opacity group-hover:opacity-100 hover:text-neutral-900 focus-visible:opacity-100 max-md:hidden [@media(hover:none)]:opacity-100" data-testid={`calendar-add-${dayKey}`} onClick={() => env.onCompose(new Date(wallClockToUtc(dayKey, DRAFT_DAY_CLOCK, env.timezone)).toISOString().replace('.000Z', 'Z'))}>
            <Plus className="size-3.5" />
          </button>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        <div className={`flex flex-col gap-1 ${expanded ? 'absolute inset-0 overflow-y-auto overscroll-contain' : ''}`} data-testid={`calendar-items-${dayKey}`}>
          {visible.map(item => <Item key={item.key} item={item} compact={!env.isDesktop} className={over && !(item.card?.type === 'post' && item.card.id === draggingPostId) ? 'opacity-50' : ''} />)}
        </div>
      </div>
      {hidden > 0 && (
        <button
          type="button"
          className={`inline-flex shrink-0 items-center gap-1 rounded-md text-xs font-medium hover:bg-neutral-100 ${env.isDesktop ? 'h-6 self-end px-2' : 'h-7 min-w-7 justify-center self-start px-1'}`}
          aria-expanded={expanded}
          aria-label={env.isDesktop ? undefined : moreText}
          data-testid={`calendar-more-${dayKey}`}
          onClick={onToggle}
        >
          {(env.isDesktop || expanded) && <ChevronDown className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />}
          {env.isDesktop ? moreText : !expanded && `+${hidden}`}
        </button>
      )}
    </div>
  );
}

/** The month view (TryPost `CalendarMonthGrid`): a cell per day taking drops that keep the post's clock; four chips a day (three on a phone), the rest behind "+N more". */
export function CalendarMonthGrid({weeks, month, posts, slots}: {weeks: string[][]; month: string; posts: Posts; slots: Slots}) {
  const env = useCalendarEnv();
  const [expanded, setExpanded] = useState<string[]>([]);
  const toggle = (key: string) => setExpanded(current => (current.includes(key) ? current.filter(day => day !== key) : [...current, key]));
  const [shownMonth, setShownMonth] = useState(month);
  if (shownMonth !== month) {
    setShownMonth(month);
    setExpanded([]);
  }
  return (
    <div className="flex flex-1 flex-col overflow-y-auto overscroll-contain" data-calendar-scroller data-testid="calendar-month-grid">
      <div className="sticky top-0 z-10 grid grid-cols-7 border-b bg-white">
        {(weeks[0] ?? []).map((key, index) => <div key={key} className={`p-1.5 text-center text-sm font-medium capitalize text-neutral-500 md:p-2.5 ${index > 0 ? 'border-l' : ''}`}>{weekdayName(key, env.locale, env.isDesktop ? 'long' : 'short')}</div>)}
      </div>
      <div className="flex flex-1 flex-col">
        {weeks.map((week, weekIndex) => (
          <div key={week[0]} className={`grid min-h-40 flex-1 auto-rows-[minmax(0,1fr)] grid-cols-7 md:min-h-[208px] ${weekIndex > 0 ? 'border-t' : ''}`}>
            {week.map((key, index) => <DayCell key={key} dayKey={key} index={index} month={month} items={calendarItems(posts[key] ?? [], slots[key] ?? [])} expanded={expanded.includes(key)} onToggle={() => toggle(key)} />)}
          </div>
        ))}
      </div>
    </div>
  );
}
