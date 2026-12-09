/** Helpers every collector shares: reading a Graph-style answer, dates and the permission subject of an account. */
import {AnalyticsCollectionError, metaFailure} from '../AnalyticsErrors.js';
import type {CollectorAccount} from '../CollectorRegistry.js';
import type {GraphResponse} from '../../publishing/GraphResponse.js';
import type {PermissionSubject} from '../../social/ChannelPermissions.js';

export const subjectOf = (account: CollectorAccount): PermissionSubject => ({platform: account.platform.toUpperCase(), metaLogin: account.metaLogin ?? null, scopes: account.scopes.length === 0 ? null : [...account.scopes]});

export const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : typeof value === 'number' ? String(value) : null);

/** `2026-01-01T10:00:00+0000` (Meta) and ISO strings alike; null for anything unparseable. */
export function parseTime(value: unknown): Date | null {
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value < 1e12 ? value * 1000 : value);
  if (typeof value !== 'string' || value.trim() === '') return null;
  const normalized = value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const time = Date.parse(normalized);
  return Number.isNaN(time) ? null : new Date(time);
}

export const day = (date: Date): string => date.toISOString().slice(0, 10);

/** The body of a successful answer, or the failure the category map says (Meta rules). */
export function metaBody(response: GraphResponse, label?: string): Record<string, unknown> {
  if (response.failed) throw metaFailure(response, label);
  const body = response.json();
  if (body === null || Array.isArray(body)) throw new AnalyticsCollectionError('malformed', `${label ?? 'Meta'} answered an unreadable body`);
  return body;
}

/** The cursor of the next page of a Graph list (`paging.cursors.after` when `paging.next` is present). */
export function graphNextCursor(body: Record<string, unknown>): string | null {
  const paging = record(body.paging);
  if (!paging.next) return null;
  return text(record(paging.cursors).after);
}

/** Insight values keyed by metric name: `total_value.value` or `values.0.value`; an object value (by reaction) sums its numbers. */
export function insightValues(body: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of list(body.data)) {
    const row = record(item);
    const name = text(row.name);
    if (!name) continue;
    const raw = record(row.total_value).value ?? record(list(row.values)[0]).value;
    if (typeof raw === 'number') out[name] = raw;
    else if (raw !== null && typeof raw === 'object') {
      const numbers = Object.values(raw as Record<string, unknown>).filter((v): v is number => typeof v === 'number');
      if (numbers.length > 0) out[name] = numbers.reduce((sum, v) => sum + v, 0);
    } else if (typeof raw === 'string' && raw.trim() !== '' && !Number.isNaN(Number(raw))) out[name] = Number(raw);
  }
  return out;
}
