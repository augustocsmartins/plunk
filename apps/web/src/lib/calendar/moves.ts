import type {CalendarCard, CalendarPageDto, PostCardDto} from '@plunk/types';

import type {TranslateFn} from '../i18n';
import {findPost, withPostMoved} from './cards';
import type {AnnouncedPost} from './announcer';
import {type CalendarDropTarget, canDragCalendarPost, dropInstant, entersQueueSlot, needsCustomTimeConfirmation, wallClockIn} from './drop';

/**
 * What happens once a post is dropped (TryPost `useCalendarDrag::move`): the custom-time question for a queued post, the guess shown at once
 * in the new cell, the request, the error that sends the card back with its reason, and the reload that settles the outcome from the
 * server. Moves in flight settle together, when the last one finishes, so one move's answer never replaces another's guess.
 */

export interface MoveDeps {
  t: TranslateFn;
  timezone: () => string;
  canCreatePost: () => boolean;
  now: () => Date;
  /** The key of the page on screen now (a filter or period change makes it another one). */
  pageKey: () => string;
  /** Puts a guess into the cache of the page `key` without asking the server. */
  guess: (key: string, update: (page: CalendarPageDto) => CalendarPageDto) => void;
  /** Reloads the page on screen and gives what the server shows. */
  reload: () => Promise<CalendarPageDto | undefined>;
  /** `PUT posts/:id/schedule` (`reschedule`). */
  send: (postId: string, body: {action: 'reschedule'; scheduled_at: string | null; queue_slot: boolean}) => Promise<unknown>;
  confirmCustomTime: (from: string, to: string) => Promise<boolean>;
  describeInstant: (at: string, target: CalendarDropTarget, previousAt: string | null) => string;
  toastSuccess: (message: string) => void;
  toastError: (message: string) => void;
  onConfirmed: (post: AnnouncedPost, target: CalendarDropTarget, scheduledAt: string | null) => void;
  onRejected: (post: AnnouncedPost) => void;
  onCancel: (post: AnnouncedPost) => void;
}

const sameInstant = (stored: string | null, requested: string | null): boolean => (stored === null || requested === null ? stored === requested : Date.parse(stored) === Date.parse(requested));

/** Whether a move failure carries a reason to show: a refusal of the server (4xx) does, a lost network or a server error does not. */
const reasonOf = (failure: unknown): string | undefined => {
  const status = (failure as {status?: number} | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500 && failure instanceof Error && failure.message ? failure.message : undefined;
};

interface Settle {
  (page: CalendarPageDto | undefined): void;
}

export class CalendarMoves {
  private moving = new Set<string>();
  private waiting: Settle[] = [];
  private listeners = new Set<() => void>();
  private snapshot: string[] = [];

  constructor(public deps: MoveDeps) {}

  /** The ids of the posts whose move is on its way (their cards cannot be dragged again until it lands). */
  getMoving = (): string[] => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private emit(): void {
    this.snapshot = [...this.moving];
    this.listeners.forEach(listener => listener());
  }

  isDraggable = (post: AnnouncedPost | PostCardDto): boolean => !this.moving.has(post.id) && canDragCalendarPost(post, this.deps.now(), this.deps.canCreatePost());

  instantFor = (post: AnnouncedPost | PostCardDto, target: CalendarDropTarget): string | null | undefined => dropInstant(post, target, this.deps.timezone(), this.deps.now());

  private successMessage(post: PostCardDto, target: CalendarDropTarget, scheduledAt: string | null): string {
    const {t} = this.deps;
    const leavesQueue = post.status === 'scheduled' && post.scheduleMode === 'queue' && !entersQueueSlot(post, target);
    const note = leavesQueue ? ` ${t('Its time in the queue is free again.')}` : '';
    if (scheduledAt === null) return post.status === 'draft' ? t('Moved your draft to No Date.') : `${t('Moved your post to No Date as a draft.')}${note}`;
    const time = this.deps.describeInstant(scheduledAt, target, post.scheduledAt);
    return `${post.status === 'draft' ? t('Rescheduled your draft for {time}.', {time}) : t('Rescheduled your post for {time}.', {time})}${note}`;
  }

  /** The custom time dialog can stay open a while: once confirmed, the drop is checked against the clock again. */
  private async confirmedInstant(post: PostCardDto, target: CalendarDropTarget, droppedAt: string | null): Promise<string | null | undefined> {
    if (!needsCustomTimeConfirmation(post, target) || !post.scheduledAt || !droppedAt) return droppedAt;
    if (!(await this.deps.confirmCustomTime(post.scheduledAt, droppedAt))) return undefined;
    if (!this.isDraggable(post)) return undefined;
    return Date.parse(droppedAt) > this.deps.now().getTime() ? droppedAt : this.instantFor(post, target);
  }

  private movedGuess(post: PostCardDto, target: CalendarDropTarget, scheduledAt: string | null): PostCardDto {
    return {
      ...post,
      status: scheduledAt === null ? 'draft' : post.status,
      scheduledAt,
      calendarAt: scheduledAt,
      scheduleMode: post.status !== 'scheduled' ? post.scheduleMode : entersQueueSlot(post, target) ? 'queue' : 'custom',
    };
  }

  async move(post: PostCardDto & AnnouncedPost, target: CalendarDropTarget, droppedAt: string | null): Promise<void> {
    const announced = post;
    const scheduledAt = await this.confirmedInstant(post, target, droppedAt);
    if (scheduledAt === undefined) {
      this.deps.onCancel(announced);
      return;
    }
    this.moving.add(post.id);
    this.emit();
    const startKey = this.deps.pageKey();
    const zone = this.deps.timezone();
    const moved = this.movedGuess(post, target, scheduledAt);
    const touchesNoDate = target.kind === 'undated' || post.scheduledAt === null;
    this.deps.guess(startKey, page => ({
      ...page,
      posts: withPostMoved(page.posts, moved, at => wallClockIn(at, zone).date),
      ...(touchesNoDate && page.undatedDrafts ? {undatedDrafts: {...page.undatedDrafts, data: [...(scheduledAt === null ? [{...moved, scheduledAt: null}] : []), ...page.undatedDrafts.data.filter(draft => draft.id !== post.id)]}} : {}),
    }));

    let settled = false;
    const confirm = (): void => {
      if (settled) return;
      settled = true;
      this.deps.onConfirmed(announced, target, scheduledAt);
      this.deps.toastSuccess(this.successMessage(post, target, scheduledAt));
    };
    const reject = (reason?: string): void => {
      if (settled) return;
      settled = true;
      this.deps.onRejected(announced);
      this.deps.toastError(reason ?? this.deps.t("Couldn't move this post. Try again."));
    };
    const settleFrom = (page: CalendarPageDto | undefined): void => {
      if (settled) return;
      const shown: CalendarCard | null = page ? findPost(page.posts, post.id) : null;
      // The page changed meanwhile and does not show the post: nothing is known about the move, so nothing is announced.
      if (this.deps.pageKey() !== startKey && !shown) return;
      const leftTheList = shown === null && scheduledAt !== null && post.status !== 'draft';
      if (leftTheList) return reject();
      if (shown && shown.type === 'post' && !sameInstant(shown.scheduledAt, scheduledAt)) return reject();
      confirm();
    };

    try {
      await this.deps.send(post.id, {action: 'reschedule', scheduled_at: scheduledAt, queue_slot: entersQueueSlot(post, target)});
      this.waiting.push(settleFrom);
    } catch (failure) {
      reject(reasonOf(failure));
    }
    this.moving.delete(post.id);
    this.emit();
    if (this.moving.size === 0) await this.flush();
  }

  /** Settles every answered move from one reload, once none is on its way. */
  private async flush(): Promise<void> {
    const settles = this.waiting.splice(0);
    const page = await this.deps.reload().catch(() => undefined);
    settles.forEach(settle => settle(page));
  }
}
