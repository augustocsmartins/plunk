import type {BoardPageDto, CalendarPageDto, PublishPageDto} from '@plunk/types';
import {render} from '@testing-library/react';
import type {ReactElement} from 'react';
import {SWRConfig} from 'swr';

/** An in-memory API for the Publish routes: what each GET answers, so a page mounts as it would against the real one. */
export interface PublishServerState {
  role: 'OWNER' | 'ADMIN' | 'MEMBER';
  pages: Partial<Record<'queue' | 'drafts' | 'sent', PublishPageDto | ((params: URLSearchParams) => PublishPageDto)>>;
  board?: BoardPageDto | ((params: URLSearchParams) => BoardPageDto);
  calendar?: CalendarPageDto;
  requests: string[];
}

export function makeServer(state: Partial<PublishServerState> = {}): PublishServerState & {fetcher: (path: string) => Promise<unknown>} {
  const server = {role: 'OWNER', pages: {}, requests: [] as string[], ...state} as PublishServerState;
  const pick = <T,>(value: T | ((params: URLSearchParams) => T), params: URLSearchParams): T => (typeof value === 'function' ? (value as (p: URLSearchParams) => T)(params) : value);
  const fetcher = async (path: string): Promise<unknown> => {
    server.requests.push(path);
    const url = new URL(path, 'http://api.test');
    if (url.pathname === '/users/@me/workspaces') return [{id: 'studio', role: server.role}];
    if (url.pathname.endsWith('/social-channels')) return {success: true, data: []};
    if (url.pathname.endsWith('/publish/list')) {
      const tab = (url.searchParams.get('tab') ?? 'queue') as 'queue' | 'drafts' | 'sent';
      const entry = server.pages[tab];
      if (!entry) throw new Error(`No ${tab} page`);
      return {success: true, data: pick(entry, url.searchParams)};
    }
    if (url.pathname.endsWith('/publish/board') && server.board) return {success: true, data: pick(server.board, url.searchParams)};
    if (url.pathname.endsWith('/publish/calendar') && server.calendar) return {success: true, data: server.calendar};
    throw new Error(`Unexpected request: ${path}`);
  };
  return Object.assign(server, {fetcher});
}

export function renderWithSwr(ui: ReactElement, server: {fetcher: (path: string) => Promise<unknown>}) {
  return render(
    <SWRConfig value={{provider: () => new Map(), dedupingInterval: 0, fetcher: (path: string) => server.fetcher(path), shouldRetryOnError: false}}>{ui}</SWRConfig>,
  );
}
