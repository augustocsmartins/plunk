import type {PostTemplateDto, TemplatesPageDto, TemplateVisibility} from '@plunk/types';
import type {ZodType} from 'zod';

import {network} from '../network';

/** The calls of the Templates page (`controllers/PostTemplates.ts`). */

export type TemplateView = 'discover' | 'team' | 'personal';

export interface TemplateFilters {
  search: string;
  types: string[];
  audiences: string[];
  formats: string[];
  goals: string[];
}

export const NO_TEMPLATE_FILTERS: TemplateFilters = {search: '', types: [], audiences: [], formats: [], goals: []};

const base = (workspaceId: string): string => `/workspaces/${encodeURIComponent(workspaceId)}`;

/** The query of the page (`view`, `search`, `types[]` ...): also what the address of the page carries. */
export function templatesQuery(view: TemplateView, filters: TemplateFilters, extra: Record<string, string> = {}): URLSearchParams {
  const query = new URLSearchParams();
  if (view !== 'discover') query.set('view', view);
  if (filters.search.trim() !== '') query.set('search', filters.search.trim());
  for (const key of ['types', 'audiences', 'formats', 'goals'] as const) filters[key].forEach(value => query.append(`${key}[]`, value));
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  return query;
}

export const templatesKey = (workspaceId: string, view: TemplateView, filters: TemplateFilters): string => `${base(workspaceId)}/create/templates?${templatesQuery(view, filters).toString()}`;

export async function fetchTemplatesPage(workspaceId: string, view: TemplateView, filters: TemplateFilters, cursor: string): Promise<TemplatesPageDto> {
  return (await network.fetch<{success: true; data: TemplatesPageDto}>('GET', `${base(workspaceId)}/create/templates?${templatesQuery(view, filters, {cursor, counts: '0'}).toString()}`)).data;
}

export interface TemplateForm {
  emoji: string | null;
  title: string;
  description: string | null;
  body: string;
  visibility: TemplateVisibility;
}

const send = async <T,>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> => (await network.fetch<{success: true; data: T}, ZodType<unknown>>(method, path, body as never)).data;

export const createTemplate = (workspaceId: string, form: TemplateForm) => send<PostTemplateDto>('POST', `${base(workspaceId)}/post-templates`, form);
export const updateTemplate = (workspaceId: string, id: string, form: Partial<TemplateForm>) => send<PostTemplateDto>('PUT', `${base(workspaceId)}/post-templates/${encodeURIComponent(id)}`, form);
export const deleteTemplate = (workspaceId: string, id: string) => send<void>('DELETE', `${base(workspaceId)}/post-templates/${encodeURIComponent(id)}`);
export const duplicateTemplate = (workspaceId: string, id: string, visibility: TemplateVisibility, locale: string) => send<PostTemplateDto>('POST', `${base(workspaceId)}/post-templates/${encodeURIComponent(id)}/duplicate`, {visibility, locale});
export const duplicateLibraryTemplate = (workspaceId: string, key: string, visibility: TemplateVisibility, locale: string) =>
  send<PostTemplateDto>('POST', `${base(workspaceId)}/post-templates/library/${encodeURIComponent(key)}/duplicate`, {visibility, locale});

/** The emoji a person picked last, kept in this browser (TryPost "a picked emoji is kept among the user's recents"). */
const RECENTS_KEY = 'plunk.templates.recentEmojis';
export const MAX_RECENT_EMOJIS = 12;
export function readRecentEmojis(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(RECENTS_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string').slice(0, MAX_RECENT_EMOJIS) : [];
  } catch {
    return [];
  }
}
export function rememberEmoji(emoji: string): string[] {
  const next = [emoji, ...readRecentEmojis().filter(value => value !== emoji)].slice(0, MAX_RECENT_EMOJIS);
  try {
    window.localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable: the pick still applies to this template.
  }
  return next;
}
