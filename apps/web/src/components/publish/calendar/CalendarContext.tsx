import type {PostCardDto, PublishChannelSummary} from '@plunk/types';
import {createContext, useContext, useEffect, useRef, useSyncExternalStore} from 'react';

import {CalendarDragEngine, type DragState} from '../../../lib/calendar/dragEngine';
import type {CalendarDropTarget} from '../../../lib/calendar/drop';

/** What every cell and chip of the calendar reads: the zone and language, who may create posts, the channels and the callbacks the page owns. */
export interface CalendarEnv {
  timezone: string;
  locale: string;
  now: Date;
  canCreatePost: boolean;
  isDesktop: boolean;
  channels: Record<string, PublishChannelSummary>;
  onOpenPost: (post: PostCardDto) => void;
  /** Opens the composer at an instant (UTC). */
  onCompose: (at: string) => void;
  /** Opens the composer on a posting time of a channel. */
  onComposeSlot: (channelId: string, at: string) => void;
}

const noop = (): void => undefined;
export const defaultEnv: CalendarEnv = {timezone: 'UTC', locale: 'en', now: new Date(), canCreatePost: false, isDesktop: true, channels: {}, onOpenPost: noop, onCompose: noop, onComposeSlot: noop};
export const CalendarEnvContext = createContext<CalendarEnv>(defaultEnv);
export const useCalendarEnv = (): CalendarEnv => useContext(CalendarEnvContext);

interface DragContext {
  engine: CalendarDragEngine;
  moving: string[];
}

const idleEngine = new CalendarDragEngine({isDraggable: () => false, instantFor: () => undefined, entersQueueSlot: () => false, onDrop: noop});
export const CalendarDragContext = createContext<DragContext>({engine: idleEngine, moving: []});

export function useCalendarDragState(): DragState & {moving: string[]} {
  const {engine, moving} = useContext(CalendarDragContext);
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);
  return {...state, moving};
}

/** Makes an element a draggable card of the post while the rules allow it (the engine adds the listeners, the hint and the cursor). */
export function useDragPost<T extends HTMLElement>(post: PostCardDto, channelLabel: string) {
  const {engine, moving} = useContext(CalendarDragContext);
  const ref = useRef<T>(null);
  useEffect(() => {
    const node = ref.current;
    if (node) engine.syncPost(node, {...post, channelLabel} as PostCardDto);
  }, [engine, post, channelLabel, moving]);
  useEffect(() => {
    const node = ref.current;
    return () => {
      if (node) engine.forgetPost(node);
    };
  }, [engine]);
  return ref;
}

/** Makes an element a place a card may be dropped on. */
export function useDropTarget<T extends HTMLElement>(target: CalendarDropTarget | null) {
  const {engine} = useContext(CalendarDragContext);
  const ref = useRef<T>(null);
  const key = target ? JSON.stringify(target) : '';
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    engine.syncTarget(node, key ? (JSON.parse(key) as CalendarDropTarget) : null);
    return () => engine.forgetTarget(node);
  }, [engine, key]);
  return ref;
}
