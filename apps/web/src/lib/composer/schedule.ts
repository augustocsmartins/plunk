import {localTimeToUtc, zoneOffsetMinutes} from '@plunk/shared';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

import {readUserItem, writeUserItem} from './browserStorage';
import type {ComposerAccount, ComposerScheduleMode, QueuePosition} from './types';

/**
 * Schedule of the composer: the zone it shows and takes times in, the mode (queue next, queue top, now, custom) and the
 * default posting action (TryPost `useComposerTimezone` and the schedule part of `PostComposerDialog`).
 */

/** The channels' zone when they all share one, the user's zone when they differ or none is selected. */
export function composerTimezone(accounts: Array<{timezone?: string}>, userTimezone: string): string {
  const zones = [...new Set(accounts.map(account => account.timezone).filter((zone): zone is string => Boolean(zone)))];
  return zones.length === 1 ? zones[0]! : userTimezone;
}

const WALL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;
const pad = (value: number): string => String(value).padStart(2, '0');

/** `2030-01-01T09:00` read in `timeZone`, as a UTC ISO instant. */
export function wallClockToUtc(wallClock: string, timeZone: string): string {
  const match = WALL.exec(wallClock);
  if (!match) return '';
  return new Date(localTimeToUtc(Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5]), timeZone)).toISOString();
}

/** A UTC instant as the `YYYY-MM-DDTHH:mm` wall clock of `timeZone`. */
export function utcToWallClock(instant: string, timeZone: string): string {
  const ms = new Date(instant).getTime();
  if (Number.isNaN(ms)) return '';
  const local = new Date(ms + zoneOffsetMinutes(ms, timeZone) * 60_000);
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`;
}

/** The next whole hour in `timeZone`, as a wall clock. */
export function nextFullHour(timeZone: string, now: Date = new Date()): string {
  const local = utcToWallClock(now.toISOString(), timeZone);
  const hour = new Date(`${local.slice(0, 13)}:00:00.000Z`).getTime() + 3_600_000;
  const next = new Date(hour);
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}T${pad(next.getUTCHours())}:00`;
}

export type DefaultPostAction = 'next' | 'top' | 'now' | 'custom';
export const DEFAULT_POST_ACTIONS: readonly DefaultPostAction[] = ['next', 'top', 'now', 'custom'];
const DEFAULT_ACTION_KEY = 'composer.defaultPostAction';

export const readDefaultPostAction = (userId: string | undefined): DefaultPostAction => {
  const stored = userId ? readUserItem(userId, DEFAULT_ACTION_KEY) : null;
  return DEFAULT_POST_ACTIONS.includes(stored as DefaultPostAction) ? (stored as DefaultPostAction) : 'next';
};

export interface ScheduleOption {
  mode: ComposerScheduleMode;
  title: string;
  description: string;
}

/** The queue is available only when every selected channel has posting times (`queueAvailable`). */
export const queueAvailable = (accounts: ComposerAccount[]): boolean => accounts.length > 0 && accounts.every(account => account.has_posting_schedule);
export const accountsWithoutSlots = (accounts: ComposerAccount[]): ComposerAccount[] => accounts.filter(account => !account.has_posting_schedule);

/** The mode a new composer starts on: the queue (or the default action) once every channel has posting times; else immediate. */
export function startingMode(defaultAction: DefaultPostAction, accounts: ComposerAccount[], chosen: boolean, current: ComposerScheduleMode): ComposerScheduleMode {
  if (accountsWithoutSlots(accounts).length > 0 && (current === 'next' || current === 'top')) return 'custom';
  if (queueAvailable(accounts) && !chosen && (defaultAction === 'next' || defaultAction === 'top')) return defaultAction;
  return current;
}

export interface ComposerScheduleInit {
  accounts: ComposerAccount[];
  userId: string | undefined;
  initialPost?: {schedule_mode?: 'queue' | 'custom' | null; status: string; queue_position?: QueuePosition | null; scheduled_at?: string | null} | null;
  scheduledAt: string;
  setScheduledAt: (wallClock: string) => void;
  userTimezone: string;
}

/** The schedule state of the composer (`useComposerSchedule`). */
export function useComposerSchedule(init: ComposerScheduleInit) {
  const {accounts, userId, initialPost, scheduledAt, setScheduledAt, userTimezone} = init;
  const timezone = composerTimezone(accounts, userTimezone);
  const [defaultAction, setDefaultAction] = useState<DefaultPostAction>(() => readDefaultPostAction(userId));
  const [chosen, setChosen] = useState<boolean>(Boolean(initialPost) || Boolean(scheduledAt));
  const [mode, setMode] = useState<ComposerScheduleMode>(() => {
    // A pending queue request starts on the position it asked for (a scheduled queued post starts on the queue).
    if (initialPost?.schedule_mode === 'queue' && initialPost.status === 'pending_approval') return initialPost.queue_position === 'top' ? 'top' : 'next';
    if (initialPost?.schedule_mode === 'queue' && initialPost.status === 'scheduled') return 'next';
    return scheduledAt ? 'custom' : 'now';
  });
  // The picked moment is an instant: changing the channels (hence the zone) keeps it and shows it in the new zone.
  const instant = useRef<string>(scheduledAt ? wallClockToUtc(scheduledAt, timezone) : '');
  const lastZone = useRef(timezone);

  useEffect(() => {
    if (lastZone.current === timezone) return;
    lastZone.current = timezone;
    if (instant.current) setScheduledAt(utcToWallClock(instant.current, timezone));
  }, [timezone, setScheduledAt]);

  const queueBlocked = accountsWithoutSlots(accounts).length > 0;
  const available = queueAvailable(accounts);
  // Reacts to the channels gaining or losing posting times only, never to the star or a click (TryPost watches `queueAvailable`).
  const latest = useRef({defaultAction, accounts, chosen});
  useEffect(() => {
    latest.current = {defaultAction, accounts, chosen};
  });
  useEffect(() => {
    if (initialPost) return;
    const {defaultAction: action, accounts: current, chosen: picked} = latest.current;
    setMode(mode => startingMode(action, current, picked, mode));
  }, [available, queueBlocked, initialPost]);

  // A default of "custom" opens on the next full hour, as TryPost does.
  const seededCustom = useRef(false);
  useEffect(() => {
    if (seededCustom.current || initialPost || scheduledAt || defaultAction !== 'custom') return;
    seededCustom.current = true;
    setScheduledAt(nextFullHour(timezone));
  }, [defaultAction, initialPost, scheduledAt, timezone, setScheduledAt]);

  const confirmScheduledAt = useCallback(
    (wallClock: string) => {
      instant.current = wallClockToUtc(wallClock, timezone);
      setScheduledAt(wallClock);
      setChosen(true);
      setMode('custom');
    },
    [timezone, setScheduledAt, setChosen, setMode],
  );

  const selectMode = useCallback(
    (next: ComposerScheduleMode): boolean => {
      if ((next === 'next' || next === 'top') && queueBlocked) return false;
      setChosen(true);
      setMode(next);
      return true;
    },
    [queueBlocked, setChosen, setMode],
  );

  /** The star: saves the default posting action without selecting the option; clicking it fast keeps only the last one. */
  const setDefaultPostAction = useCallback(
    (action: DefaultPostAction) => {
      if (!userId) return;
      setDefaultAction(action);
      writeUserItem(userId, DEFAULT_ACTION_KEY, action);
    },
    [userId, setDefaultAction],
  );

  const scheduledInstant = useMemo(() => (scheduledAt ? wallClockToUtc(scheduledAt, timezone) : ''), [scheduledAt, timezone]);

  return {timezone, mode, setMode, chosen, setChosen, selectMode, confirmScheduledAt, defaultAction, setDefaultPostAction, queueBlocked, queueAvailable: available, scheduledInstant, isQueueMode: mode === 'next' || mode === 'top'};
}

/** A saved custom time is a UTC instant; older snapshots hold a wall clock of the composer zone. */
export const restoredInstant = (saved: string, timeZone: string): string => (/(Z|[+-]\d{2}:?\d{2})$/.test(saved) ? saved : wallClockToUtc(saved, timeZone));

/**
 * The schedule a resumed draft goes back to: now, or the queue when every channel still has posting times, or a custom time
 * that is still ahead (a date already in the past falls back to the default mode: null).
 */
export function restoreSchedule(snapshot: {scheduleMode: string | null; scheduledAt: string | null}, queueBlocked: boolean, timeZone: string, now: Date = new Date()): {mode: ComposerScheduleMode; wallClock?: string} | null {
  const mode = snapshot.scheduleMode;
  if (mode === 'now' || ((mode === 'next' || mode === 'top') && !queueBlocked)) return {mode};
  if (mode === 'custom' && snapshot.scheduledAt) {
    const instant = restoredInstant(snapshot.scheduledAt, timeZone);
    if (new Date(instant).getTime() > now.getTime()) return {mode: 'custom', wallClock: utcToWallClock(instant, timeZone)};
  }
  return null;
}
