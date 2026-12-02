import {useCallback, useEffect, useRef, useState} from 'react';

import {cancelDragOnEscape, createDragAutoScroller, placeholderIndexAt} from './dragPlaceholder';

/** The slot a dragged channel would land in: its id, the index among the other rows, and the height its row had. */
export interface ChannelDragPreview {
  channelId: string;
  index: number;
  height: number;
}

/** Pointer movement before a press on the handle becomes a drag, so a click on the handle stays a click. */
const DRAG_THRESHOLD = 4;
const ROW_ATTRIBUTE = 'sortableChannel';

const rowOf = (list: HTMLElement, channelId: string) => ([...list.children] as HTMLElement[]).find(child => child.dataset[ROW_ATTRIBUTE] === channelId);

/**
 * Drag (by handle) and keyboard reordering of the sidebar's channels (TryPost `useChannelOrder`, with pointer events in place of
 * the native drag). The list element is the only drop target: the dragged row collapses, `dragPreview` holds the slot it would land
 * in, dropping over the list lands it there, dropping elsewhere or pressing Escape changes nothing, and the list scrolls while the
 * pointer rests near its edge. `order` returns the ids as rendered; `onReorder` receives the new order.
 */
export function useChannelOrder(options: {order: () => string[]; onReorder: (ids: string[]) => void}) {
  const [dragPreview, setDragPreview] = useState<ChannelDragPreview | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanup.current?.(), []);

  const beginPress = useCallback((event: React.PointerEvent<HTMLElement>, channelId: string) => {
    if (event.button !== 0 || cleanup.current) return;
    const list = listRef.current;
    if (!list) return;
    event.preventDefault();
    const origin = {x: event.clientX, y: event.clientY};
    const startIndex = latest.current.order().indexOf(channelId);
    let preview: ChannelDragPreview | null = null;
    let current = {clientX: event.clientX, clientY: event.clientY};

    const overList = (at: {clientX: number; clientY: number}) => {
      const rect = list.getBoundingClientRect();
      return at.clientX >= rect.left && at.clientX <= rect.right && at.clientY >= rect.top && at.clientY <= rect.bottom;
    };
    const place = () => {
      if (!preview) return;
      const index = overList(current)
        ? placeholderIndexAt(list, current, {attribute: ROW_ATTRIBUTE, draggedId: channelId, axis: 'vertical'})
        : startIndex;
      preview = {...preview, index};
      setDragPreview(preview);
    };
    const scroller = createDragAutoScroller('vertical', place);

    const end = () => {
      scroller.stop();
      cleanup.current?.();
      cleanup.current = null;
      setDragPreview(null);
    };
    const onMove = (move: MouseEvent) => {
      current = {clientX: move.clientX, clientY: move.clientY};
      if (!preview) {
        if (Math.hypot(move.clientX - origin.x, move.clientY - origin.y) < DRAG_THRESHOLD) return;
        const row = rowOf(list, channelId);
        if (!row || startIndex === -1) return;
        preview = {channelId, index: startIndex, height: row.offsetHeight};
        setDragPreview(preview);
        return;
      }
      place();
      if (overList(current)) scroller.update(list, current);
      else scroller.stop();
    };
    const onUp = (up: MouseEvent) => {
      current = {clientX: up.clientX, clientY: up.clientY};
      const dragged = preview;
      const inside = overList(current);
      const index = dragged && inside ? placeholderIndexAt(list, current, {attribute: ROW_ATTRIBUTE, draggedId: channelId, axis: 'vertical'}) : null;
      end();
      if (index === null) return;
      const order = latest.current.order();
      if (order.indexOf(channelId) === -1 || index === order.indexOf(channelId)) return;
      const next = order.filter(id => id !== channelId);
      next.splice(index, 0, channelId);
      latest.current.onReorder(next);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', end);
    const stopEscape = cancelDragOnEscape(end);
    cleanup.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', end);
      stopEscape();
    };
  }, []);

  const onHandleKeydown = useCallback((event: React.KeyboardEvent<HTMLElement>, channelId: string) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const order = latest.current.order();
    const from = order.indexOf(channelId);
    const to = from + (event.key === 'ArrowUp' ? -1 : 1);
    if (from === -1 || to < 0 || to >= order.length) return;
    const next = [...order];
    next.splice(from, 1);
    next.splice(to, 0, channelId);
    latest.current.onReorder(next);
    // The row is re-rendered in its new place: the handle keeps the keyboard focus.
    window.setTimeout(() => document.querySelector<HTMLElement>(`[data-testid="sidebar-channel-handle-${channelId}"]`)?.focus(), 0);
  }, []);

  return {dragPreview, listRef, beginPress, onHandleKeydown};
}
