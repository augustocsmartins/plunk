import {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';

import {classify} from '../media/mediaType';

import {readWorkspaceItem, updateBrowserStorage, writeWorkspaceItem} from './browserStorage';
import {asAddedFile} from './mediaEdits';
import type {ComposerAccount, DestinationOverride, MediaItem} from './types';

/**
 * The unfinished new post of a workspace, kept in this browser as it is written (TryPost `useComposerAutosave`): one draft
 * per user and workspace, written 800 ms after the last change, offered back by the "resume" dialog, dropped when the post
 * is saved or discarded, and dropped for every workspace when the user logs out.
 */
export const AUTOSAVE_DEBOUNCE_MS = 800;
/** The shape of a saved draft; a draft of another version is not offered back. */
export const AUTOSAVE_VERSION = 1;
const ITEM = 'composer.autosave';

export interface AutosaveMediaRef {
  id: string;
  upload_token?: string | null;
  created_at?: string;
  url: string;
  path?: string;
  type: 'image' | 'video' | 'document';
  mime_type?: string | null;
  original_filename?: string | null;
  source?: string;
  source_meta?: Record<string, unknown>;
  meta?: Record<string, unknown> | null;
  /** The item as it was added, before the media editor changed it for a network. */
  original?: AutosaveMediaRef;
}

export type AutosaveOverride = Omit<DestinationOverride, 'media' | 'media_edits'> & {media?: AutosaveMediaRef[]; media_edits?: AutosaveMediaRef[]};

export interface AutosaveSnapshot {
  version: typeof AUTOSAVE_VERSION;
  savedAt: string;
  content: string;
  overrides: Record<string, AutosaveOverride>;
  accountIds: string[];
  media: AutosaveMediaRef[];
  labelIds: string[];
  scheduleMode: string | null;
  /** The custom time as a UTC instant; older snapshots hold a composer-zone wall clock. */
  scheduledAt: string | null;
}

const filled = (value: unknown): boolean => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0);

export const toAutosaveMedia = (item: MediaItem): AutosaveMediaRef => ({
  id: item.id,
  upload_token: item.upload_token ?? null,
  ...(item.created_at ? {created_at: item.created_at} : {}),
  url: item.url,
  ...(item.path ? {path: item.path} : {}),
  type: classify(item) ?? 'image',
  mime_type: item.mime_type ?? null,
  original_filename: item.original_filename ?? null,
  meta: item.meta ?? null,
  ...(item.source ? {source: item.source} : {}),
  ...(item.source_meta ? {source_meta: item.source_meta} : {}),
  ...(filled(item.original) ? {original: toAutosaveMedia(item.original!)} : {}),
});

export const fromAutosaveMedia = (media: AutosaveMediaRef): MediaItem => ({
  id: media.id,
  url: media.url,
  ...(media.path ? {path: media.path} : {}),
  type: media.type,
  ...(media.mime_type ? {mime_type: media.mime_type} : {}),
  ...(media.original_filename ? {original_filename: media.original_filename} : {}),
  upload_token: media.upload_token ?? null,
  ...(media.created_at ? {created_at: media.created_at} : {}),
  ...(media.meta ? {meta: media.meta as MediaItem['meta']} : {}),
  ...(media.source ? {source: media.source} : {}),
  ...(media.source_meta ? {source_meta: media.source_meta} : {}),
  ...(filled(media.original) ? {original: fromAutosaveMedia(media.original!)} : {}),
});

/** An upload the server has pruned by now: temporary (it still has its token) and older than the retention. */
export const isExpiredUpload = (media: AutosaveMediaRef, retentionHours: number, now: Date = new Date()): boolean =>
  Boolean(media.upload_token) && Boolean(media.created_at) && retentionHours > 0 && new Date(media.created_at!).getTime() + retentionHours * 3_600_000 < now.getTime();

/** A network's override as the draft keeps it: its media lists as stored references. */
export const toAutosaveOverride = ({media, media_edits: mediaEdits, ...override}: DestinationOverride): AutosaveOverride => ({
  ...override,
  ...(Array.isArray(media) ? {media: media.map(toAutosaveMedia)} : {}),
  ...(Array.isArray(mediaEdits) ? {media_edits: mediaEdits.map(toAutosaveMedia)} : {}),
});

/**
 * The media a saved draft brings back, the shared items and each network's override, with no upload that expired: a shared
 * item whose upload expired gives its place to the live file a network edited it into (as added), else to its own live
 * original; an edit whose original expired points at the file that took the original's place, else starts from its own file.
 */
export function restoreSnapshotMedia(snapshot: AutosaveSnapshot, retentionHours: number, now: Date = new Date()): {media: MediaItem[]; overrides: Record<string, DestinationOverride>} {
  const isLive = (item: AutosaveMediaRef): boolean => !isExpiredUpload(item, retentionHours, now);
  const replacements = new Map<string, MediaItem>();
  const liveEdits = Object.values(snapshot.overrides).flatMap(override => override.media_edits ?? []).filter(isLive);

  const withLiveOriginal = (item: AutosaveMediaRef): MediaItem => {
    const restored = fromAutosaveMedia(item);
    if (!filled(item.original) || isLive(item.original!)) return restored;
    const replacement = replacements.get(item.original!.id);
    return {...restored, original: filled(replacement) ? replacement : asAddedFile(restored)};
  };

  const restoredShared = (item: AutosaveMediaRef): MediaItem[] => {
    if (isLive(item)) return [withLiveOriginal(item)];
    const edit = liveEdits.find(candidate => candidate.original?.id === item.id);
    if (filled(edit)) {
      const replacement = asAddedFile(fromAutosaveMedia(edit!));
      replacements.set(item.id, replacement);
      return [replacement];
    }
    if (filled(item.original) && isLive(item.original!)) return [asAddedFile(fromAutosaveMedia(item.original!))];
    return [];
  };

  const restoreMedia = (items: AutosaveMediaRef[]): MediaItem[] => items.filter(isLive).map(withLiveOriginal);

  const media = snapshot.media.flatMap(restoredShared);
  const overrides = Object.fromEntries(
    Object.entries(snapshot.overrides).map(([id, {media: own, media_edits: edits, ...rest}]) => [
      id,
      {...rest, ...(Array.isArray(own) ? {media: restoreMedia(own)} : {}), ...(Array.isArray(edits) ? {media_edits: restoreMedia(edits)} : {})} as DestinationOverride,
    ]),
  );
  return {media, overrides};
}

// A draft written or dropped in this tab or another one: `useHasUnfinishedPost` reads it again.
const listeners = new Set<() => void>();
let version = 0;
const draftChanged = (): void => {
  version += 1;
  listeners.forEach(listener => listener());
};
let followsOtherTabs = false;
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  if (!followsOtherTabs && typeof window !== 'undefined') {
    followsOtherTabs = true;
    window.addEventListener('storage', draftChanged);
  }
  return () => listeners.delete(listener);
};

/** Drops the draft of one workspace, once its post is saved. */
export function clearComposerAutosave(userId: string | undefined, workspaceId: string | undefined): void {
  if (!userId || !workspaceId) return;
  writeWorkspaceItem(userId, workspaceId, ITEM, undefined);
  draftChanged();
}

/** Drops the user's drafts in every workspace, on logout; their other items stay. */
export function clearAllComposerAutosaves(userId: string): void {
  updateBrowserStorage(userId, storage => ({
    ...storage,
    workspaces: Object.fromEntries(Object.entries(storage.workspaces).map(([workspaceId, items]) => [workspaceId, {...items, [ITEM]: undefined}])),
  }));
  draftChanged();
}

const isSnapshot = (value: unknown): value is AutosaveSnapshot => {
  if (typeof value !== 'object' || value === null) return false;
  const snapshot = value as Partial<AutosaveSnapshot>;
  return (
    snapshot.version === AUTOSAVE_VERSION &&
    typeof snapshot.content === 'string' &&
    Array.isArray(snapshot.accountIds) &&
    Array.isArray(snapshot.media) &&
    Array.isArray(snapshot.labelIds) &&
    typeof snapshot.overrides === 'object' &&
    snapshot.overrides !== null
  );
};

export function readAutosave(userId: string | undefined, workspaceId: string | undefined): AutosaveSnapshot | null {
  if (!userId || !workspaceId) return null;
  const stored = readWorkspaceItem(userId, workspaceId, ITEM);
  return isSnapshot(stored) ? stored : null;
}

/** The unfinished new post of the current workspace, saved in this browser as it is written. */
export function useComposerAutosave(userId: string | undefined, workspaceId: string | undefined) {
  const [saved, setSaved] = useState<AutosaveSnapshot | null>(() => readAutosave(userId, workspaceId));
  const pending = useRef<AutosaveSnapshot | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
  }, []);
  const flush = useCallback(() => {
    const snapshot = pending.current;
    cancel();
    if (snapshot && userId && workspaceId) {
      writeWorkspaceItem(userId, workspaceId, ITEM, snapshot);
      draftChanged();
    }
  }, [cancel, userId, workspaceId]);
  const save = useCallback(
    (snapshot: AutosaveSnapshot) => {
      pending.current = snapshot;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, AUTOSAVE_DEBOUNCE_MS);
    },
    [flush],
  );
  const clear = useCallback(() => {
    cancel();
    setSaved(null);
    clearComposerAutosave(userId, workspaceId);
  }, [cancel, userId, workspaceId]);

  // Whatever is waiting when the composer goes away is written, so closing never loses the last 800 ms.
  useEffect(() => flush, [flush]);

  return {saved, save, flush, clear};
}

/** What the "resume your unfinished post" dialog shows: its channels that still exist, its media within the retention, its first line. */
export function autosavePreview(saved: AutosaveSnapshot | null, accounts: ComposerAccount[], retentionHours: number, now: Date = new Date()) {
  return {
    accounts: (saved?.accountIds ?? []).flatMap(id => accounts.find(candidate => candidate.id === id) ?? []),
    mediaCount: (saved?.media ?? []).filter(item => !isExpiredUpload(item, retentionHours, now)).length,
    preview:
      (saved?.content ?? '')
        .split('\n')
        .map(line => line.trim())
        .find(Boolean) ?? '',
  };
}

/** Whether a saved draft holds what the resume dialog offers back: text, a channel that still exists, or media within the retention. */
export function isUnfinished(snapshot: AutosaveSnapshot | null, channelIds: string[], retentionHours: number, now: Date = new Date()): boolean {
  if (!snapshot) return false;
  if (snapshot.content.trim() !== '') return true;
  if (snapshot.accountIds.some(id => channelIds.includes(id))) return true;
  return snapshot.media.some(item => !isExpiredUpload(item, retentionHours, now));
}

/** Whether the workspace has a new post left unfinished in this browser (the sidebar's New post button marks it). */
export function useHasUnfinishedPost(userId: string | undefined, workspaceId: string | undefined, channelIds: string[], retentionHours = 24): boolean {
  useSyncExternalStore(subscribe, () => version, () => 0);
  return isUnfinished(readAutosave(userId, workspaceId), channelIds, retentionHours);
}
