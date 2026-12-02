import type {TelegramConnectStart, TelegramConnectStatus} from '@plunk/types';
import {Button, DialogDescription, DialogHeader, DialogTitle} from '@plunk/ui';
import {AlertTriangle, Check, Copy, ExternalLink, Loader2, Send} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';

import {useTranslation} from '../lib/i18n';
import {InstagramHelp} from './InstagramConnectDialog';

/** How often the dialog asks whether the channel has connected. */
export const TELEGRAM_POLL_MS = 2000;
const COPIED_RESET_MS = 2000;
const BOT_PLACEHOLDER = '{bot}';

const HELP_LINKS = [
  ['Add administrators to a channel', 'https://telegram.org/faq_channels#q-what-can-administrators-do'],
  ['Add administrators to a group', 'https://telegram.org/faq#q-can-i-assign-administrators'],
  ['What bots can read in groups', 'https://telegram.org/faq#q-if-i-add-a-bot-to-my-group-can-it-read-my-messages'],
] as const;

/** What each failure the webhook reports teaches the user. The ones that leave the code usable keep waiting. */
const NOTICES: Record<string, {message: string; retryable: boolean}> = {
  wrong_chat: {message: 'Post the command in the channel you are reconnecting.', retryable: true},
  busy: {message: 'Another connection is still finishing. Post the command again in a moment.', retryable: true},
};
const GENERIC_ERROR = 'Could not start the connection. Please try again.';

type Phase = 'loading' | 'ready' | 'expired' | 'error';

export function TelegramConnectStep({reconnectId, onStart, onStatus, onConnected}: {
  reconnectId?: string;
  onStart: (reconnectId?: string) => Promise<TelegramConnectStart>;
  onStatus: (nonce: string) => Promise<TelegramConnectStatus>;
  onConnected: (result: {accountId: string; created: boolean}) => void;
}) {
  const {t} = useTranslation();
  const [phase, setPhase] = useState<Phase>('loading');
  const [start, setStart] = useState<TelegramConnectStart | null>(null);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const mounted = useRef(true);
  const attempt = useRef(0);
  const callbacks = useRef({onStart, onStatus, onConnected});
  useEffect(() => { callbacks.current = {onStart, onStatus, onConnected}; });

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // A new channel to reconnect starts over (state adjusted while rendering, not in an effect).
  const [forReconnect, setForReconnect] = useState(reconnectId);
  if (forReconnect !== reconnectId) {
    setForReconnect(reconnectId);
    setPhase('loading'); setMessage(''); setNotice(''); setCopied(false); setStart(null);
  }

  const fetchStart = useCallback(async () => {
    const mine = ++attempt.current;
    try {
      const next = await callbacks.current.onStart(reconnectId);
      if (!mounted.current || mine !== attempt.current) return;
      setStart(next);
      setPhase('ready');
    } catch {
      if (!mounted.current || mine !== attempt.current) return;
      setMessage(GENERIC_ERROR);
      setPhase('error');
    }
  }, [reconnectId]);

  /** A fresh code on request: back to loading, then the same fetch. */
  const begin = () => {
    setPhase('loading'); setMessage(''); setNotice(''); setCopied(false); setStart(null);
    return fetchStart();
  };

  useEffect(() => { void fetchStart(); }, [fetchStart]);

  // Expiry: the code stops working at the moment the server said, so the dialog says so too.
  useEffect(() => {
    if (phase !== 'ready' || !start) return;
    const timer = window.setTimeout(() => setPhase('expired'), Math.max(0, Date.parse(start.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [phase, start]);

  // Waiting for the channel: ask for the result of this nonce until it connects or fails for good.
  useEffect(() => {
    if (phase !== 'ready' || !start) return;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const status = await callbacks.current.onStatus(start.nonce);
        if (stopped) return;
        if (status.status === 'connected') {
          stopped = true;
          callbacks.current.onConnected({accountId: status.accountId, created: status.created});
          return;
        }
        if (status.status === 'failed') {
          const known = NOTICES[status.reason];
          if (known?.retryable) setNotice(known.message);
          else { setMessage(GENERIC_ERROR); setPhase('error'); return; }
        } else setNotice('');
      } catch {
        // A missed answer is retried on the next tick.
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), TELEGRAM_POLL_MS);
    };
    timer = window.setTimeout(() => void poll(), TELEGRAM_POLL_MS);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [phase, start]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_RESET_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const command = start ? `/connect ${start.code}` : '';
  const [before = '', after = ''] = t('Add {bot} as an administrator to your Telegram channel or group.', {bot: BOT_PLACEHOLDER}).split(BOT_PLACEHOLDER);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      if (mounted.current) setCopied(true);
    } catch {
      // Copying is a convenience: the command stays selectable on screen.
    }
  }

  return (
    <>
      <DialogHeader className="px-8 text-center">
        <DialogTitle>{t('Connect Telegram')}</DialogTitle>
        <DialogDescription id="instagram-connect-description">{t('Link a channel or group')}</DialogDescription>
      </DialogHeader>
      <section className="mx-auto flex w-full max-w-lg flex-col gap-4 rounded-xl border border-neutral-200 p-5 text-sm" data-testid="telegram-connect-steps">
        <h3 className="flex items-center gap-2 text-base font-medium" data-testid="telegram-connect-steps-title">
          <Send className="size-4" aria-hidden />{t('Steps')}
        </h3>
        {phase === 'loading' ? (
          <div className="flex items-center justify-center py-8" data-testid="telegram-connect-loading" role="status" aria-label={t('Loading…')}>
            <Loader2 className="size-5 animate-spin text-neutral-500" aria-hidden />
          </div>
        ) : (
          <>
            {start && (
              <ol className="flex flex-col gap-3">
                <li className="flex gap-3">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-neutral-300 text-xs font-medium" aria-hidden>1</span>
                  <span className="min-w-0">
                    {before}{start.botUsername && <strong className="font-medium" data-testid="telegram-connect-bot">@{start.botUsername}</strong>}{after}{' '}
                    {start.botUrl && (
                      <a href={start.botUrl} target="_blank" rel="noopener noreferrer" data-testid="telegram-connect-open-bot"
                        className="inline-flex items-center gap-1 underline underline-offset-2">
                        {t('Open in Telegram')}<ExternalLink className="size-3.5" aria-hidden />
                      </a>
                    )}
                  </span>
                </li>
                <li className="flex gap-3">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-neutral-300 text-xs font-medium" aria-hidden>2</span>
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <span>{t('Post this command in the channel or group:')}</span>
                    <div className="flex min-w-0 items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 p-1.5 ps-3">
                      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-1 font-mono text-xs select-all" data-testid="telegram-connect-command">{command}</code>
                      {copied ? (
                        <span role="status" data-testid="telegram-connect-copied" className="flex h-7 shrink-0 items-center gap-1 px-2 font-medium text-green-700">
                          <Check className="size-4" aria-hidden />{t('Copied')}
                        </span>
                      ) : (
                        <Button type="button" variant="outline" size="sm" className="shrink-0" aria-label={t('Copy command')}
                          disabled={phase !== 'ready'} data-testid="telegram-connect-copy" onClick={() => void copy()}>
                          <Copy className="size-4" aria-hidden />{t('Copy')}
                        </Button>
                      )}
                    </div>
                  </div>
                </li>
              </ol>
            )}
            <div className={start ? 'border-t border-neutral-200 pt-4' : ''} aria-live="polite">
              {phase === 'ready' && (
                <>
                  {notice && (
                    <p role="alert" data-testid="telegram-connect-notice" className="mb-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />{t(notice)}
                    </p>
                  )}
                  <p className="flex items-center gap-2 text-neutral-600" data-testid="telegram-connect-waiting">
                    <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />{t('Waiting for the channel to connect…')}
                  </p>
                </>
              )}
              {phase === 'expired' && (
                <p data-testid="telegram-connect-expired" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />{t('This command has expired. Generate a new one to try again.')}
                </p>
              )}
              {phase === 'error' && (
                <p role="alert" data-testid="telegram-connect-error" className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-red-700">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />{t(message)}
                </p>
              )}
            </div>
          </>
        )}
      </section>
      <footer className="flex items-center justify-between border-t border-neutral-200 pt-3">
        <InstagramHelp links={HELP_LINKS} />
        {phase !== 'loading' && (
          <Button variant={phase === 'ready' ? 'outline' : 'default'} data-testid="telegram-connect-regenerate" onClick={() => void begin()}>
            {t('Generate new command')}
          </Button>
        )}
      </footer>
    </>
  );
}
