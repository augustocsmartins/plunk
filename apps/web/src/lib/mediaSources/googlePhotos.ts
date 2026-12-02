import {fetchJson} from './popup';
import {signInWithGoogle} from './googleSignIn';

export interface GooglePhotosPick {
  sessionId: string;
}

interface Polling {
  interval_ms: number;
  timeout_ms: number;
}
interface ClaimedSession {
  session_id: string;
  polling: Polling;
}
interface SessionStatus {
  media_items_set: boolean;
  polling: Polling;
}

const POPUP_SIZE = {width: 1000, height: 760};
const wait = (milliseconds: number): Promise<void> => new Promise(resolve => window.setTimeout(resolve, milliseconds));

const discardSession = (workspaceId: string, sessionId: string): void => {
  void fetchJson('DELETE', `/workspaces/${workspaceId}/media/google-photos/sessions/${sessionId}`).catch(() => undefined);
};

/**
 * Polls the session until the user picked or Google's timeout passed. Whether the window was closed cannot be told (Google's
 * picker cuts the popup off from this window), so a picker closed without choosing is discarded when the session times out.
 */
async function waitForPick(workspaceId: string, popup: Pick<Window, 'close'>, session: ClaimedSession): Promise<GooglePhotosPick | null> {
  const deadline = Date.now() + session.polling.timeout_ms;
  let interval = session.polling.interval_ms;
  while (Date.now() < deadline) {
    await wait(interval);
    let status: SessionStatus;
    try {
      status = await fetchJson<SessionStatus>('GET', `/workspaces/${workspaceId}/media/google-photos/sessions/${session.session_id}`);
    } catch (error) {
      popup.close();
      discardSession(workspaceId, session.session_id);
      throw error;
    }
    if (status.media_items_set) {
      popup.close();
      return {sessionId: session.session_id};
    }
    interval = status.polling.interval_ms;
  }
  popup.close();
  discardSession(workspaceId, session.session_id);
  return null;
}

/**
 * Photos and videos from the user's Google Photos library, confirmed with Google's "Done". A popup opens inside the click on
 * Google's sign-in; the server then creates the picker session with the token it keeps, and the popup moves on to the picker.
 * Resolves the session the server imports every picked item from, or null when the popup was blocked, sign-in failed (a toast
 * says why) or the session timed out without a choice.
 */
export async function pickFromGooglePhotos(workspaceId: string, signal?: AbortSignal): Promise<GooglePhotosPick | null> {
  const signIn = signInWithGoogle<ClaimedSession>(workspaceId, 'google_photos', POPUP_SIZE, signal);
  if (!signIn) return null;
  const session = await signIn.result;
  if (!session?.session_id) return null;
  return waitForPick(workspaceId, signIn.popup, session);
}
