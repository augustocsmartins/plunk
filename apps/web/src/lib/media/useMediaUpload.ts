import {useEffect, useMemo, useRef, useSyncExternalStore} from 'react';

import {directUpload, MediaUploadQueue, type MediaUploadQueueOptions} from './uploadClient';

/** One upload queue for a component (TryPost `useMediaUpload`); it aborts what is running when the component goes away. */
export function useMediaUpload(options: MediaUploadQueueOptions) {
  const latest = useRef(options);
  latest.current = options;
  const queue = useMemo(
    () =>
      new MediaUploadQueue({
        workspaceId: options.workspaceId,
        limits: () => latest.current.limits(),
        onReady: (item, key, replaces) => latest.current.onReady(item, key, replaces),
        upload: (file, handlers) => (latest.current.upload ? latest.current.upload(file, handlers) : defaultUpload(latest.current.workspaceId, file, handlers)),
      }),
    [options.workspaceId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => () => queue.dispose(), [queue]);
  const state = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  return {...state, queue, add: queue.add, retry: queue.retry, cancel: queue.cancel, remove: queue.remove, clear: queue.clear, addPending: queue.addPending, resolvePending: queue.resolvePending};
}

const defaultUpload = (workspaceId: string, file: File, handlers: {signal: AbortSignal; onProgress: (percent: number) => void}) => directUpload({workspaceId, file, ...handlers});
