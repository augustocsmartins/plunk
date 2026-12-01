import type {CalendarPageDto, PostCardDto} from '@plunk/types';
import {act, fireEvent, render, screen} from '@testing-library/react';
import {useRef, useState} from 'react';
import {vi} from 'vitest';

import {page, post, NOW} from '../../../lib/calendar/__tests__/fixtures';
import {wallClockIn} from '../../../lib/calendar/drop';
import type {CalendarQuery} from '../../../lib/calendar/query';
import {CalendarPage, type CalendarPageProps} from '../calendar/CalendarPage';

export {NOW, page, post};

export const baseState = (patch: Partial<CalendarQuery> = {}): CalendarQuery => ({view: 'week', day: null, week: null, month: null, status: 'all', undated: false, channels: [], tz: null, ...patch});

type Body = {action: 'reschedule'; scheduled_at: string | null; queue_slot: boolean};

/** A calendar over an in-memory "server": its posts, what it was sent and how it answers (override `answer` to refuse or delay a move). */
export function makeServer(initial: PostCardDto[], zone = 'UTC', extra: Partial<CalendarPageDto> = {}) {
  const server = {
    posts: initial.map(item => ({...item})),
    requests: [] as Array<{id: string; body: Body}>,
    answer: null as null | ((id: string, body: Body) => Promise<unknown>),
    undatedPages: [] as PostCardDto[][],
    view: (): CalendarPageDto => {
      const undated = server.posts.filter(item => item.status === 'draft' && item.scheduledAt === null);
      return page(server.posts.filter(item => item.calendarAt), zone, {...extra, undatedDrafts: {data: undated, nextCursor: server.undatedPages.length ? 'next' : null}});
    },
    apply: (id: string, body: Body) => {
      const row = server.posts.find(item => item.id === id)!;
      Object.assign(row, {scheduledAt: body.scheduled_at, calendarAt: body.scheduled_at, status: body.scheduled_at === null ? 'draft' : row.status, scheduleMode: row.status === 'scheduled' ? (body.queue_slot ? 'queue' : 'custom') : row.scheduleMode});
    },
  };
  return server;
}

export function Harness({server, state = baseState(), zone = 'UTC', now = NOW, isDesktop = true, onState = vi.fn(), pageKey = 'week-1', overrides = {}}: {server: ReturnType<typeof makeServer>; state?: CalendarQuery; zone?: string; now?: Date; isDesktop?: boolean; onState?: CalendarPageProps['onState']; pageKey?: string; overrides?: Partial<CalendarPageProps>}) {
  const [data, setData] = useState(() => server.view());
  const dataRef = useRef(data);
  dataRef.current = data;
  const composed = useRef<unknown[]>([]);
  return (
    <CalendarPage
      data={data}
      state={state}
      onState={onState}
      showSlots={false}
      onShowSlots={vi.fn()}
      timezone={zone}
      timezones={['UTC', 'America/Sao_Paulo']}
      onTimezone={vi.fn()}
      canCreatePost
      userId="u1"
      pageKey={pageKey}
      guess={(_key, update) => setData(current => update(current))}
      reload={async () => {
        const fresh = server.view();
        setData(fresh);
        return fresh;
      }}
      send={async (id, body) => {
        server.requests.push({id, body});
        if (server.answer) return server.answer(id, body);
        server.apply(id, body);
        return {};
      }}
      loadMoreUndated={async () => ({data: server.undatedPages.shift() ?? [], nextCursor: server.undatedPages.length ? 'next' : null})}
      onCompose={options => void composed.current.push(options)}
      isDesktop={isDesktop}
      now={() => now}
      {...overrides}
    />
  );
}

/** A pointer event for jsdom, which has no `PointerEvent`: a mouse event that carries the pointer fields the engine reads. */
export function pointer(type: string, target: Element | Window, init: {x?: number; y?: number; buttons?: number; pointerType?: string; pointerId?: number; button?: number} = {}) {
  const event = new MouseEvent(type, {bubbles: true, cancelable: true, clientX: init.x ?? 0, clientY: init.y ?? 0, buttons: init.buttons ?? (type === 'pointerup' ? 0 : 1), button: init.button ?? 0});
  Object.defineProperties(event, {pointerId: {value: init.pointerId ?? 1}, pointerType: {value: init.pointerType ?? 'mouse'}, isPrimary: {value: true}});
  act(() => void target.dispatchEvent(event));
  return event;
}

/** What `document.elementsFromPoint` answers while a drag is on: the elements under the pointer, topmost first. */
export function pointOver(...elements: Element[]) {
  document.elementsFromPoint = () => elements;
}

export const testId = (id: string) => screen.getByTestId(id);

/** Presses a card, moves past the 4 px threshold, over `over`, and (when asked) releases there. */
export function drag(card: Element, over: Element[], options: {release?: boolean; x?: number; y?: number} = {}) {
  pointOver(card);
  pointer('pointerdown', card, {x: 10, y: 10});
  pointOver(...over);
  pointer('pointermove', window, {x: 40 + (options.x ?? 0), y: 40 + (options.y ?? 0)});
  if (options.release !== false) pointer('pointerup', window, {x: 40, y: 40});
}

export const settle = async () => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
};

export {act, fireEvent, render, screen, wallClockIn};
