import {useCallback, useEffect, useRef, useState} from 'react';

/** The part of the Next.js router the guard uses (so tests can pass a stand-in). */
export interface GuardRouter {
  asPath: string;
  push: (url: string) => unknown;
  back: () => void;
  beforePopState: (callback: (state: unknown) => boolean) => void;
  events: {on: (event: string, handler: (...args: never[]) => void) => void; off: (event: string, handler: (...args: never[]) => void) => void; emit: (event: string, ...args: unknown[]) => void};
}

/**
 * Asks before unsaved work is lost (TryPost `useUnsavedChanges`): closing what holds it (through `guard`), a visit to
 * another page of the app, the browser's back button, and reloading or closing the tab (the browser's own prompt). The
 * Inertia history doubling TryPost needs is not needed here: Next's `beforePopState` can refuse a back step, and the URL
 * the refused step moved to is put back with a step forward.
 */
export function useUnsavedChanges(router: GuardRouter, isDirty: () => boolean, close: () => void) {
  const [confirming, setConfirming] = useState(false);
  const pending = useRef<(() => void) | null>(null);
  const discarded = useRef(false);
  const restoring = useRef(false);
  const dirty = useRef(isDirty);
  useEffect(() => {
    dirty.current = isDirty;
  });
  const holds = useCallback(() => !discarded.current && dirty.current(), []);

  const guard = useCallback(
    (action: () => void) => {
      if (!holds()) {
        action();
        return;
      }
      pending.current = action;
      setConfirming(true);
    },
    [holds],
  );

  const discard = useCallback(() => {
    const action = pending.current;
    pending.current = null;
    setConfirming(false);
    if (!action) return;
    discarded.current = true;
    action();
  }, []);

  const keepEditing = useCallback(() => {
    pending.current = null;
    setConfirming(false);
  }, []);

  /** A visit to another page: held, then repeated when the user discards. */
  useEffect(() => {
    const onStart = (url: string, options?: {shallow?: boolean}) => {
      if (!holds() || options?.shallow || url === router.asPath) return;
      router.events.emit('routeChangeError');
      guard(() => void router.push(url));
      // Next cancels a route change when the handler throws this exact string.
      throw 'Route change aborted by the unsaved changes guard';
    };
    router.events.on('routeChangeStart', onStart as never);
    return () => router.events.off('routeChangeStart', onStart as never);
  }, [router, holds, guard]);

  /** The back button: refused while there is unsaved work, then asked about; discarding goes back. */
  useEffect(() => {
    router.beforePopState(() => {
      if (restoring.current) {
        restoring.current = false;
        return false;
      }
      if (!holds()) return true;
      restoring.current = true;
      window.history.go(1);
      guard(() => window.history.back());
      return false;
    });
    return () => router.beforePopState(() => true);
  }, [router, holds, guard]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!holds()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [holds]);

  return {confirming, guard, discard, keepEditing};
}

export interface ComposerUnsavedOptions {
  router: GuardRouter;
  /** Only an edit of a saved post can lose work: a new post is autosaved. */
  editingSavedPost: boolean;
  isOpen: () => boolean;
  close: () => void;
  /** What saving would send plus the schedule: any change the person makes changes this text. */
  snapshot: () => string;
  /** The composition can be read: every selected channel is known. */
  ready: boolean;
  /** A file still uploading: closing would lose it before it joins the post. */
  uploading: () => boolean;
}

/**
 * The composer's unsaved-changes guard: compares what saving would send with what it would have sent when the post opened.
 * Settings fill some values in on their own once their data loads, so the opened state is taken again at the person's
 * first interaction and nothing counts before it.
 */
export function useComposerUnsavedChanges(options: ComposerUnsavedOptions) {
  const {ready, snapshot} = options;
  const opened = useRef<string | null>(null);
  const interacted = useRef(false);
  const saved = useRef(false);

  useEffect(() => {
    if (ready && opened.current === null) opened.current = snapshot();
  });

  const markInteracted = useCallback(() => {
    if (interacted.current) return;
    interacted.current = true;
    if (opened.current !== null) opened.current = snapshot();
  }, [snapshot]);
  const markSaved = useCallback(() => {
    saved.current = true;
  }, []);

  const hasUnsavedChanges = (): boolean => options.editingSavedPost && options.isOpen() && !saved.current && (options.uploading() || (interacted.current && opened.current !== null && snapshot() !== opened.current));
  const guard = useUnsavedChanges(options.router, hasUnsavedChanges, options.close);
  return {...guard, markInteracted, markSaved, hasUnsavedChanges};
}
