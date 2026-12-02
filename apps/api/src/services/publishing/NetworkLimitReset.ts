/**
 * When a network says a limit lifts (TryPost `NetworkLimitReset`): the latest future instant among the reset headers, the
 * body's `retry_after` fields and Meta's `estimated_time_to_regain_access` (minutes). A number of 1,000,000,000 or more is
 * an epoch, a smaller one a count of seconds.
 */
const EPOCH_THRESHOLD = 1_000_000_000;
const RESET_HEADERS = ['retry-after', 'x-rate-limit-reset', 'x-user-limit-24hour-reset', 'x-app-limit-24hour-reset', 'ratelimit-reset', 'x-ratelimit-reset'];

interface LimitResponse {
  header(name: string): string;
  json(): unknown;
}

const secondsFromNow = (seconds: unknown, now: number): number | null => {
  const value = typeof seconds === 'string' && seconds.trim() !== '' ? Number(seconds) : seconds;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? now + Math.ceil(value) * 1000 : null;
};

function parseHeader(raw: string, now: number): number | null {
  const value = raw.trim();
  if (value === '') return null;
  if (!Number.isNaN(Number(value))) return Number(value) >= EPOCH_THRESHOLD ? Math.trunc(Number(value)) * 1000 : secondsFromNow(value, now);
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function metaRegainAccess(header: string, now: number): number | null {
  let usage: unknown;
  try {
    usage = JSON.parse(header);
  } catch {
    return null;
  }
  if (usage === null || typeof usage !== 'object') return null;
  const minutes: number[] = [];
  for (const accounts of Object.values(usage as Record<string, unknown>)) {
    for (const entry of Array.isArray(accounts) ? accounts : []) {
      const value = (entry as Record<string, unknown> | null)?.estimated_time_to_regain_access;
      if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value)))) minutes.push(Number(value));
    }
  }
  return minutes.length === 0 ? null : secondsFromNow(Math.max(...minutes) * 60, now);
}

export function networkLimitReset(response: LimitResponse, now = Date.now()): Date | null {
  const body = ((): Record<string, unknown> => {
    try {
      const parsed = response.json();
      return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  })();
  const parameters = body.parameters !== null && typeof body.parameters === 'object' ? (body.parameters as Record<string, unknown>) : {};
  const candidates = [
    ...RESET_HEADERS.map(name => parseHeader(response.header(name), now)),
    secondsFromNow(response.header('x-ratelimit-reset-after'), now),
    secondsFromNow(body.retry_after, now),
    secondsFromNow(parameters.retry_after, now),
    metaRegainAccess(response.header('x-business-use-case-usage'), now),
  ].filter((instant): instant is number => instant !== null && instant > now);
  return candidates.length === 0 ? null : new Date(Math.max(...candidates));
}
