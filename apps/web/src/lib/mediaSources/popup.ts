import {toast} from 'sonner';

import {API_URI} from '../constants';
import {t} from '../i18n';
import {network} from '../network';

export interface PopupResult {
  type?: string;
  source?: string;
  nonce?: string | null;
  success?: boolean;
  import_id?: string | null;
  replaces?: string | null;
  message?: string | null;
}

/** Same-origin channel the popup page reports on (TryPost `trypost.media-source-popup`); also written by the popup page. */
export const MEDIA_SOURCE_POPUP_CHANNEL = 'plunk.media-source-popup';
export const POPUP_MESSAGE_TYPE = 'media-source-popup';

const FAST_POLL_MS = 5000;
const FAST_POLL_WINDOW_MS = 2 * 60 * 1000;
const SLOW_POLL_MS = 30 * 1000;
const RATE_LIMIT_BACKOFF_MS = 60 * 1000;
const MAX_RATE_LIMIT_BACKOFF_MS = 5 * 60 * 1000;
const WAIT_LIMIT_MS = 60 * 60 * 1000;

const responseStatus = (error: unknown): number | undefined => (error as {status?: number} | null)?.status;

/** The nonce a popup's result is matched by (16 to 64 URL-safe characters). */
export function createPopupNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The API route a popup opens: the browser navigates there with the session cookie, the way the social sign-ins do. */
export const popupApiUrl = (path: string, query: Record<string, string>): string => `${API_URI}${path}?${new URLSearchParams(query).toString()}`;

/** The popup error messages by the code the API puts in the redirect. */
export function popupMessage(code: string | null | undefined): string {
  switch (code) {
    case 'google_connect_failed':
      return t('Could not connect to Google. Please try again.');
    case 'scope_not_granted':
      return t('Plunk needs access to the file you pick. Try again and allow it.');
    case 'canva_connect_failed':
      return t('Could not connect to Canva. Please try again.');
    case 'canva_export_failed':
      return t('Could not bring your design back from Canva. Please try again.');
    case 'canva_edit_failed':
      return t('This design could not be opened in Canva. It may have been deleted, or your Canva account has no access to it.');
    default:
      return code ?? '';
  }
}

/** Opens a centred popup; null (after a toast) when the browser blocked it. */
export function openSourcePopup(url: string, name: string, width: number, height: number): Window | null {
  const left = window.screenX + Math.max(0, (window.outerWidth - width) / 2);
  const top = window.screenY + Math.max(0, (window.outerHeight - height) / 2);
  const popup = window.open(url, name, `width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`);
  if (!popup) toast.error(t('Your browser blocked the window. Allow pop-ups for Plunk and try again.'));
  return popup;
}

export interface PopupWait<T> {
  popup: Pick<Window, 'closed'>;
  source: string;
  nonce: string;
  failureMessage: string;
  /** The result a success message carries, or null to claim it from the server. */
  fromMessage: (data: PopupResult) => T | null;
  /** The result the server holds for this nonce; null or a throw while it has none. */
  fromServer: () => Promise<T | null>;
  signal?: AbortSignal;
}

/**
 * Resolves with what the popup produced, or null on failure, timeout or `signal` abort. A provider's pages may set
 * `Cross-Origin-Opener-Policy`, which severs the popup from this window: `popup.closed` then reads true while the user is
 * still there, and the popup has no `opener` to post to. So the result is matched by a nonce and accepted from `postMessage`,
 * a same-origin BroadcastChannel or a `storage` event, and once the popup looks closed the server is asked for it as a last
 * resort: every 5 s for two minutes, then every 30 s, backing off while the server answers 429, never past an hour.
 */
export function waitForPopupResult<T>(options: PopupWait<T>): Promise<T | null> {
  return new Promise(resolve => {
    const {popup, source, nonce, signal} = options;
    let settled = false;
    let polling = false;
    let claimable = false;
    let pollTimer = 0;
    let limitTimer = 0;
    let rateLimitBackoff = 0;
    const startedAt = Date.now();
    const channel = 'BroadcastChannel' in window ? new BroadcastChannel(MEDIA_SOURCE_POPUP_CHANNEL) : null;

    const finish = (result: T | null): void => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
      window.clearTimeout(pollTimer);
      window.clearTimeout(limitTimer);
      signal?.removeEventListener('abort', onAbort);
      channel?.close();
      resolve(result);
    };
    const askServer = async (): Promise<void> => {
      if (settled || polling || (!claimable && !popup.closed)) return;
      polling = true;
      try {
        const result = await options.fromServer();
        rateLimitBackoff = 0;
        if (result !== null) finish(result);
      } catch (error) {
        rateLimitBackoff = responseStatus(error) === 429 ? Math.min(Math.max(rateLimitBackoff * 2, RATE_LIMIT_BACKOFF_MS), MAX_RATE_LIMIT_BACKOFF_MS) : 0;
      } finally {
        polling = false;
      }
    };
    const deliver = (data: PopupResult | null | undefined): void => {
      if (settled || data?.type !== POPUP_MESSAGE_TYPE || data.source !== source || data.nonce !== nonce) return;
      if (!data.success) {
        toast.error(data.message ? popupMessage(data.message) : t(options.failureMessage));
        finish(null);
        return;
      }
      const result = options.fromMessage(data);
      if (result !== null) {
        finish(result);
        return;
      }
      claimable = true;
      void askServer();
    };
    const onMessage = (event: MessageEvent<PopupResult>): void => {
      if (event.origin === window.location.origin) deliver(event.data);
    };
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== MEDIA_SOURCE_POPUP_CHANNEL || !event.newValue) return;
      try {
        deliver(JSON.parse(event.newValue) as PopupResult);
      } catch {
        // Not ours.
      }
    };
    const onAbort = (): void => finish(null);
    const nextPollDelay = (): number => Math.max(Date.now() - startedAt < FAST_POLL_WINDOW_MS ? FAST_POLL_MS : SLOW_POLL_MS, rateLimitBackoff);
    const schedulePoll = (): void => {
      pollTimer = window.setTimeout(async () => {
        await askServer();
        if (!settled) schedulePoll();
      }, nextPollDelay());
    };

    window.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);
    if (channel) channel.onmessage = (event: MessageEvent<PopupResult>) => deliver(event.data);
    signal?.addEventListener('abort', onAbort);
    schedulePoll();
    limitTimer = window.setTimeout(() => finish(null), WAIT_LIMIT_MS);
  });
}

export const fetchJson = async <T>(method: 'GET' | 'POST' | 'DELETE', path: string): Promise<T> => (await network.fetch<{data: T}>(method, path)).data;
