import type {LabelDto, LibraryPageDto, SignatureDto} from '@plunk/types';
import {validateLabelInput, validateSignatureInput} from '@plunk/shared';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {vi} from 'vitest';

/** What Radix (Popover, Dropdown, Tooltip, Dialog) reads from the browser and jsdom lacks. */
export function installDomShims() {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
}

export const PAGE_SIZE = 25;

type Row = (LabelDto | SignatureDto) & {id: string; name: string};

/**
 * An in-memory stand-in for `GET|POST|PUT|DELETE /workspaces/:id/labels|signatures` with the API's behavior: newest first, a keyset page of 25,
 * `hasData` independent of the search, the shared rules on write, a 422 when they refuse.
 */
export function libraryServer(resource: 'labels' | 'signatures', initial: Row[]) {
  const state = {rows: [...initial], requests: [] as Array<{method: string; path: string; body?: unknown}>, nextId: 1};
  const base = `/workspaces/studio/${resource}`;

  const handler = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    state.requests.push({method, path, body});
    const url = new URL(path, 'http://app.test');
    const id = url.pathname.slice(base.length + 1) || null;
    if (!url.pathname.startsWith(base)) throw new Error(`Unexpected request: ${method} ${path}`);
    if (method === 'GET') {
      const search = (url.searchParams.get('search') ?? '').toLowerCase();
      const cursor = Number(url.searchParams.get('cursor') ?? 0);
      const matching = state.rows.filter(row => row.name.toLowerCase().includes(search));
      const page = matching.slice(cursor, cursor + PAGE_SIZE);
      const data = {data: page, nextCursor: cursor + PAGE_SIZE < matching.length ? String(cursor + PAGE_SIZE) : null, hasData: state.rows.length > 0, filters: {search}} as LibraryPageDto<Row>;
      return {success: true, data};
    }
    const rules = resource === 'labels' ? validateLabelInput(body) : validateSignatureInput(body);
    if (method === 'POST' || method === 'PUT') {
      if (!rules.ok) throw Object.assign(new Error('This field is required.'), {status: 422});
      if (method === 'POST') {
        const row = {id: `new-${state.nextId++}`, ...(resource === 'labels' ? {postsCount: 0} : {}), ...rules.value} as Row;
        state.rows.unshift(row);
        return {success: true, data: row};
      }
      const index = state.rows.findIndex(row => row.id === id);
      if (index === -1) throw Object.assign(new Error('That row was not found'), {status: 404});
      state.rows[index] = {...state.rows[index]!, ...rules.value} as Row;
      return {success: true, data: state.rows[index]};
    }
    if (method === 'DELETE') {
      state.rows = state.rows.filter(row => row.id !== id);
      return {};
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  };
  return {state, handler};
}

export const swrWrapper = (fetcher: (path: string) => Promise<unknown>) =>
  function Wrapper({children}: {children: ReactNode}) {
    return <SWRConfig value={{provider: () => new Map(), fetcher, shouldRetryOnError: false, dedupingInterval: 0}}>{children}</SWRConfig>;
  };

export const label = (id: string, name: string, color = '#112233', postsCount = 0): LabelDto => ({id, name, color, postsCount});
export const signature = (id: string, name: string, content = '#tag'): SignatureDto => ({id, name, content});
