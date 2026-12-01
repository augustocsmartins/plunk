import {useSyncExternalStore} from 'react';

/** Whether a media query matches, kept in sync (false on the server and where `matchMedia` is missing). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    listener => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined;
      const list = window.matchMedia(query);
      list.addEventListener?.('change', listener);
      return () => list.removeEventListener?.('change', listener);
    },
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
    () => false,
  );
}

/** Tailwind's `md` (768px) and up. */
export const useIsDesktop = (): boolean => useMediaQuery('(min-width: 768px)');
