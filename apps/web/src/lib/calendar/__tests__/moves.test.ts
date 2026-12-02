import type {CalendarPageDto, PostCardDto} from '@plunk/types';
import {describe, expect, it} from 'vitest';

import {createAnnouncer} from '../announcer';
import {formatYmd} from '../dates';
import type {CalendarDropTarget} from '../drop';
import {CalendarMoves, type MoveDeps} from '../moves';
import {t} from '../../i18n';
import {NOW, page, post} from './fixtures';

type Body = {action: 'reschedule'; scheduled_at: string | null; queue_slot: boolean};

/** The calendar of a test: a server holding the posts, the page cache the guess goes into, and everything the moves report. */
function world(initial: PostCardDto[], options: {zone?: string; locale?: string; now?: Date} = {}) {
  const zone = options.zone ?? 'UTC';
  const locale = options.locale ?? 'en';
  const w = {
    server: [...initial],
    now: options.now ?? NOW,
    key: 'week-1',
    caches: new Map<string, CalendarPageDto>(),
    requests: [] as Array<{id: string; body: Body}>,
    success: [] as string[],
    errors: [] as string[],
    confirmed: [] as string[],
    rejected: 0,
    cancelled: 0,
    reloads: 0,
    dialog: (() => Promise.resolve(true)) as (from: string, to: string) => Promise<boolean>,
    sendImpl: null as null | ((id: string, body: Body) => Promise<unknown>),
    zone,
  };
  const announcer = createAnnouncer({timezone: () => w.zone, locale, t});
  const view = (): CalendarPageDto => page(w.server, w.zone);
  w.caches.set(w.key, view());
  const deps: MoveDeps = {
    t,
    timezone: () => w.zone,
    canCreatePost: () => true,
    now: () => w.now,
    pageKey: () => w.key,
    guess: (key, update) => void w.caches.set(key, update(w.caches.get(key) ?? view())),
    reload: async () => {
      w.reloads += 1;
      const fresh = view();
      w.caches.set(w.key, fresh);
      return fresh;
    },
    send: async (id, body) => {
      w.requests.push({id, body});
      if (w.sendImpl) return w.sendImpl(id, body);
      const row = w.server.find(item => item.id === id)!;
      Object.assign(row, {scheduledAt: body.scheduled_at, calendarAt: body.scheduled_at, status: body.scheduled_at === null ? 'draft' : row.status, scheduleMode: row.status === 'scheduled' ? (body.queue_slot ? 'queue' : 'custom') : row.scheduleMode});
      return {};
    },
    confirmCustomTime: (from, to) => w.dialog(from, to),
    describeInstant: announcer.describeInstant,
    toastSuccess: message => void w.success.push(message),
    toastError: message => void w.errors.push(message),
    onConfirmed: (card, target, at) => {
      announcer.hooks.onConfirmed(card, target, at);
      w.confirmed.push(announcer.getMessage());
    },
    onRejected: card => {
      announcer.hooks.onRejected(card);
      w.rejected += 1;
    },
    onCancel: card => {
      announcer.hooks.onCancel(card);
      w.cancelled += 1;
    },
  };
  const moves = new CalendarMoves(deps);
  const card = (id: string) => ({...w.server.find(item => item.id === id)!, channelLabel: 'Loja'});
  const drop = (id: string, target: CalendarDropTarget) => {
    const dragged = card(id);
    const at = moves.instantFor(dragged, target);
    expect(at).not.toBeUndefined();
    return moves.move(dragged, target, at ?? null);
  };
  return {...w, w, moves, announcer, card, drop, view, cache: () => w.caches.get(w.key)!};
}
const hour = (at: string): CalendarDropTarget => ({kind: 'hour', at});
const day = (dayKey: string): CalendarDropTarget => ({kind: 'day', dayKey});
const slot = (at: string, channelId = 'c1', queueable = true): CalendarDropTarget => ({kind: 'slot', at, channelId, queueable});
const failure = (message: string, status: number) => Object.assign(new Error(message), {status});

// Ported from TryPost: tests/Browser/CalendarDragAndDropTest.php (what a drop sends, shows and says; the pointer itself is the engine's).
describe('a drop on the calendar', () => {
  it('a custom post dropped on an hour moves to that hour, and the request says it is not a queue slot', async () => {
    const t0 = world([post('p1', {scheduleMode: 'custom'})]);
    await t0.drop('p1', hour('2030-01-10T10:00:00Z'));
    expect(t0.requests).toEqual([{id: 'p1', body: {action: 'reschedule', scheduled_at: '2030-01-10T10:00:00Z', queue_slot: false}}]);
    expect(t0.card('p1').scheduledAt).toBe('2030-01-10T10:00:00Z');
  });

  it('dropping onto a slot of its channel takes the slot time in the queue', async () => {
    const w = world([post('p1', {scheduleMode: 'custom'})]);
    await w.drop('p1', slot('2030-01-10T15:25:00Z'));
    expect(w.requests[0]!.body).toEqual({action: 'reschedule', scheduled_at: '2030-01-10T15:25:00Z', queue_slot: true});
    expect(w.card('p1').scheduleMode).toBe('queue');
  });

  it("a slot of another channel is a custom time, not a queue slot", async () => {
    const w = world([post('p1')]);
    await w.drop('p1', slot('2030-01-10T15:25:00Z', 'c2'));
    expect(w.requests[0]!.body.queue_slot).toBe(false);
  });

  it('a draft moves and stays a draft; a draft dropped on a day lands at nine', async () => {
    const w = world([post('d1', {status: 'draft', scheduleMode: null, scheduledAt: null, calendarAt: null})]);
    await w.drop('d1', day('2030-01-10'));
    expect(w.requests[0]!.body.scheduled_at).toBe('2030-01-10T09:00:00Z');
    expect(w.card('d1').status).toBe('draft');
  });

  it('a queued post dropped on No Date becomes a draft without a date and says its slot is free again', async () => {
    const w = world([post('q1', {scheduleMode: 'queue'})]);
    await w.drop('q1', {kind: 'undated'});
    expect(w.requests[0]!.body).toEqual({action: 'reschedule', scheduled_at: null, queue_slot: false});
    expect(w.card('q1').status).toBe('draft');
    expect(w.success).toEqual(['Moved your post to No Date as a draft. Its time in the queue is free again.']);
  });

  it('a draft dropped on No Date after having a date toasts the short message', async () => {
    const w = world([post('d1', {status: 'draft', scheduleMode: null})]);
    await w.drop('d1', {kind: 'undated'});
    expect(w.success).toEqual(['Moved your draft to No Date.']);
  });

  it('a moved post toasts its new time and announces the move once', async () => {
    const w = world([post('p1')]);
    await w.drop('p1', hour('2030-01-10T10:00:00Z'));
    expect(w.success).toEqual(['Rescheduled your post for Thu, Jan 10 at 10:00 AM.']);
    expect(w.confirmed).toEqual(['item scheduled for Wed, Jan 9 at 3:00 PM was rescheduled to Thu, Jan 10 at 10:00 AM.']);
    expect(w.announcer.getMessage()).toBe(w.confirmed[0]);
  });

  it('a month move toasts the date only, because the clock stays', async () => {
    const w = world([post('p1')]);
    await w.drop('p1', day('2030-01-12'));
    expect(w.requests[0]!.body.scheduled_at).toBe('2030-01-12T15:00:00Z');
    expect(w.success).toEqual(['Rescheduled your post for Sat, Jan 12.']);
  });

  it('a draft moved from No Date announces its channel and the new time and toasts as a draft', async () => {
    const w = world([post('d1', {status: 'draft', scheduleMode: null, scheduledAt: null, calendarAt: null})]);
    await w.drop('d1', hour('2030-01-10T10:00:00Z'));
    expect(w.success).toEqual(['Rescheduled your draft for Thu, Jan 10 at 10:00 AM.']);
    expect(w.confirmed).toEqual(['No Date draft for Loja was scheduled for Thu, Jan 10 at 10:00 AM.']);
  });

  it('toasts and announcements write dates in the order of the language', async () => {
    const w = world([post('p1')], {locale: 'pt-BR'});
    await w.drop('p1', hour('2030-01-10T10:00:00Z'));
    expect(w.success[0]).toMatch(/quinta-feira|qui\.?/i);
    expect(w.success[0]).toMatch(/10 de jan/);
    expect(w.success[0]).toMatch(/10:00/);
  });

  it('the clock follows the language: 12 hours in English, 24 in Portuguese', async () => {
    const en = world([post('p1')]);
    await en.drop('p1', hour('2030-01-10T15:00:00Z'));
    expect(en.success[0]).toContain('3:00 PM');
    const pt = world([post('p1')], {locale: 'pt-BR'});
    await pt.drop('p1', hour('2030-01-10T15:00:00Z'));
    expect(pt.success[0]).toContain('15:00');
  });

  it('the toast and the announcement use the display zone', async () => {
    const w = world([post('p1')], {zone: 'America/Sao_Paulo'});
    await w.drop('p1', hour('2030-01-10T13:00:00Z'));
    expect(w.success[0]).toContain('10:00 AM');
  });

  it('the card sits in its new cell while the move is on its way and stays there', async () => {
    const w = world([post('p1')]);
    let release!: () => void;
    w.w.sendImpl = (id, body) => new Promise(resolve => (release = () => {
      Object.assign(w.w.server.find(item => item.id === id)!, {scheduledAt: body.scheduled_at, calendarAt: body.scheduled_at});
      resolve({});
    }));
    const pending = w.drop('p1', hour('2030-01-10T10:00:00Z'));
    await Promise.resolve();
    await Promise.resolve();
    expect(w.moves.getMoving()).toEqual(['p1']);
    expect(w.w.caches.get('week-1')!.posts['2030-01-10']?.map(card => card.id)).toEqual(['p1']);
    expect(w.w.caches.get('week-1')!.posts['2030-01-09']).toEqual([]);
    expect(w.moves.isDraggable(w.card('p1'))).toBe(false);
    release();
    await pending;
    expect(w.moves.getMoving()).toEqual([]);
    expect(w.cache().posts['2030-01-10']?.map(card => card.id)).toEqual(['p1']);
    expect(w.moves.isDraggable(w.card('p1'))).toBe(true);
  });

  it('a move into a free slot reloads the page, so the posting times shown are the server ones', async () => {
    const w = world([post('p1')]);
    await w.drop('p1', slot('2030-01-10T15:25:00Z'));
    expect(w.w.reloads).toBe(1);
  });
});

describe('what a move leaves alone', () => {
  it('a No Date draft dropped on a day says it moved, even when the status filter hides drafts afterwards', async () => {
    const w = world([post('d1', {status: 'draft', scheduleMode: null, scheduledAt: null, calendarAt: null})]);
    (w.moves.deps as MoveDeps).reload = async () => page([], 'UTC');
    await w.drop('d1', day('2030-01-10'));
    expect(w.success).toEqual(['Rescheduled your draft for Thu, Jan 10 at 9:00 AM.']);
    expect(w.w.rejected).toBe(0);
  });

  it('a move that does not touch No Date leaves the open No Date list as it is', async () => {
    const w = world([post('p1'), post('d1', {status: 'draft', scheduleMode: null, scheduledAt: null, calendarAt: null})]);
    const undated = {data: [w.card('d1') as PostCardDto], nextCursor: null};
    w.w.caches.set('week-1', {...w.cache(), undatedDrafts: undated});
    let shown: unknown;
    const original = (w.moves.deps as MoveDeps).guess;
    (w.moves.deps as MoveDeps).guess = (key, update) => {
      original(key, update);
      shown = w.w.caches.get(key)!.undatedDrafts;
    };
    await w.drop('p1', hour('2030-01-10T10:00:00Z'));
    expect(shown).toBe(undated);
  });

  it('a move that touches No Date puts the draft first in the list, and takes a scheduled draft out of it', async () => {
    const w = world([post('p1', {scheduleMode: 'custom'}), post('d1', {status: 'draft', scheduleMode: null, scheduledAt: null, calendarAt: null})]);
    const base = {...w.cache(), undatedDrafts: {data: [w.card('d1') as PostCardDto], nextCursor: null}};
    w.w.caches.set('week-1', base);
    let seen: string[] = [];
    const original = (w.moves.deps as MoveDeps).guess;
    (w.moves.deps as MoveDeps).guess = (key, update) => {
      original(key, update);
      seen = w.w.caches.get(key)!.undatedDrafts!.data.map(draft => draft.id);
    };
    await w.drop('p1', {kind: 'undated'});
    expect(seen).toEqual(['p1', 'd1']);
  });
});

describe('a move the server refuses or loses', () => {
  it('a time that passed meanwhile is refused with the reason and the card goes back', async () => {
    const w = world([post('p1')]);
    w.w.sendImpl = async () => {
      throw failure('Pick a time in the future.', 422);
    };
    await w.drop('p1', hour('2030-01-10T10:00:00Z'));
    expect(w.errors).toEqual(['Pick a time in the future.']);
    expect(w.w.rejected).toBe(1);
    expect(w.announcer.getMessage()).toBe('Item was dropped back in its original position.');
    expect(w.cache().posts['2030-01-09']?.map(card => card.id)).toEqual(['p1']);
  });

  it('a post that becomes due before the move reaches the server goes back with the reason', async () => {
    const w = world([post('p1')]);
    w.w.sendImpl = async () => {
      throw failure('This post is about to be published and cannot be moved.', 422);
    };
    await w.drop('p1', hour('2030-01-10T10:00:00Z'));
    expect(w.errors).toEqual(['This post is about to be published and cannot be moved.']);
  });

  it('a move the server cannot take goes back with the generic error', async () => {
    const w = world([post('p1')]);
    w.w.sendImpl = async () => {
      throw failure('Something went wrong!', 500);
    };
    await w.drop('p1', hour('2030-01-10T10:00:00Z'));
    expect(w.errors).toEqual(["Couldn't move this post. Try again."]);
    expect(w.cache().posts['2030-01-09']?.map(card => card.id)).toEqual(['p1']);
  });

  it('a move lost to the network goes back with the generic error', async () => {
    const w = world([post('p1')]);
    w.w.sendImpl = async () => {
      throw new TypeError('Failed to fetch');
    };
    await w.drop('p1', hour('2030-01-10T10:00:00Z'));
    expect(w.errors).toEqual(["Couldn't move this post. Try again."]);
    expect(w.w.rejected).toBe(1);
  });

  it('a post that started publishing meanwhile goes back showing its current status', async () => {
    const w = world([post('p1')]);
    w.w.sendImpl = async id => {
      Object.assign(w.w.server.find(item => item.id === id)!, {status: 'publishing'});
      throw failure('This post is about to be published and cannot be moved.', 422);
    };
    await w.drop('p1', hour('2030-01-10T10:00:00Z'));
    expect(w.cache().posts['2030-01-09']?.[0]).toMatchObject({id: 'p1', status: 'publishing'});
  });
});

describe('moves in flight', () => {
  it('a move answered while another is in flight is settled from the server, not from the guess on screen', async () => {
    const w = world([post('a'), post('b', {scheduledAt: '2030-01-09T16:00:00Z', calendarAt: '2030-01-09T16:00:00Z'})]);
    const releases: Record<string, () => void> = {};
    w.w.sendImpl = (id, body) => new Promise(resolve => (releases[id] = () => {
      Object.assign(w.w.server.find(item => item.id === id)!, {scheduledAt: body.scheduled_at, calendarAt: body.scheduled_at});
      resolve({});
    }));
    const first = w.drop('a', hour('2030-01-10T10:00:00Z'));
    const second = w.drop('b', hour('2030-01-10T11:00:00Z'));
    await Promise.resolve();
    await Promise.resolve();
    releases.a!();
    await first;
    // The other move is still on its way: nothing is settled and no reload brings back the old cell of "b".
    expect(w.w.reloads).toBe(0);
    expect(w.success).toEqual([]);
    releases.b!();
    await second;
    expect(w.w.reloads).toBe(1);
    expect(w.success).toHaveLength(2);
    expect(w.cache().posts['2030-01-10']?.map(card => card.id).sort()).toEqual(['a', 'b']);
  });

  it('an older move refused by the server and answered after a newer one still shows why', async () => {
    const w = world([post('a'), post('b', {scheduledAt: '2030-01-09T16:00:00Z', calendarAt: '2030-01-09T16:00:00Z'})]);
    const settle: Record<string, (ok: boolean) => void> = {};
    w.w.sendImpl = (id, body) => new Promise((resolve, reject) => (settle[id] = ok => {
      if (!ok) return reject(failure('That posting time was taken. Pick another one.', 422));
      Object.assign(w.w.server.find(item => item.id === id)!, {scheduledAt: body.scheduled_at, calendarAt: body.scheduled_at});
      resolve({});
    }));
    const older = w.drop('a', hour('2030-01-10T10:00:00Z'));
    const newer = w.drop('b', hour('2030-01-10T11:00:00Z'));
    await Promise.resolve();
    await Promise.resolve();
    settle.b!(true);
    await newer;
    settle.a!(false);
    await older;
    expect(w.errors).toEqual(['That posting time was taken. Pick another one.']);
    expect(w.cache().posts['2030-01-09']?.map(card => card.id)).toEqual(['a']);
    expect(w.cache().posts['2030-01-10']?.map(card => card.id)).toEqual(['b']);
  });

  it('a move answered after the view changed is not announced as done without knowing', async () => {
    const w = world([post('p1')]);
    let release!: () => void;
    w.w.sendImpl = () => new Promise(resolve => (release = () => resolve({})));
    const pending = w.drop('p1', hour('2030-01-10T10:00:00Z'));
    await Promise.resolve();
    await Promise.resolve();
    w.w.key = 'week-2';
    // The week the user moved to does not show the post.
    w.w.server.find(item => item.id === 'p1')!.calendarAt = '2030-01-10T10:00:00Z';
    const next = page([], 'UTC', {currentWeekStart: '2030-01-14'});
    w.w.caches.set('week-2', next);
    (w.moves.deps as MoveDeps).reload = async () => next;
    release();
    await pending;
    expect(w.success).toEqual([]);
    expect(w.errors).toEqual([]);
    expect(w.w.rejected).toBe(0);
  });

  it('a move answered after the view changed is still confirmed when the new view shows it moved', async () => {
    const w = world([post('p1')]);
    let release!: () => void;
    w.w.sendImpl = (id, body) => new Promise(resolve => (release = () => {
      Object.assign(w.w.server.find(item => item.id === id)!, {scheduledAt: body.scheduled_at, calendarAt: body.scheduled_at});
      resolve({});
    }));
    const pending = w.drop('p1', hour('2030-01-10T10:00:00Z'));
    await Promise.resolve();
    await Promise.resolve();
    w.w.key = 'week-2';
    release();
    await pending;
    expect(w.success).toHaveLength(1);
  });

  it('a move still saving when the week changes does not bring the old week back', async () => {
    const w = world([post('p1')]);
    let release!: () => void;
    w.w.sendImpl = (id, body) => new Promise(resolve => (release = () => {
      Object.assign(w.w.server.find(item => item.id === id)!, {scheduledAt: body.scheduled_at, calendarAt: body.scheduled_at});
      resolve({});
    }));
    const pending = w.drop('p1', hour('2030-01-10T10:00:00Z'));
    await Promise.resolve();
    await Promise.resolve();
    w.w.key = 'week-2';
    const reloaded: string[] = [];
    (w.moves.deps as MoveDeps).reload = async () => {
      reloaded.push(w.w.key);
      return page(w.w.server, 'UTC', {currentWeekStart: '2030-01-14'});
    };
    release();
    await pending;
    expect(reloaded).toEqual(['week-2']);
    expect(w.w.caches.get('week-2')).toBeUndefined();
  });

  it('two drops in a row both land', async () => {
    const w = world([post('a'), post('b', {scheduledAt: '2030-01-09T16:00:00Z', calendarAt: '2030-01-09T16:00:00Z'})]);
    await w.drop('a', hour('2030-01-10T10:00:00Z'));
    await w.drop('b', hour('2030-01-10T11:00:00Z'));
    expect(w.success).toHaveLength(2);
    expect(w.requests.map(request => request.id)).toEqual(['a', 'b']);
  });
});

describe('moving a queued post off its slot', () => {
  const queued = () => post('q1', {scheduleMode: 'queue', scheduledAt: '2030-01-09T15:00:00Z', calendarAt: '2030-01-09T15:00:00Z'});

  it('asks first, with the two times in the display zone; cancel leaves the post and sends nothing', async () => {
    const w = world([queued()], {zone: 'America/Sao_Paulo'});
    const asked: string[][] = [];
    w.w.dialog = async (from, to) => {
      asked.push([from, to]);
      return false;
    };
    await w.drop('q1', hour('2030-01-10T10:00:00Z'));
    expect(asked).toEqual([['2030-01-09T15:00:00Z', '2030-01-10T10:00:00Z']]);
    expect(w.requests).toEqual([]);
    expect(w.w.cancelled).toBe(1);
    expect(w.announcer.getMessage()).toBe('Item was dropped back in its original position.');
  });

  it('confirming makes the queued post custom and says its slot is free again', async () => {
    const w = world([queued()]);
    await w.drop('q1', hour('2030-01-10T10:00:00Z'));
    expect(w.requests[0]!.body).toEqual({action: 'reschedule', scheduled_at: '2030-01-10T10:00:00Z', queue_slot: false});
    expect(w.card('q1').scheduleMode).toBe('custom');
    expect(w.success[0]).toMatch(/Its time in the queue is free again\.$/);
  });

  it('dropping on a free slot of its own channel moves it in the queue without asking', async () => {
    const w = world([queued()]);
    let asked = 0;
    w.w.dialog = async () => {
      asked += 1;
      return true;
    };
    await w.drop('q1', slot('2030-01-10T15:25:00Z'));
    expect(asked).toBe(0);
    expect(w.requests[0]!.body.queue_slot).toBe(true);
    expect(w.card('q1').scheduleMode).toBe('queue');
  });

  it("a slot of another channel at the same time asks first", async () => {
    const w = world([queued()]);
    let asked = 0;
    w.w.dialog = async () => {
      asked += 1;
      return false;
    };
    await w.drop('q1', slot('2030-01-10T15:25:00Z', 'c2'));
    expect(asked).toBe(1);
    expect(w.requests).toEqual([]);
  });

  it('a slot past the queue window asks first and becomes custom', async () => {
    const w = world([queued()]);
    let asked = 0;
    w.w.dialog = async () => {
      asked += 1;
      return true;
    };
    await w.drop('q1', slot('2031-06-10T15:25:00Z', 'c1', false));
    expect(asked).toBe(1);
    expect(w.requests[0]!.body.queue_slot).toBe(false);
    expect(w.card('q1').scheduleMode).toBe('custom');
  });

  it('Esc on the dialog sends the card back and the next confirm still lands', async () => {
    const w = world([queued()]);
    w.w.dialog = async () => false;
    await w.drop('q1', hour('2030-01-10T10:00:00Z'));
    expect(w.requests).toEqual([]);
    expect(w.w.cancelled).toBe(1);
    w.w.dialog = async () => true;
    await w.drop('q1', hour('2030-01-10T11:00:00Z'));
    expect(w.requests).toHaveLength(1);
  });

  it('a custom time confirmed after its time has passed sends nothing and returns the card', async () => {
    const w = world([queued()]);
    w.w.dialog = async () => {
      w.w.now = new Date('2030-01-10T11:00:00Z');
      return true;
    };
    await w.drop('q1', hour('2030-01-10T10:00:00Z'));
    expect(w.requests).toEqual([]);
    expect(w.w.cancelled).toBe(1);
  });

  it('a custom time confirmed while it is still ahead keeps the time the dialog showed', async () => {
    const w = world([queued()]);
    w.w.dialog = async () => {
      w.w.now = new Date('2030-01-07T12:30:00Z');
      return true;
    };
    await w.drop('q1', hour('2030-01-10T10:00:00Z'));
    expect(w.requests[0]!.body.scheduled_at).toBe('2030-01-10T10:00:00Z');
  });

  it('a post that becomes due while the dialog is open goes back without a request', async () => {
    const w = world([queued()]);
    w.w.dialog = async () => {
      w.w.now = new Date('2030-01-09T14:59:30Z');
      return true;
    };
    await w.drop('q1', hour('2030-01-10T10:00:00Z'));
    expect(w.requests).toEqual([]);
  });

  it('the dialog text writes the dates in the order of the language and shows the year of another year', () => {
    const en = createAnnouncer({timezone: () => 'UTC', locale: 'en', t});
    const pt = createAnnouncer({timezone: () => 'UTC', locale: 'pt-BR', t});
    expect(en.describeInstant('2030-01-10T10:00:00Z', hour('2030-01-10T10:00:00Z'), null)).toBe('Thu, Jan 10 at 10:00 AM');
    expect(pt.describeInstant('2030-01-10T10:00:00Z', hour('2030-01-10T10:00:00Z'), null)).toMatch(/^qui\.?,? 10 de jan\.? at 10:00$/);
    expect(formatYmd({y: 2031, m: 1, d: 5})).toBe('2031-01-05');
  });
});
