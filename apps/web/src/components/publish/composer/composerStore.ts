import type {PostDto} from '@plunk/types';
import {useSyncExternalStore} from 'react';

import type {ComposerInitialDraft} from '../../../lib/composer/types';

/** What opens the composer (TryPost `useGlobalPostComposer`): a day or a queue slot picked on the calendar, channels, a draft, the assistant. */
export interface PostComposerRequest {
  id: number;
  date: string | null;
  assistant: boolean;
  socialAccountIds: string[];
  draft: ComposerInitialDraft | null;
  queueSlot: string | null;
  /** A saved post to edit (the card's Edit, `?edit=<id>`, a copy just made): the composer opens on it and saves with `PUT`. */
  edit: PostDto | null;
  /** The idea the post is made from: once the post is saved the idea links to it (decision D10). */
  ideaId: string | null;
}

let nextId = 0;
let request: PostComposerRequest | null = null;
let openDialogs = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function openPostComposer(options: Partial<Omit<PostComposerRequest, 'id'>> = {}): void {
  if (typeof window === 'undefined') return;
  request = {id: ++nextId, date: options.date ?? null, assistant: options.assistant ?? false, socialAccountIds: options.socialAccountIds ?? [], draft: options.draft ?? null, queueSlot: options.queueSlot ?? null, edit: options.edit ?? null, ideaId: options.ideaId ?? null};
  emit();
}

export function closePostComposer(): void {
  request = null;
  emit();
}

/** The request the global composer is showing, or null. */
export const usePostComposerRequest = (): PostComposerRequest | null => useSyncExternalStore(subscribe, () => request, () => null);

/** Counts a composer dialog on screen, however it opened (the global one, or an edit dialog). */
export function trackComposerOpen(open: boolean): () => void {
  if (!open) return () => undefined;
  openDialogs += 1;
  emit();
  return () => {
    openDialogs -= 1;
    emit();
  };
}

/** Whether a post composer is on screen. */
export const useIsPostComposerOpen = (): boolean => useSyncExternalStore(subscribe, () => request !== null || openDialogs > 0, () => false);
