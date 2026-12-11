import type {IdeaCardDto, IdeaDto, IdeaLabelDto, IdeasPageDto, IdeaStageDto} from '@plunk/types';
import {validateIdeaInput, validateStageName} from '@plunk/shared';
import {render} from '@testing-library/react';
import type {ReactElement} from 'react';
import {useSyncExternalStore} from 'react';
import {SWRConfig} from 'swr';
import {vi} from 'vitest';

/** A router that re-renders its readers when the address changes (what `router.replace` does in the app). */
export const routerState = (() => {
  let query: Record<string, string | string[] | undefined> = {};
  const listeners = new Set<() => void>();
  const replace = vi.fn(async (target: {query?: Record<string, string | string[] | undefined>}) => {
    query = target.query ?? {};
    listeners.forEach(listener => listener());
    return true;
  });
  const push = vi.fn(async () => true);
  let snapshot: unknown = null;
  const read = () => {
    if (!snapshot || (snapshot as {query: unknown}).query !== query) snapshot = {query, pathname: '/create/ideas', asPath: '/create/ideas', isReady: true, replace, push};
    return snapshot;
  };
  return {
    replace,
    push,
    set: (next: Record<string, string | string[] | undefined>) => {
      query = next;
      listeners.forEach(listener => listener());
    },
    get: () => query,
    use: () => useSyncExternalStore(listener => (listeners.add(listener), () => void listeners.delete(listener)), read, read) as never,
  };
})();

export const stage = (id: string, name = id, position = 0): IdeaStageDto => ({id, name, position, ideasCount: 0});
export const label = (id: string, name = id, color = '#FDE68A'): IdeaLabelDto => ({id, name, color});
export const card = (id: string, overrides: Partial<IdeaCardDto> = {}): IdeaCardDto => ({id, title: `Idea ${id}`, excerpt: '', ideaStageId: null, cover: null, mediaCount: 0, imageUrl: null, labels: [], postId: null, emailCampaignId: null, createdAt: '2030-01-01T00:00:00.000Z', ...overrides});

export interface ServerIdea extends IdeaCardDto {
  body: string | null;
  media: Array<Record<string, unknown>>;
}

const BOARD_PAGE = 10;
const GALLERY_PAGE = 25;

/**
 * An in-memory stand-in for the ideas API with its behavior: the board's first page of ten per column, keyset cursors (an offset as text here), stage
 * counts under the label filter, writes that answer what the API answers, a 422 on an empty idea.
 */
export function ideasServer(init: {stages?: IdeaStageDto[]; ideas?: ServerIdea[]; labels?: IdeaLabelDto[]} = {}) {
  const state = {
    stages: [...(init.stages ?? [])],
    ideas: [...(init.ideas ?? [])],
    labels: [...(init.labels ?? [])],
    requests: [] as Array<{method: string; path: string; body?: unknown}>,
    failMoves: false,
    generate: [] as Array<{title: string; body: string} | Error>,
    nextId: 1,
    ideaImage: null as Record<string, unknown> | null,
    pageLoads: 0,
    mediaError: null as null | {field: string; message: string},
  };

  const matchesLabels = (idea: ServerIdea, labels: string[], untagged: boolean) => {
    if (labels.length === 0 && !untagged) return true;
    return (labels.length > 0 && idea.labels.some(entry => labels.includes(entry.id))) || (untagged && idea.labels.length === 0);
  };
  const filtersOf = (params: URLSearchParams) => ({labels: params.getAll('labels[]'), untagged: params.get('untagged') === '1', stages: params.getAll('stages[]'), unassigned: params.get('unassigned') === '1'});
  const column = (key: string, filters: ReturnType<typeof filtersOf>, cursor: number) => {
    const all = state.ideas.filter(idea => (key === 'unassigned' ? idea.ideaStageId === null : idea.ideaStageId === key) && matchesLabels(idea, filters.labels, filters.untagged));
    const data = all.slice(cursor, cursor + BOARD_PAGE).map(({body: _body, media: _media, ...rest}) => rest);
    return {data, nextCursor: cursor + BOARD_PAGE < all.length ? String(cursor + BOARD_PAGE) : null};
  };

  const handler = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    state.requests.push({method, path, body});
    const url = new URL(path, 'http://app.test');
    const rest = url.pathname.replace('/workspaces/studio/create/', '');
    const params = url.searchParams;
    const input = (body ?? {}) as Record<string, unknown>;
    const fail = (message: string, status = 422, errors?: unknown) => Promise.reject(Object.assign(new Error(message), {status, errors}));

    if (method === 'GET' && rest === 'ideas') {
      state.pageLoads += 1;
      const filters = filtersOf(params);
      const view = params.get('view') === 'gallery' ? 'gallery' : 'board';
      const counts = new Map<string | null, number>();
      for (const idea of state.ideas) if (matchesLabels(idea, filters.labels, filters.untagged)) counts.set(idea.ideaStageId, (counts.get(idea.ideaStageId) ?? 0) + 1);
      const data: IdeasPageDto = {
        view,
        stages: state.stages.map(entry => ({...entry, ideasCount: counts.get(entry.id) ?? 0})),
        unassignedCount: counts.get(null) ?? 0,
        hasData: state.ideas.length > 0,
        labels: state.labels,
        filters: {stages: filters.stages, labels: filters.labels, untagged: filters.untagged, unassigned: filters.unassigned},
      };
      if (view === 'board') data.columns = Object.fromEntries(['unassigned', ...state.stages.map(entry => entry.id)].map(key => [key, column(key, filters, 0)]));
      else {
        const all = state.ideas
          .filter(idea => matchesLabels(idea, filters.labels, filters.untagged))
          .filter(idea => (filters.stages.length === 0 && !filters.unassigned) || (idea.ideaStageId !== null && filters.stages.includes(idea.ideaStageId)) || (filters.unassigned && idea.ideaStageId === null))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const start = Number(params.get('cursor') ?? 0);
        data.ideas = {data: all.slice(start, start + GALLERY_PAGE).map(({body: _body, media: _media, ...entry}) => entry), nextCursor: start + GALLERY_PAGE < all.length ? String(start + GALLERY_PAGE) : null};
      }
      return {success: true, data};
    }
    if (method === 'GET' && rest.startsWith('idea-columns/')) {
      const key = rest.slice('idea-columns/'.length);
      return {success: true, data: column(key, filtersOf(params), Number(params.get('cursor') ?? 0))};
    }
    const ideaMatch = rest.match(/^ideas\/([^/]+)(?:\/(duplicate|move|link|image))?$/);
    if (method === 'GET' && ideaMatch) {
      const idea = state.ideas.find(entry => entry.id === ideaMatch[1]);
      if (!idea) return fail('Idea not found', 404);
      const full: IdeaDto = {id: idea.id, title: idea.title, body: idea.body, ideaStageId: idea.ideaStageId, media: idea.media, imageUrl: idea.imageUrl, labelIds: idea.labels.map(entry => entry.id), labels: idea.labels, postId: idea.postId, emailCampaignId: idea.emailCampaignId, createdAt: idea.createdAt, updatedAt: idea.createdAt};
      return {success: true, data: full};
    }
    if (method === 'POST' && rest === 'ideas/generate') {
      const next = state.generate.shift();
      if (next instanceof Error) return Promise.reject(next);
      return {success: true, data: next ?? {title: 'Generated title', body: 'Generated body'}};
    }
    if (method === 'POST' && rest === 'ideas') {
      const checked = validateIdeaInput(input);
      if (!checked.ok) return fail('Add a title, some text or media to save this idea.', 422, checked.errors.map(error => ({field: error.field, message: 'Add a title, some text or media to save this idea.'})));
      if (state.mediaError) return fail(state.mediaError.message, 422, [state.mediaError]);
      const id = `new-${state.nextId++}`;
      const labels = state.labels.filter(entry => ((input.label_ids as string[]) ?? []).includes(entry.id));
      const idea: ServerIdea = {...card(id, {title: (input.title as string) ?? null, ideaStageId: (input.idea_stage_id as string) ?? null, labels, createdAt: new Date().toISOString()}), body: (input.body as string) ?? null, media: ((input.media_ids as string[]) ?? []).map(entry => ({id: entry, url: `https://m.test/${entry}`}))};
      state.ideas.push(idea);
      return {success: true, data: {id}};
    }
    if (method === 'PUT' && ideaMatch && !ideaMatch[2]) {
      const idea = state.ideas.find(entry => entry.id === ideaMatch[1]);
      if (!idea) return fail('Idea not found', 404);
      if (state.mediaError) return fail(state.mediaError.message, 422, [state.mediaError]);
      if ('title' in input) idea.title = input.title as string | null;
      if ('body' in input) idea.body = input.body as string | null;
      if ('idea_stage_id' in input && input.idea_stage_id !== idea.ideaStageId) {
        idea.ideaStageId = input.idea_stage_id as string | null;
        state.ideas = [...state.ideas.filter(entry => entry.id !== idea.id), idea];
      }
      if ('label_ids' in input) idea.labels = state.labels.filter(entry => (input.label_ids as string[]).includes(entry.id));
      if ('media_ids' in input) idea.media = (input.media_ids as string[]).map(entry => ({id: entry, url: `https://m.test/${entry}`}));
      if ('image_url' in input) idea.imageUrl = input.image_url as string | null;
      return {success: true, data: {id: idea.id}};
    }
    if (method === 'DELETE' && rest === 'ideas') {
      const ids = (input.idea_ids as string[]) ?? [];
      const before = state.ideas.length;
      state.ideas = state.ideas.filter(entry => !ids.includes(entry.id));
      return {success: true, data: {deleted: before - state.ideas.length}};
    }
    if (method === 'DELETE' && ideaMatch) {
      state.ideas = state.ideas.filter(entry => entry.id !== ideaMatch[1]);
      return {};
    }
    if (method === 'POST' && ideaMatch?.[2] === 'image') return {success: true, data: state.ideaImage};
    if (method === 'POST' && ideaMatch?.[2] === 'duplicate') {
      const idea = state.ideas.find(entry => entry.id === ideaMatch[1])!;
      state.ideas.splice(state.ideas.indexOf(idea) + 1, 0, {...idea, id: `copy-${state.nextId++}`});
      return {success: true, data: {}};
    }
    if (method === 'PUT' && ideaMatch?.[2] === 'move') {
      if (state.failMoves) return fail('boom', 500);
      const idea = state.ideas.find(entry => entry.id === ideaMatch[1])!;
      state.ideas = state.ideas.filter(entry => entry.id !== idea.id);
      idea.ideaStageId = (input.idea_stage_id as string | null) ?? null;
      const anchor = input.after_idea_id ? state.ideas.findIndex(entry => entry.id === input.after_idea_id) : -1;
      const firstOfColumn = state.ideas.findIndex(entry => entry.ideaStageId === idea.ideaStageId);
      state.ideas.splice(input.after_idea_id ? anchor + 1 : firstOfColumn === -1 ? state.ideas.length : firstOfColumn, 0, idea);
      return {};
    }
    if (method === 'POST' && rest === 'idea-stages') {
      const checked = validateStageName(input);
      if (!checked.ok) return fail('This field is required.');
      const created = stage(`stage-${state.nextId++}`, checked.value.name, state.stages.length);
      state.stages.push(created);
      return {success: true, data: created};
    }
    if (method === 'PUT' && rest === 'idea-stages/order') {
      const ids = input.stage_ids as string[];
      state.stages = ids.map((id, position) => ({...state.stages.find(entry => entry.id === id)!, position}));
      return {};
    }
    const stageMatch = rest.match(/^idea-stages\/([^/]+)$/);
    if (method === 'PUT' && stageMatch) {
      state.stages = state.stages.map(entry => (entry.id === stageMatch[1] ? {...entry, name: String(input.name)} : entry));
      return {success: true, data: {}};
    }
    if (method === 'DELETE' && stageMatch) {
      state.stages = state.stages.filter(entry => entry.id !== stageMatch[1]);
      state.ideas = state.ideas.map(entry => (entry.ideaStageId === stageMatch[1] ? {...entry, ideaStageId: null} : entry));
      return {};
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  };

  return {state, handler};
}

export const idea = (id: string, overrides: Partial<ServerIdea> = {}): ServerIdea => ({...card(id), body: null, media: [], ...overrides});

export function swrWrapper(fetcher: (path: string) => Promise<unknown>) {
  return function Wrapper({children}: {children: React.ReactNode}) {
    return <SWRConfig value={{provider: () => new Map(), fetcher, shouldRetryOnError: false, dedupingInterval: 0}}>{children}</SWRConfig>;
  };
}

export const renderWithSwr = (ui: ReactElement, fetcher: (path: string) => Promise<unknown>) => render(ui, {wrapper: swrWrapper(fetcher)});
