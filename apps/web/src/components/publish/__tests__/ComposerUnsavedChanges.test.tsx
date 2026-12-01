import {act, renderHook} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {type GuardRouter, useComposerUnsavedChanges} from '../../../lib/composer/unsavedChanges';

function fakeRouter(asPath = '/publish/queue'): GuardRouter & {handlers: Record<string, (...args: never[]) => void>; popGuard: () => boolean; emitted: string[]} {
  const handlers: Record<string, (...args: never[]) => void> = {};
  let pop: () => boolean = () => true;
  const emitted: string[] = [];
  return {
    asPath,
    push: vi.fn(),
    back: vi.fn(),
    beforePopState: callback => void (pop = callback as () => boolean),
    events: {on: (event, handler) => void (handlers[event] = handler), off: event => void delete handlers[event], emit: event => void emitted.push(event)},
    handlers,
    popGuard: () => pop(),
    emitted,
  };
}

interface Props {
  editing?: boolean;
  text?: string;
  uploading?: boolean;
  open?: boolean;
}

function setup(initial: Props = {}) {
  const router = fakeRouter();
  const close = vi.fn();
  const props = {editing: true, text: 'saved text', uploading: false, open: true, ...initial};
  const view = renderHook((current: Props) => {
    const merged = {...props, ...current};
    return useComposerUnsavedChanges({router, editingSavedPost: merged.editing!, isOpen: () => merged.open!, close, snapshot: () => JSON.stringify({text: merged.text}), ready: true, uploading: () => merged.uploading!});
  }, {initialProps: {} as Props});
  return {router, close, view, change: (next: Props) => view.rerender(next)};
}

afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
  vi.spyOn(window.history, 'go').mockImplementation(() => undefined);
  vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
});

// Ported from TryPost: tests/Browser/ComposerUnsavedChangesTest.php (the guard's rules; Next's router instead of Inertia).
describe('composer unsaved changes', () => {
  it('closing an edited post without changes asks nothing', () => {
    const {view, close} = setup();
    act(() => view.result.current.guard(close));
    expect(close).toHaveBeenCalledTimes(1);
    expect(view.result.current.confirming).toBe(false);
  });

  it('closing an untouched post of any network asks nothing, even when its settings fill in on their own', () => {
    const {view, close, change} = setup();
    change({text: 'filled in by a settings load'});
    act(() => view.result.current.guard(close));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('closing an edited post with unsaved changes asks first, keeps it open on cancel and drops the changes on discard', () => {
    const {view, close, change} = setup();
    act(() => view.result.current.markInteracted());
    change({text: 'changed'});
    act(() => view.result.current.guard(close));
    expect(view.result.current.confirming).toBe(true);
    expect(close).not.toHaveBeenCalled();
    act(() => view.result.current.keepEditing());
    expect(view.result.current.confirming).toBe(false);
    expect(close).not.toHaveBeenCalled();
    act(() => view.result.current.guard(close));
    act(() => view.result.current.discard());
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('undoing the edit after keeping it closes without asking', () => {
    const {view, close, change} = setup();
    act(() => view.result.current.markInteracted());
    change({text: 'changed'});
    act(() => view.result.current.guard(close));
    act(() => view.result.current.keepEditing());
    change({text: 'saved text'});
    act(() => view.result.current.guard(close));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('saving an edited post closes it without asking', () => {
    const {view, close, change} = setup();
    act(() => view.result.current.markInteracted());
    change({text: 'changed'});
    act(() => view.result.current.markSaved());
    act(() => view.result.current.guard(close));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('closing a new post with text never asks, since it is kept as an autosaved draft', () => {
    const {view, close, change} = setup({editing: false});
    act(() => view.result.current.markInteracted());
    change({text: 'a long new post'});
    act(() => view.result.current.guard(close));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('switching only the schedule of an edited post asks before closing', () => {
    const router = fakeRouter();
    const close = vi.fn();
    let mode = 'now';
    const view = renderHook(() => useComposerUnsavedChanges({router, editingSavedPost: true, isOpen: () => true, close, snapshot: () => JSON.stringify({scheduleMode: mode}), ready: true, uploading: () => false}));
    act(() => view.result.current.markInteracted());
    mode = 'next';
    act(() => view.result.current.guard(close));
    expect(view.result.current.confirming).toBe(true);
  });

  it('closing an edited post while a file is still uploading asks first', () => {
    const {view, close, change} = setup();
    change({uploading: true});
    act(() => view.result.current.guard(close));
    expect(view.result.current.confirming).toBe(true);
  });

  it('following an app link away from an edited post asks first and leaves only on discard', () => {
    const {view, router, change} = setup();
    act(() => view.result.current.markInteracted());
    change({text: 'changed'});
    const start = router.handlers.routeChangeStart as unknown as (url: string) => void;
    act(() => expect(() => start('/contacts')).toThrow());
    expect(router.emitted).toContain('routeChangeError');
    expect(view.result.current.confirming).toBe(true);
    expect(router.push).not.toHaveBeenCalled();
    act(() => view.result.current.discard());
    expect(router.push).toHaveBeenCalledWith('/contacts');
  });

  it('a visit that only changes the query of the same page is never held', () => {
    const {view, router, change} = setup();
    act(() => view.result.current.markInteracted());
    change({text: 'changed'});
    const start = router.handlers.routeChangeStart as unknown as (url: string, options?: {shallow: boolean}) => void;
    expect(() => start('/publish/queue?compose=1', {shallow: true})).not.toThrow();
    expect(() => start('/publish/queue')).not.toThrow();
  });

  it('the browser back button on an edited post asks first, keeps the edit on cancel and goes back on discard', () => {
    const {view, router, change} = setup();
    act(() => view.result.current.markInteracted());
    change({text: 'changed'});
    let allowed = true;
    act(() => void (allowed = router.popGuard()));
    expect(allowed).toBe(false);
    expect(window.history.go).toHaveBeenCalledWith(1);
    expect(view.result.current.confirming).toBe(true);
    act(() => view.result.current.keepEditing());
    expect(window.history.back).not.toHaveBeenCalled();
    // The step forward that puts the address back is itself a refused pop, then asks again on the next back.
    act(() => void router.popGuard());
    act(() => void router.popGuard());
    act(() => view.result.current.discard());
    expect(window.history.back).toHaveBeenCalledTimes(1);
  });

  it('the browser back button on an untouched post closes it without asking', () => {
    const {router} = setup();
    expect(router.popGuard()).toBe(true);
  });

  it('after saving or discarding an edited post the browser back button does not reopen it or ask', () => {
    const {view, router, change} = setup();
    act(() => view.result.current.markInteracted());
    change({text: 'changed'});
    act(() => view.result.current.markSaved());
    expect(router.popGuard()).toBe(true);
    const second = setup();
    act(() => second.view.result.current.markInteracted());
    second.change({text: 'changed'});
    act(() => second.view.result.current.guard(second.close));
    act(() => second.view.result.current.discard());
    expect(second.router.popGuard()).toBe(true);
  });

  it('pressing back again while the unsaved changes question is open keeps the edit and still asks', () => {
    const {view, router, change} = setup();
    act(() => view.result.current.markInteracted());
    change({text: 'changed'});
    act(() => void router.popGuard());
    act(() => void router.popGuard());
    act(() => void router.popGuard());
    expect(view.result.current.confirming).toBe(true);
    expect(window.history.back).not.toHaveBeenCalled();
  });

  it('reloading or closing the tab asks with the browser prompt only while there are unsaved changes', () => {
    const {view, change} = setup();
    const clean = new Event('beforeunload', {cancelable: true});
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    act(() => view.result.current.markInteracted());
    change({text: 'changed'});
    const dirty = new Event('beforeunload', {cancelable: true});
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it('a composer that is not open holds nothing', () => {
    const {view, close, change} = setup();
    act(() => view.result.current.markInteracted());
    change({text: 'changed', open: false});
    act(() => view.result.current.guard(close));
    expect(close).toHaveBeenCalledTimes(1);
  });
});
