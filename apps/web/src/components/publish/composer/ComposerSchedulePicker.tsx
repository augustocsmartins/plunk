import type {PostingDay} from '@plunk/types';
import {Button, Input} from '@plunk/ui';
import {ArrowLeft} from 'lucide-react';
import {useEffect, useMemo, useState} from 'react';

import {nextFullHour, utcToWallClock, wallClockToUtc} from '../../../lib/composer/schedule';
import {useTranslation} from '../../../lib/i18n';

const pad = (value: number): string => String(value).padStart(2, '0');

/** Reads a typed time: `9`, `930`, `17:15` or `5:15 pm` become `HH:mm`; anything else is null. */
export function parseTypedTime(text: string): string | null {
  const match = text.trim().toLowerCase().replace(/\s+/g, '').match(/^(\d{1,2})(?::?(\d{2}))?(?:([ap])\.?m?\.?)?$/);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const meridiem = match[3];
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === 'p' ? 12 : 0);
  } else if (hour > 23) {
    return null;
  }
  return `${pad(hour)}:${pad(minute)}`;
}

/** The time a day of the posting schedule offers, in the channel's zone. */
export const slotTimesFor = (schedule: PostingDay[] | null | undefined, day: string): string[] => {
  const weekday = new Date(`${day}T12:00:00.000Z`).getUTCDay();
  const entry = schedule?.find(candidate => candidate.day === weekday);
  return entry?.enabled ? entry.times : [];
};

export interface SchedulePickerProps {
  /** `YYYY-MM-DDTHH:mm` in `timezone`, or empty. */
  value: string;
  timezone: string;
  /** Only a single channel offers its posting times. */
  postingSchedule?: PostingDay[] | null;
  channelId?: string | null;
  /** An instant that never counts as taken (the post being edited). */
  ignoredInstant?: string;
  /** The instants already taken on the channel between two UTC instants. */
  fetchTakenSlots?: (channelId: string, from: string, to: string) => Promise<string[]>;
  now?: () => Date;
  onBack: () => void;
  onConfirm: (wallClock: string) => void;
}

/** The "set date and time" panel of the schedule menu: a day, a time typed or picked from the channel's posting times, shown in the channel's zone. */
export function ComposerSchedulePicker({value, timezone, postingSchedule, channelId, ignoredInstant, fetchTakenSlots, now = () => new Date(), onBack, onConfirm}: SchedulePickerProps) {
  const {t} = useTranslation();
  const initial = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) ? value : nextFullHour(timezone, now());
  const [day, setDay] = useState(initial.slice(0, 10));
  const [time, setTime] = useState(initial.slice(11, 16));
  const [text, setText] = useState(initial.slice(11, 16));
  const [taken, setTaken] = useState<Record<string, string[]>>({});

  const slots = useMemo(() => (channelId ? slotTimesFor(postingSchedule, day) : []), [channelId, postingSchedule, day]);
  const key = `${channelId}|${day}`;
  useEffect(() => {
    if (!channelId || slots.length === 0 || !fetchTakenSlots || taken[key]) return;
    const from = wallClockToUtc(`${day}T00:00`, timezone);
    const to = new Date(new Date(from).getTime() + 24 * 3_600_000).toISOString();
    let cancelled = false;
    fetchTakenSlots(channelId, from, to).then(list => !cancelled && setTaken(current => ({...current, [key]: list})), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [channelId, slots.length, fetchTakenSlots, key, day, timezone, taken]);

  const takenInstants = new Set((taken[key] ?? []).filter(at => !ignoredInstant || new Date(at).getTime() !== new Date(ignoredInstant).getTime()).map(at => new Date(at).getTime()));
  const instantOf = (clock: string) => new Date(wallClockToUtc(`${day}T${clock}`, timezone)).getTime();
  const isPast = (clock: string) => instantOf(clock) <= now().getTime();
  const unavailable = (clock: string) => isPast(clock) || takenInstants.has(instantOf(clock));
  const loading = Boolean(channelId) && slots.length > 0 && !taken[key];
  const today = utcToWallClock(now().toISOString(), timezone).slice(0, 10);

  const pickTime = (clock: string) => {
    setTime(clock);
    setText(clock);
  };

  return (
    <div className="space-y-3 p-3" data-testid="composer-schedule-picker">
      <div className="flex items-center justify-between">
        <Button type="button" variant="ghost" size="sm" data-testid="composer-schedule-picker-back" aria-label={t('Back')} onClick={onBack}>
          <ArrowLeft className="size-4" />
        </Button>
        <span className="text-xs text-neutral-500" data-testid="composer-schedule-timezone">{timezone.replaceAll('_', ' ')}</span>
      </div>
      <Input type="date" value={day} min={today} data-testid="composer-schedule-date" onChange={event => event.target.value && setDay(event.target.value)} />
      <div className="space-y-1">
        <label className="text-sm font-medium" htmlFor="composer-schedule-time">{t('Select Time')}</label>
        <Input
          id="composer-schedule-time"
          data-testid="composer-schedule-time"
          value={text}
          inputMode="text"
          onChange={event => {
            setText(event.target.value);
            const parsed = parseTypedTime(event.target.value);
            if (parsed) setTime(parsed);
          }}
          onBlur={() => setText(time)}
        />
      </div>
      {slots.length > 0 && (
        <div className="flex flex-wrap gap-1.5" data-testid="composer-schedule-slots" aria-busy={loading}>
          {slots.map(slot => (
            <button
              key={slot}
              type="button"
              disabled={loading || unavailable(slot)}
              aria-pressed={time === slot}
              data-testid={`composer-schedule-slot-${slot}`}
              onClick={() => pickTime(slot)}
              className={`rounded-md border px-2 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-40 ${time === slot ? 'border-primary bg-primary/10' : ''}`}
            >
              {slot}
            </button>
          ))}
        </div>
      )}
      {isPast(time) && <p role="alert" data-testid="composer-schedule-past" className="text-sm text-red-600">{t('Pick a future date and time.')}</p>}
      <Button type="button" className="w-full" data-testid="composer-schedule-done" disabled={isPast(time)} onClick={() => onConfirm(`${day}T${time}`)}>
        {t('Done')}
      </Button>
    </div>
  );
}
