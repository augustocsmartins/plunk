import {createPopupNonce, fetchJson, openSourcePopup, popupApiUrl, waitForPopupResult} from './popup';

export type GoogleMediaSource = 'google_drive' | 'google_photos';

export interface GoogleSignIn<T> {
  popup: Window;
  result: Promise<T | null>;
}

/**
 * Opens Google's sign-in for one source in a popup (synchronously, inside the click, so pop-up blockers let it through). The
 * server runs the OAuth flow and keeps the result under the popup's nonce; once the popup says it is done, the result is
 * claimed from the server exactly once. Null when the browser blocked the popup (a toast says so).
 */
export function signInWithGoogle<T>(workspaceId: string, source: GoogleMediaSource, size: {width: number; height: number}, signal?: AbortSignal): GoogleSignIn<T> | null {
  const nonce = createPopupNonce();
  const popup = openSourcePopup(popupApiUrl(`/workspaces/${workspaceId}/media/google/start`, {source, nonce}), `${source}-${nonce}`, size.width, size.height);
  if (!popup) return null;
  return {
    popup,
    result: waitForPopupResult<T>({
      popup,
      source,
      nonce,
      signal,
      failureMessage: 'Could not connect to Google. Please try again.',
      fromMessage: () => null,
      fromServer: () => fetchJson<T>('POST', `/workspaces/${workspaceId}/media/google/returns/${nonce}`),
    }),
  };
}
