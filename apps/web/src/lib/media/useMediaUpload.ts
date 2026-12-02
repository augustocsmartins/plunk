import {useEffect, useState, useSyncExternalStore} from 'react';

import {directUpload, MediaUploadQueue, type MediaUploadQueueOptions} from './uploadClient';

/** One upload queue for a component (TryPost `useMediaUpload`); it aborts what is running when the component goes away. */
export function useMediaUpload(options: MediaUploadQueueOptions) {
  // One queue per workspace: a new workspace gets a new queue (state adjusted while rendering).
  const [created, setCreated] = useState(() => ({workspaceId: options.workspaceId, queue: new MediaUploadQueue(withUpload(options))}));
  let queue = created.queue;
  if (created.workspaceId !== options.workspaceId) {
    queue = new MediaUploadQueue(withUpload(options));
    setCreated({workspaceId: options.workspaceId, queue});
  }
  // The queue always calls the options of the latest render.
  useEffect(() => {
    queue.setOptions(withUpload(options));
  });
  useEffect(() => () => queue.dispose(), [queue]);
  const state = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  return {...state, queue, add: queue.add, retry: queue.retry, cancel: queue.cancel, remove: queue.remove, clear: queue.clear, addPending: queue.addPending, resolvePending: queue.resolvePending};
}

/** The options with the direct-to-bucket upload as the default `upload`. */
const withUpload = (options: MediaUploadQueueOptions): MediaUploadQueueOptions => ({
  ...options,
  upload: (file, handlers) => (options.upload ? options.upload(file, handlers) : directUpload({workspaceId: options.workspaceId, file, ...handlers})),
});
