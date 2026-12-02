import {CheckCircle2, XCircle} from 'lucide-react';
import {useEffect, useState} from 'react';

import {useTranslation} from '../../lib/i18n';
import {MEDIA_SOURCE_POPUP_CHANNEL, POPUP_MESSAGE_TYPE, popupMessage} from '../../lib/mediaSources/popup';

export interface MediaSourcePopupProps {
  source: string;
  nonce: string | null;
  success: boolean;
  importId: string | null;
  replaces: string | null;
  message: string | null;
  pickerUri: string | null;
}

const CLOSE_DELAY_MS = 1000;

/**
 * Where the media source sign-ins end (TryPost `integrations/MediaSourcePopup.vue`): the API redirects the popup here with how it
 * went. A provider's pages may sever `window.opener`, so the result also goes out on a same-origin BroadcastChannel and as a
 * `storage` event; the composer matches it by nonce.
 */
export function MediaSourcePopup(props: MediaSourcePopupProps) {
  const {t} = useTranslation();
  const {source, nonce, success, importId, replaces, message, pickerUri} = props;
  const [canAutoClose] = useState(() => nonce !== null || (typeof window !== 'undefined' && Boolean(window.opener)));

  useEffect(() => {
    const payload = {type: POPUP_MESSAGE_TYPE, source, nonce, success, import_id: importId, replaces, message};
    try {
      if (window.opener && !window.opener.closed) window.opener.postMessage(payload, window.location.origin);
    } catch {
      // The opener is out of reach.
    }
    if ('BroadcastChannel' in window) {
      const channel = new BroadcastChannel(MEDIA_SOURCE_POPUP_CHANNEL);
      channel.postMessage(payload);
      channel.close();
    }
    try {
      window.localStorage.setItem(MEDIA_SOURCE_POPUP_CHANNEL, JSON.stringify({...payload, sent_at: Date.now()}));
      window.localStorage.removeItem(MEDIA_SOURCE_POPUP_CHANNEL);
    } catch {
      // Storage is unavailable.
    }
    if (success && pickerUri) {
      window.location.replace(`${pickerUri}/autoclose`);
      return;
    }
    if (canAutoClose) {
      const timer = window.setTimeout(() => window.close(), CLOSE_DELAY_MS);
      return () => window.clearTimeout(timer);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const successText =
    source === 'canva' ? t('Your design is on its way to Plunk.') : source === 'google_drive' ? t('Google Drive is connected. Pick your file in Plunk.') : t('Opening Google Photos…');
  return (
    <main className="flex min-h-screen items-center justify-center bg-white p-6">
      <div className="flex flex-col items-center justify-center gap-3 py-16 text-center" role="status" aria-live="polite" data-testid="media-source-popup" data-success={success ? 'true' : 'false'}>
        <div className={`flex size-14 items-center justify-center rounded-full ${success ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
          {success ? <CheckCircle2 className="size-7" aria-hidden="true" /> : <XCircle className="size-7" aria-hidden="true" />}
        </div>
        <h1 className="sr-only">{success ? (source === 'canva' ? t('Design received') : t('Connected')) : t('Something went wrong')}</h1>
        <p className="text-lg font-medium">{success ? successText : popupMessage(message)}</p>
        {!(success && pickerUri) && <p className="text-sm text-neutral-500">{canAutoClose ? t('This window will close automatically.') : t('You can close this window now.')}</p>}
      </div>
    </main>
  );
}
