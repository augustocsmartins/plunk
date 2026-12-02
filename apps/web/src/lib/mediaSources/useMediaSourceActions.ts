import {useCallback, useEffect, useRef} from 'react';

import type {MediaItem} from '../composer/types';
import type {MediaUploadQueue} from '../media/uploadClient';
import {canvaDesignId, editInCanva} from './canva';
import {useMediaImport} from './useMediaImport';

/** What a tray does with the external sources: shows an import as a pending tile, and reopens a Canva design in place of its tile. */
export function useMediaSourceActions(workspaceId: string, queue: MediaUploadQueue | undefined, options: {firstDelayMs?: number} = {}) {
  const {track} = useMediaImport(workspaceId, queue, options);
  const waits = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    waits.current = controller;
    return () => controller.abort();
  }, []);

  /** Opens the design behind a Canva-made tile; what comes back replaces that tile. */
  const editItemInCanva = useCallback(
    async (item: MediaItem) => {
      if (!canvaDesignId(item)) return;
      const result = await editInCanva(workspaceId, item.id, waits.current.signal);
      if (result) await track({importId: result.importId, label: 'Canva', replaces: result.replaces ?? item.id});
    },
    [workspaceId, track],
  );
  return {track, editItemInCanva};
}
