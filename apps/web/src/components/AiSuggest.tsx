import {Button} from '@plunk/ui';
import {Loader2, Sparkles} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {useConfig} from '../lib/hooks/useConfig';
import {useTranslation} from '../lib/i18n';
import {network} from '../lib/network';

/** The markers the server puts where it removed personal data from the text it sent; a suggestion that still holds one is never applied as written. */
const REMOVED_MARKER = /\[(?:name|number|link|email|handle)\](?!\()/i;

/**
 * The one AI control of an editor (stage 6, H1): a button that asks the server for suggestions and lists them. A suggestion
 * is only applied when the person picks it ("Use"); nothing is saved or sent here. It renders nothing when the server has no
 * AI key (`features.ai.enabled`), so the editor works the same without it. `notice` is shown before anything is sent.
 */
export function AiSuggest({path, body, onPick, label, disabled = false, notice, canUse, snapshot}: {
  path: string;
  body: Record<string, unknown>;
  /** `snapshot` is what `snapshot` held when the suggestions were requested. */
  onPick: (text: string, snapshot?: unknown) => void;
  label: string;
  disabled?: boolean;
  notice?: string;
  /** Why a suggestion cannot be applied right now (null when it can): its Use button is disabled and the reason shown. */
  canUse?: (suggestion: string, snapshot?: unknown) => string | null;
  /** Captured with each request and handed back to `canUse` and `onPick`, so a suggestion is applied against what it was made from. */
  snapshot?: unknown;
}) {
  const {t, locale} = useTranslation();
  const {data: config} = useConfig();
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [taken, setTaken] = useState<unknown>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);
  if (config?.features.ai?.enabled !== true) return null;

  const ask = async () => {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    const requested = snapshot;
    try {
      const response = await network.fetch<{success: true; data: {suggestions: string[]}}>('POST', path, {...body, locale} as never);
      if (mounted.current) {
        setSuggestions(response.data.suggestions);
        setTaken(requested);
      }
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error && failure.message ? failure.message : t('Could not generate suggestions. Please try again.'));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <div className="space-y-2" data-testid="ai-suggest">
      <Button type="button" variant="outline" size="sm" disabled={busy || disabled} onClick={() => void ask()}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}{label}
      </Button>
      {notice && <p className="text-xs text-neutral-500">{notice}</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {suggestions.length > 0 && (
        <ul className="space-y-2">
          {suggestions.map((suggestion, index) => {
            const blocked = REMOVED_MARKER.test(suggestion) ? t('This suggestion still holds a placeholder such as [name] or [number]. Suggest again.') : (canUse?.(suggestion, taken) ?? null);
            return (
              <li key={index} className="rounded-md border bg-white p-2 text-sm">
                <div className="flex items-start gap-2">
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{suggestion}</span>
                  <Button type="button" size="sm" variant="ghost" disabled={disabled || blocked !== null} onClick={() => {
                    onPick(suggestion, taken);
                    setSuggestions([]);
                  }}>{t('Use')}</Button>
                </div>
                {blocked && <p className="mt-1 text-xs text-amber-700">{blocked}</p>}
              </li>
            );
          })}
          <li className="text-xs text-neutral-500">{t('AI can make mistakes. Double-check suggestions before you post.')}</li>
        </ul>
      )}
    </div>
  );
}
