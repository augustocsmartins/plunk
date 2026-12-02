import {useEffect, useMemo, useRef} from 'react';
import {toast} from 'sonner';

import {t} from '../i18n';
import {network} from '../network';
import {type CompletedUpload, type MediaUploadQueue, toMedia, type UploadedMedia} from '../media/uploadClient';
import type {MediaImportStarted} from './types';

export type MediaImportRequest = Record<string, unknown>;

interface ImportStatus {
  status: 'pending' | 'done' | 'failed';
  media: CompletedUpload | null;
  reason: string | null;
  replaces: string | null;
}

/** The text of an import failure reason; an unknown one reads as a generic failure. */
export function importErrorMessage(reason: string): string {
  switch (reason) {
    case 'unreachable':
      return t('The file could not be downloaded from the source.');
    case 'host_not_allowed':
      return t('This source is not allowed to serve the file.');
    case 'type_not_allowed':
      return t("This file type isn't supported.");
    case 'too_large':
      return t('This file is too large.');
    case 'session_expired':
      return t('Your session expired. Open the source again.');
    case 'video_not_ready':
      return t('Google Photos is still processing this video. Try again in a few minutes.');
    case 'canva_export_failed':
      return t('Could not bring your design back from Canva. Please try again.');
    default:
      return t('The file could not be imported. Please try again.');
  }
}

/** Why an import could not start: the server's message, else a generic failure. */
const startFailureMessage = (error: unknown): string => {
  const message = (error as {message?: unknown} | null)?.message;
  return typeof message === 'string' && message.trim() !== '' ? message : t('The file could not be imported. Please try again.');
};

/** Starts a queued import of a pick; the ids of the imports it started, in tile order, or none (after a toast saying why). */
export async function startMediaImport(workspaceId: string, payload: MediaImportRequest): Promise<string[]> {
  try {
    const response = await network.fetch<{data: {import_ids: string[]}}>('POST', `/workspaces/${workspaceId}/media/imports`, payload as never);
    return response.data.import_ids;
  } catch (error) {
    toast.error(startFailureMessage(error));
    return [];
  }
}

const FIRST_DELAY_MS = 600;
const MAX_DELAY_MS = 5000;
const GIVE_UP_MS = 15 * 60 * 1000;

/**
 * Waits for started imports until each file is a temporary upload or the import failed (TryPost `useMediaImport`). Plunk has no
 * workspace socket, so the status is read right after the tile appears, then again with a growing wait (0.6 s up to 5 s).
 * Failures toast; successes are shown by the tile they fill. A tile removed meanwhile stops waiting for it.
 */
export function useMediaImport(workspaceId: string, queue: MediaUploadQueue | undefined, options: {firstDelayMs?: number} = {}) {
  const disposed = useRef(false);
  const firstDelay = options.firstDelayMs ?? FIRST_DELAY_MS;
  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
    };
  }, []);

  return useMemo(() => {
    const wanted = (importId: string): boolean => !disposed.current && Boolean(queue?.getSnapshot().imports.some(entry => entry.key === importId && entry.state === 'importing'));

    const wait = async (importId: string): Promise<{item: UploadedMedia; replaces: string | null} | string | null> => {
      const startedAt = Date.now();
      let delay = firstDelay;
      let first = true;
      while (wanted(importId) && Date.now() - startedAt < GIVE_UP_MS) {
        let status: ImportStatus;
        try {
          status = (await network.fetch<{data: ImportStatus}>('GET', `/workspaces/${workspaceId}/media/imports/${importId}`)).data;
        } catch {
          return 'unreachable';
        }
        if (!wanted(importId)) return null;
        if (status.status === 'done') return status.media ? {item: toMedia(status.media), replaces: status.replaces} : 'unreachable';
        if (status.status === 'failed') return status.reason && status.reason !== '' ? status.reason : 'unreachable';
        if (!first) delay = Math.min(delay * 1.5, MAX_DELAY_MS);
        first = false;
        await new Promise(resolve => setTimeout(resolve, delay));
      }
      return null;
    };

    /** Shows a started import as a pending tile and fills or fails that tile when the import settles. Resolves once it settled. */
    const track = async ({importId, label, replaces = null}: MediaImportStarted): Promise<void> => {
      if (!queue) return;
      queue.addPending(importId, label, replaces);
      const result = await wait(importId);
      if (result === null) return;
      if (typeof result === 'string') {
        queue.resolvePending(importId, null, result);
        if (!disposed.current) toast.error(importErrorMessage(result));
        return;
      }
      queue.resolvePending(importId, result.item);
    };
    return {track};
  }, [workspaceId, queue, firstDelay]);
}
