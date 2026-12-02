import type {TranslateFn} from '../i18n';
import {formatTime, formatWeekdayMonthDay} from './dates';
import type {CalendarDragLifecycle} from './dragEngine';
import {type CalendarDropTarget, type DraggablePost, wallClockIn, wallClockToUtc} from './drop';

/** What the live region says during and after a drag (TryPost `useCalendarAnnouncer`). */
export interface CalendarAnnouncer {
  describeInstant: (at: string, target: CalendarDropTarget, previousAt: string | null) => string;
  hooks: Required<Pick<CalendarDragLifecycle, 'onDragStart' | 'onOver' | 'onCancel'>> & {onConfirmed: (post: AnnouncedPost, target: CalendarDropTarget, scheduledAt: string | null) => void; onRejected: (post: AnnouncedPost) => void};
  getMessage: () => string;
  subscribe: (listener: () => void) => () => void;
}

export interface AnnouncedPost extends DraggablePost {
  channelLabel: string;
}

export function createAnnouncer(options: {timezone: () => string; locale: string; t: TranslateFn}): CalendarAnnouncer {
  const {t, locale} = options;
  let message = '';
  const listeners = new Set<() => void>();
  const announce = (next: string): void => {
    message = next;
    listeners.forEach(listener => listener());
  };

  const describeAt = (at: string, dateOnly: boolean): string => {
    const zone = options.timezone();
    const day = formatWeekdayMonthDay(at, zone, locale);
    return dateOnly ? day : t('{date} at {time}', {date: day, time: formatTime(at, zone, locale)});
  };
  const clockOf = (at: string): string => wallClockIn(at, options.timezone()).clock.slice(0, 5);

  /**
   * A day drop keeps the post's clock time, so it names the date only, unless the time changed too (today after that time moves it to a
   * few minutes from now) or was never the user's (an undated draft lands at nine), which the user has to hear.
   */
  const describeInstant = (at: string, target: CalendarDropTarget, previousAt: string | null): string => describeAt(at, target.kind === 'day' && previousAt !== null && clockOf(previousAt) === clockOf(at));

  const describeTarget = (target: CalendarDropTarget): string => {
    switch (target.kind) {
      case 'undated':
        return t('No Date');
      case 'day':
        return describeAt(new Date(wallClockToUtc(target.dayKey, '00:00:00', options.timezone())).toISOString(), true);
      default:
        return describeAt(target.at, false);
    }
  };

  return {
    describeInstant,
    getMessage: () => message,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    hooks: {
      onDragStart: () => announce(''),
      onOver: (post, target, accepts) => {
        if (!target || !accepts) return;
        const channel = (post as AnnouncedPost).channelLabel ?? '';
        announce(post.scheduledAt ? t('item scheduled for {from} is over {target}.', {from: describeAt(post.scheduledAt, false), target: describeTarget(target)}) : t('No Date draft for {channel} is over {target}.', {channel, target: describeTarget(target)}));
      },
      onConfirmed: (post, target, scheduledAt) => {
        if (scheduledAt === null) {
          announce(t('item scheduled for {from} was dropped on No Date.', {from: describeAt(post.scheduledAt ?? '', false)}));
          return;
        }
        const to = describeInstant(scheduledAt, target, post.scheduledAt);
        announce(post.scheduledAt ? t('item scheduled for {from} was rescheduled to {to}.', {from: describeAt(post.scheduledAt, false), to}) : t('No Date draft for {channel} was scheduled for {to}.', {channel: post.channelLabel, to}));
      },
      onRejected: () => announce(t('Item was dropped back in its original position.')),
      onCancel: () => announce(t('Item was dropped back in its original position.')),
    },
  };
}
