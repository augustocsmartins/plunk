/**
 * Next posting slots of a channel schedule, ported from TryPost's `PostingSchedule::{nextSlots, slotsAfter,
 * slotsBetween, hasSlotAt}`. Times are local to the channel time zone; results are UTC instants.
 * A nonexistent local time (spring-forward gap) shifts forward; an ambiguous one (fall-back) takes the first occurrence.
 */
import {type PostingSchedule, slotCount} from './posting-schedule.js';

/** No slot is generated past this instant (the 2037 ceiling TryPost uses for 32-bit timestamps). */
export const MAX_SLOT_INSTANT = Date.UTC(2037, 11, 31, 23, 59, 59);

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', {timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'});
    formatters.set(timeZone, found);
  }
  return found;
}

function localParts(ms: number, timeZone: string): {year: number; month: number; day: number; asUtc: number} {
  const values: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') values[part.type] = Number(part.value);
  }
  return {
    year: values.year!,
    month: values.month!,
    day: values.day!,
    asUtc: Date.UTC(values.year!, values.month! - 1, values.day!, values.hour!, values.minute!, values.second!),
  };
}

/** Offset of the zone from UTC at an instant, in minutes. */
export function zoneOffsetMinutes(ms: number, timeZone: string): number {
  return (localParts(ms, timeZone).asUtc - Math.floor(ms / 1000) * 1000) / 60000;
}

/** The UTC instant of a local wall-clock time in a zone. */
export function localTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const naive = Date.UTC(year, month - 1, day, hour, minute, 0);
  const before = zoneOffsetMinutes(naive - 86_400_000, timeZone);
  const after = zoneOffsetMinutes(naive + 86_400_000, timeZone);
  const valid = [...new Set([before, after])].map(offset => ({offset, instant: naive - offset * 60_000})).filter(({offset, instant}) => zoneOffsetMinutes(instant, timeZone) === offset);
  if (valid.length > 0) return Math.min(...valid.map(entry => entry.instant));
  // In a gap: the wall time does not exist, so it moves forward by the gap using the offset in force before it.
  return naive - before * 60_000;
}

/** The next `count` enabled slots strictly after `after`, as UTC instants. */
export function nextSlots(schedule: PostingSchedule, after: Date, timeZone: string, count: number): Date[] {
  if (count <= 0 || slotCount(schedule) === 0) return [];
  const afterMs = after.getTime();
  const {year, month, day} = localParts(afterMs, timeZone);
  let cursor = Date.UTC(year, month - 1, day);
  const slots: Date[] = [];

  while (slots.length < count) {
    const date = new Date(cursor);
    const entry = schedule.find(item => item.day === date.getUTCDay());
    if (entry?.enabled) {
      const instants = new Set<number>();
      for (const time of entry.times) {
        const [hour, minute] = time.split(':').map(Number) as [number, number];
        instants.add(localTimeToUtc(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute, timeZone));
      }
      for (const instant of [...instants].sort((a, b) => a - b)) {
        if (instant > MAX_SLOT_INSTANT) return slots;
        if (instant > afterMs) {
          slots.push(new Date(instant));
          if (slots.length === count) return slots;
        }
      }
    }
    cursor += 86_400_000;
    if (cursor > MAX_SLOT_INSTANT + 2 * 86_400_000) return slots;
  }
  return slots;
}

export function hasSlotAt(schedule: PostingSchedule, instant: Date, timeZone: string): boolean {
  const slot = nextSlots(schedule, new Date(instant.getTime() - 1000), timeZone, 1)[0];
  return slot !== undefined && slot.getTime() === instant.getTime();
}

/** Every enabled slot strictly after `after`, lazily. */
export function* slotsAfter(schedule: PostingSchedule, after: Date, timeZone: string): Generator<Date> {
  let cursor = after;
  for (;;) {
    const batch = nextSlots(schedule, cursor, timeZone, 64);
    yield* batch;
    if (batch.length < 64) return;
    cursor = batch[batch.length - 1]!;
  }
}

/** Every enabled slot strictly after `after` and at or before `until`. */
export function slotsBetween(schedule: PostingSchedule, after: Date, until: Date, timeZone: string): Date[] {
  const slots: Date[] = [];
  if (until.getTime() <= after.getTime()) return slots;
  for (const slot of slotsAfter(schedule, after, timeZone)) {
    if (slot.getTime() > until.getTime()) break;
    slots.push(slot);
  }
  return slots;
}
