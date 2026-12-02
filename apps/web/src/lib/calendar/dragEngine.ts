import {type CalendarDropTarget, calendarTargetKey, type DraggablePost} from './drop';

/**
 * The pointer engine behind dragging a post on the calendar (TryPost `useCalendarDrag`): a mouse drag starts after 4 px, a touch drag after
 * a 250 ms press that does not move more than 5 px, the card is copied under the pointer, the cell under it is looked up with
 * `elementsFromPoint`, the grid scrolls near its edges, Esc, a lost pointer, a hidden tab or a blur cancel it, and the click a drag ends with is swallowed.
 * It knows nothing of the server: a release over a target that takes the post is reported to `onDrop`.
 */

const MOUSE_ACTIVATION_DISTANCE = 4;
const TOUCH_ACTIVATION_DELAY = 250;
const TOUCH_ACTIVATION_TOLERANCE = 5;
const AUTO_SCROLL_EDGE = 48;
const CALENDAR_AUTO_SCROLL_STEP = 20;
export const DRAGGABLE_ATTRIBUTE = 'data-calendar-draggable';
export const DROP_ATTRIBUTE = 'data-calendar-drop';
export const SCROLLER_ATTRIBUTE = 'data-calendar-scroller';
const GRABBING_CLASS = 'cursor-grabbing';
const PREVIEW_CLASSES = ['pointer-events-none', 'fixed', 'z-50', 'm-0', 'opacity-80', 'rotate-[2.765deg]'];
export const HINT_ID_PREFIX = 'calendar-drag-hint-';
/** The hint every dated card shares; a No Date draft has its own, naming its channel. */
export const DRAG_HINT_ID = 'calendar-drag-hint';

/** How far the scroller moves for a pointer this close to its top or bottom edge (negative scrolls up). */
export function edgeScrollDelta(container: HTMLElement, pointer: {clientX: number; clientY: number}, maxStep: number = CALENDAR_AUTO_SCROLL_STEP): number {
  const rect = container.getBoundingClientRect();
  const fromStart = pointer.clientY - rect.top;
  const fromEnd = rect.bottom - pointer.clientY;
  const speed = (distance: number): number => Math.ceil(maxStep * (1 - Math.max(distance, 0) / AUTO_SCROLL_EDGE));
  if (fromStart < AUTO_SCROLL_EDGE) return -speed(fromStart);
  if (fromEnd < AUTO_SCROLL_EDGE) return speed(fromEnd);
  return 0;
}

const swallowClick = (event: Event): void => {
  event.preventDefault();
  event.stopPropagation();
};
const suppressNextClick = (): void => {
  window.addEventListener('click', swallowClick, {capture: true, once: true});
  window.setTimeout(() => window.removeEventListener('click', swallowClick, {capture: true}), 0);
};

export interface CalendarDragLifecycle {
  onDragStart?: (post: DraggablePost) => void;
  onOver?: (post: DraggablePost, target: CalendarDropTarget | null, accepts: boolean) => void;
  onCancel?: (post: DraggablePost) => void;
}

export interface DragEngineOptions extends CalendarDragLifecycle {
  /** Whether a card may be dragged right now (it is not moving, and its status allows it). */
  isDraggable: (post: DraggablePost) => boolean;
  /** The time the post gets over a target (`undefined`: the target refuses it). */
  instantFor: (post: DraggablePost, target: CalendarDropTarget) => string | null | undefined;
  /** Whether the target is a free posting time of the post's own channel (it shows no drop highlight when refused). */
  entersQueueSlot: (post: DraggablePost, target: CalendarDropTarget) => boolean;
  onDrop: (post: DraggablePost, target: CalendarDropTarget, scheduledAt: string | null) => void;
}

export interface DragState {
  draggingPostId: string | null;
  overTarget: string | null;
}

interface Gesture {
  el: HTMLElement;
  post: DraggablePost;
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  timer: number | null;
}

interface Hovered {
  target: CalendarDropTarget;
  accepts: boolean;
}

export class CalendarDragEngine {
  private state: DragState = {draggingPostId: null, overTarget: null};
  private listeners = new Set<() => void>();
  private posts = new Map<HTMLElement, DraggablePost>();
  private postCleanups = new Map<HTMLElement, () => void>();
  private targets = new Map<Element, CalendarDropTarget>();
  private gesture: Gesture | null = null;
  private hoveredKey: string | null = null;
  private preview: HTMLElement | null = null;
  private previewOffset = {x: 0, y: 0};
  private frame: number | null = null;
  private scroller: HTMLElement | null = null;
  private pointerMoved = false;
  private teardown: Array<() => void> = [];

  constructor(public options: DragEngineOptions) {}

  getState = (): DragState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private set(next: Partial<DragState>): void {
    this.state = {...this.state, ...next};
    this.listeners.forEach(listener => listener());
  }

  /** Registers (or refreshes) a card; a card that may not be dragged is unregistered. */
  syncPost(el: HTMLElement, post: DraggablePost): void {
    this.posts.set(el, post);
    const registered = this.postCleanups.get(el);
    const draggable = this.options.isDraggable(post);
    if (draggable && !registered) this.postCleanups.set(el, this.registerPost(el, post));
    else if (!draggable && registered) {
      registered();
      this.postCleanups.delete(el);
    } else if (draggable) el.setAttribute('aria-describedby', post.scheduledAt === null ? `${HINT_ID_PREFIX}${post.id}` : DRAG_HINT_ID);
  }
  forgetPost(el: HTMLElement): void {
    this.postCleanups.get(el)?.();
    this.postCleanups.delete(el);
    this.posts.delete(el);
  }
  /** Re-reads every card (a move that landed makes its cards draggable again). */
  resync(): void {
    this.posts.forEach((post, el) => this.syncPost(el, post));
  }
  syncTarget(el: HTMLElement, target: CalendarDropTarget | null): void {
    if (!target) return this.forgetTarget(el);
    this.targets.set(el, target);
    const key = calendarTargetKey(target);
    if (el.getAttribute(DROP_ATTRIBUTE) !== key) el.setAttribute(DROP_ATTRIBUTE, key);
  }
  forgetTarget(el: HTMLElement): void {
    this.targets.delete(el);
    el.removeAttribute(DROP_ATTRIBUTE);
  }

  destroy(): void {
    this.cancel();
    this.postCleanups.forEach(cleanup => cleanup());
    this.postCleanups.clear();
  }

  private placePreview(input: {clientX: number; clientY: number}): void {
    if (!this.preview) return;
    this.preview.style.left = `${input.clientX - this.previewOffset.x}px`;
    this.preview.style.top = `${input.clientY - this.previewOffset.y}px`;
  }

  private showPreview(el: HTMLElement, input: {clientX: number; clientY: number}): void {
    const rect = el.getBoundingClientRect();
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[data-testid], [id]').forEach(node => {
      node.removeAttribute('data-testid');
      node.removeAttribute('id');
    });
    copy.removeAttribute('id');
    copy.removeAttribute('aria-describedby');
    copy.querySelectorAll('video').forEach(video => {
      video.removeAttribute('src');
      video.preload = 'none';
    });
    copy.removeAttribute(DRAGGABLE_ATTRIBUTE);
    copy.setAttribute('aria-hidden', 'true');
    copy.dataset.testid = 'calendar-drag-preview';
    copy.classList.add(...PREVIEW_CLASSES);
    copy.style.width = `${rect.width}px`;
    copy.style.height = `${rect.height}px`;
    this.previewOffset = {x: input.clientX - rect.left, y: input.clientY - rect.top};
    this.preview = copy;
    this.placePreview(input);
    document.body.appendChild(copy);
  }

  private endDrag(): void {
    this.preview?.remove();
    this.preview = null;
    this.hoveredKey = null;
    this.set({overTarget: null, draggingPostId: null});
    document.body.classList.remove(GRABBING_CLASS);
  }

  private targetAt(post: DraggablePost, x: number, y: number): Hovered | null {
    let refusing: CalendarDropTarget | null = null;
    const elements = typeof document.elementsFromPoint === 'function' ? document.elementsFromPoint(x, y) : [];
    for (const element of elements) {
      const target = this.targets.get(element);
      if (!target) continue;
      if (this.options.instantFor(post, target) !== undefined) return {target, accepts: true};
      if (this.options.entersQueueSlot(post, target)) return {target, accepts: false};
      refusing ??= target;
    }
    return refusing ? {target: refusing, accepts: false} : null;
  }

  private updateOver(): void {
    const gesture = this.gesture;
    if (!gesture?.active) return;
    this.placePreview({clientX: gesture.x, clientY: gesture.y});
    const hovered = this.targetAt(gesture.post, gesture.x, gesture.y);
    const key = hovered ? calendarTargetKey(hovered.target) : null;
    const accepting = hovered?.accepts ? key : null;
    if (key === this.hoveredKey && accepting === this.state.overTarget) return;
    this.hoveredKey = key;
    this.set({overTarget: accepting});
    this.options.onOver?.(gesture.post, hovered?.target ?? null, hovered?.accepts ?? false);
  }

  private tick = (): void => {
    const gesture = this.gesture;
    if (!gesture?.active) {
      this.frame = null;
      return;
    }
    if (this.scroller) {
      const before = this.scroller.scrollTop;
      this.scroller.scrollTop += edgeScrollDelta(this.scroller, {clientX: gesture.x, clientY: gesture.y});
      this.pointerMoved ||= this.scroller.scrollTop !== before;
    }
    if (this.pointerMoved) {
      this.pointerMoved = false;
      this.updateOver();
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  private preventWhileDragging = (event: Event): void => {
    if (this.gesture?.active) event.preventDefault();
  };

  private onPointerMove = (event: PointerEvent): void => {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (gesture.pointerType !== 'touch' && event.buttons === 0) {
      this.cancel();
      return;
    }
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    if (gesture.active) {
      event.preventDefault();
      this.pointerMoved = true;
      return;
    }
    const distance = Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY);
    if (gesture.pointerType === 'touch') {
      if (distance > TOUCH_ACTIVATION_TOLERANCE) this.release();
      return;
    }
    if (distance > MOUSE_ACTIVATION_DISTANCE) this.activate();
  };

  private onPointerUp = (event: PointerEvent): void => {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (!gesture.active) {
      this.release();
      return;
    }
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    const post = gesture.post;
    const hovered = this.targetAt(post, gesture.x, gesture.y);
    this.release();
    suppressNextClick();
    const scheduledAt = hovered?.accepts ? this.options.instantFor(post, hovered.target) : undefined;
    if (!hovered || scheduledAt === undefined || !this.options.isDraggable(post)) {
      this.options.onCancel?.(post);
      return;
    }
    this.options.onDrop(post, hovered.target, scheduledAt);
  };

  private onPointerCancel = (event: PointerEvent): void => {
    if (this.gesture && event.pointerId === this.gesture.pointerId) this.cancel();
  };
  private onVisibility = (): void => {
    if (document.visibilityState === 'hidden') this.cancel();
  };
  private onBlur = (): void => this.cancel();

  /** Esc ends a drag while the button is still down: the click the release then fires on the card it started from is swallowed too. */
  private onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    if (this.gesture?.active) {
      event.preventDefault();
      event.stopPropagation();
    }
    this.cancel();
    window.addEventListener('pointerup', suppressNextClick, {capture: true, once: true});
    window.addEventListener('pointerdown', () => window.removeEventListener('pointerup', suppressNextClick, {capture: true}), {capture: true, once: true});
  };

  private listen(): void {
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('keydown', this.onKeydown, true);
    window.addEventListener('contextmenu', this.preventWhileDragging);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.teardown = [
      () => window.removeEventListener('pointermove', this.onPointerMove),
      () => window.removeEventListener('pointerup', this.onPointerUp),
      () => window.removeEventListener('pointercancel', this.onPointerCancel),
      () => window.removeEventListener('keydown', this.onKeydown, true),
      () => window.removeEventListener('contextmenu', this.preventWhileDragging),
      () => window.removeEventListener('blur', this.onBlur),
      () => document.removeEventListener('visibilitychange', this.onVisibility),
    ];
  }

  private activate(): void {
    const gesture = this.gesture;
    if (!gesture || gesture.active) return;
    if (gesture.timer !== null) {
      window.clearTimeout(gesture.timer);
      gesture.timer = null;
    }
    gesture.active = true;
    gesture.el.style.touchAction = 'none';
    this.set({draggingPostId: gesture.post.id});
    document.body.classList.add(GRABBING_CLASS);
    window.getSelection()?.removeAllRanges();
    this.showPreview(gesture.el, {clientX: gesture.startX, clientY: gesture.startY});
    this.scroller = document.querySelector<HTMLElement>(`[${SCROLLER_ATTRIBUTE}]`);
    this.options.onDragStart?.(gesture.post);
    this.updateOver();
    this.frame = requestAnimationFrame(this.tick);
  }

  private release(): void {
    const gesture = this.gesture;
    if (gesture?.timer !== null && gesture?.timer !== undefined) window.clearTimeout(gesture.timer);
    if (gesture?.active) gesture.el.style.removeProperty('touch-action');
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    this.gesture = null;
    this.scroller = null;
    this.pointerMoved = false;
    this.teardown.forEach(stop => stop());
    this.teardown = [];
    this.endDrag();
  }

  /** Ends the drag in progress, if any, and tells the host it went back. */
  cancel = (): void => {
    const post = this.gesture?.active ? this.gesture.post : null;
    this.release();
    if (post) this.options.onCancel?.(post);
  };

  private startGesture(el: HTMLElement, event: PointerEvent): void {
    const post = this.posts.get(el);
    if (this.gesture || !post || !this.options.isDraggable(post) || !event.isPrimary || (event.pointerType !== 'touch' && event.button !== 0)) return;
    this.gesture = {
      el,
      post,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      timer: event.pointerType === 'touch' ? window.setTimeout(() => this.activate(), TOUCH_ACTIVATION_DELAY) : null,
    };
    this.listen();
  }

  private registerPost(el: HTMLElement, post: DraggablePost): () => void {
    const onPointerDown = (event: PointerEvent): void => this.startGesture(el, event);
    const onDragStart = (event: DragEvent): void => event.preventDefault();
    el.setAttribute(DRAGGABLE_ATTRIBUTE, 'true');
    el.setAttribute('aria-describedby', post.scheduledAt === null ? `${HINT_ID_PREFIX}${post.id}` : DRAG_HINT_ID);
    el.style.setProperty('-webkit-touch-callout', 'none');
    el.style.setProperty('user-select', 'none');
    el.style.setProperty('-webkit-user-select', 'none');
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('dragstart', onDragStart);
    el.addEventListener('touchmove', this.preventWhileDragging, {passive: false});
    return () => {
      if (this.gesture?.el === el) this.cancel();
      el.removeAttribute(DRAGGABLE_ATTRIBUTE);
      el.removeAttribute('aria-describedby');
      el.style.removeProperty('-webkit-touch-callout');
      el.style.removeProperty('user-select');
      el.style.removeProperty('-webkit-user-select');
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('dragstart', onDragStart);
      el.removeEventListener('touchmove', this.preventWhileDragging);
    };
  }
}
