import {timeZones} from '../channelSchedule';

/** The zone the Publish views show times in is kept in the browser, so the next visit opens in it (TryPost `useDisplayTimezone`). */
export const PUBLISH_ZONE_KEY = 'plunk.publish.timezone';

export function readStoredZone(): string | null {
  try {
    const stored = window.localStorage.getItem(PUBLISH_ZONE_KEY);
    return stored && isKnownZone(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function writeStoredZone(zone: string): void {
  try {
    window.localStorage.setItem(PUBLISH_ZONE_KEY, zone);
  } catch {
    // Storage unavailable: the choice lasts until the page is left.
  }
}

export function isKnownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', {timeZone: zone});
    return true;
  } catch {
    return false;
  }
}

/** The zone to show: the one in the address, else the one picked before, else the browser's. */
export const resolveDisplayZone = (fromAddress: string | null | undefined): string => (fromAddress && isKnownZone(fromAddress) ? fromAddress : (readStoredZone() ?? timeZones().browser ?? 'UTC'));
