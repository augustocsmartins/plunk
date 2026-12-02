import {AI_PROMPT_MAX_LENGTH, AI_PROMPT_MIN_WORDS, wordCount} from '@plunk/shared';
import {Button, Textarea} from '@plunk/ui';
import {ArrowLeft, Loader2, RefreshCw, Sparkles} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {useTranslation} from '../../../lib/i18n';
import {network} from '../../../lib/network';

/** The card the assistant writes for: its network, post type and character limit (a card open in the composer; none on the shared step). */
export interface AssistantChannel {
  accountId: string;
  platform: string;
  contentType: string | null;
  label: string;
  limit: number | null;
}

type RewriteMode = 'rephrase' | 'shorten' | 'expand' | 'more_casual' | 'more_formal';
export const REWRITE_MODES: RewriteMode[] = ['rephrase', 'shorten', 'expand', 'more_casual', 'more_formal'];
const MODE_LABELS: Record<RewriteMode | 'generate', string> = {generate: 'Generate', rephrase: 'Rephrase', shorten: 'Shorten', expand: 'Expand', more_casual: 'More casual', more_formal: 'More formal'};

const number = (value: number, locale: string): string => new Intl.NumberFormat(locale).format(value);

/**
 * The writing assistant side panel (TryPost `WritingAssistantPanel.vue`, backed by `POST workspaces/:id/posts/ai/assist`): generate a
 * caption from a prompt of at least four words (and regenerate it, inserted after the text), or rewrite the text (rephrase, shorten,
 * expand, more casual, more formal; replaces it). A suggestion is only shown: the user accepts it with Insert or Replace.
 * The composer keys the panel by card, so switching channel starts over and a suggestion never lands on another channel.
 */
export function WritingAssistant({workspaceId, content, channel, onInsert, onReplace}: {workspaceId: string; content: string; channel: AssistantChannel | null; onInsert: (text: string) => void; onReplace: (text: string) => void}) {
  const {t, locale} = useTranslation();
  const [screen, setScreen] = useState<'actions' | 'prompt' | 'suggestion'>('actions');
  const [prompt, setPrompt] = useState('');
  const [lastPrompt, setLastPrompt] = useState('');
  const [suggestion, setSuggestion] = useState('');
  const [action, setAction] = useState<'insert' | 'replace'>('insert');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingMode, setPendingMode] = useState('generate');
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);

  const hasContent = content.trim().length > 0;
  const words = wordCount(prompt);
  const tooShort = words < AI_PROMPT_MIN_WORDS;
  const tooLong = prompt.length > AI_PROMPT_MAX_LENGTH;
  const canGenerate = !busy && !tooShort && !tooLong;
  const spinnerLabel = pendingMode in MODE_LABELS && pendingMode !== 'generate' ? t(MODE_LABELS[pendingMode as RewriteMode]) : t('Generate');

  const request = async (payload: {mode: string; prompt?: string; current_content?: string; previous_content?: string}, next: 'insert' | 'replace') => {
    setBusy(true);
    setError('');
    setPendingMode(payload.mode);
    try {
      const response = await network.fetch<{success: true; data: {content: string}}>('POST', `/workspaces/${workspaceId}/posts/ai/assist`, {
        ...payload,
        platform: channel?.platform ?? null,
        social_account_id: channel?.accountId ?? null,
        content_type: channel?.contentType ?? null,
        locale,
      } as never);
      if (!mounted.current) return;
      setSuggestion(response.data.content);
      setAction(next);
      setScreen('suggestion');
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error && failure.message ? failure.message : t('Could not generate a suggestion. Please try again.'));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const generate = () => {
    if (!canGenerate) return;
    setLastPrompt(prompt.trim());
    void request({mode: 'generate', prompt: prompt.trim()}, 'insert');
  };
  const accept = () => {
    (action === 'insert' ? onInsert : onReplace)(suggestion);
    setSuggestion('');
    setScreen('actions');
  };
  const back = () => {
    setError('');
    setScreen('actions');
  };

  return (
    <div className="flex min-h-full flex-col gap-4" data-testid="writing-assistant-panel">
      {screen === 'actions' && (
        <>
          <p className="text-sm">{t('How can I help with this post?')}</p>
          <div className="space-y-2">
            <Button type="button" variant="outline" className="w-full justify-start" data-testid="writing-assistant-mode-generate" disabled={busy} onClick={() => {
              setError('');
              setScreen('prompt');
            }}><Sparkles className="size-4" />{t('Generate')}</Button>
            {REWRITE_MODES.map(mode => (
              <Button key={mode} type="button" variant="outline" className="w-full justify-start" data-testid={`writing-assistant-mode-${mode}`} disabled={busy || !hasContent} onClick={() => void request({mode, current_content: content}, 'replace')}>{t(MODE_LABELS[mode])}</Button>
            ))}
          </div>
          {busy && <Loader2 className="size-5 animate-spin" role="status" aria-label={spinnerLabel} />}
        </>
      )}
      {screen === 'prompt' && (
        <>
          <Button type="button" variant="ghost" size="icon" data-testid="writing-assistant-back" aria-label={t('Back')} disabled={busy} onClick={back}><ArrowLeft className="size-4" /></Button>
          <div className="space-y-2">
            <label htmlFor="writing-assistant-prompt" className="block text-sm font-medium">{t('What do you want to write about?')}</label>
            <Textarea id="writing-assistant-prompt" value={prompt} onChange={event => setPrompt(event.target.value)} data-testid="writing-assistant-prompt" className="min-h-40 bg-white p-3" placeholder={t('Describe your post, audience, and desired outcome.')} />
            <div className="flex items-start justify-between gap-3 text-xs text-neutral-500">
              <p>{t('Tip: Include key points, your audience, and the desired outcome.')}</p>
              <span className={`shrink-0 ${tooLong ? 'text-red-600' : ''}`} data-testid="writing-assistant-prompt-count">{number(prompt.length, locale)}/{number(AI_PROMPT_MAX_LENGTH, locale)}</span>
            </div>
            {tooShort && <p className="text-xs text-neutral-500" data-testid="writing-assistant-prompt-hint">{t('Use at least {count} words.', {count: AI_PROMPT_MIN_WORDS})}</p>}
          </div>
          <Button type="button" className="ml-auto" data-testid="writing-assistant-generate" disabled={!canGenerate} onClick={generate}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}{t('Generate')}
          </Button>
        </>
      )}
      {screen === 'suggestion' && (
        <>
          <div className="space-y-3">
            <h4 className="text-sm font-medium">{t('Suggested caption')}</h4>
            <p className="whitespace-pre-wrap rounded-md border bg-white p-3 text-sm" data-testid="writing-assistant-suggestion">{suggestion}</p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="ghost" className="mr-auto" data-testid="writing-assistant-back" disabled={busy} onClick={back}><ArrowLeft className="size-4" />{t('Back')}</Button>
            {action === 'insert' && (
              <Button type="button" variant="outline" data-testid="writing-assistant-regenerate" disabled={busy} onClick={() => void request({mode: 'regenerate', prompt: lastPrompt, previous_content: suggestion}, 'insert')}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}{t('Regenerate')}
              </Button>
            )}
            <Button type="button" data-testid={action === 'insert' ? 'writing-assistant-insert' : 'writing-assistant-replace'} disabled={busy} onClick={accept}>{action === 'insert' ? t('Insert') : t('Replace')}</Button>
          </div>
        </>
      )}
      {error && <p role="alert" className="text-sm text-red-600" data-testid="writing-assistant-error">{error}</p>}
      <div className="mt-auto space-y-2 border-t pt-4 text-xs text-neutral-500">
        {channel && channel.limit !== null && <p data-testid="writing-assistant-channel">{t('Tailored for {platform} · up to {limit} characters', {platform: channel.label, limit: number(channel.limit, locale)})}</p>}
        <p data-testid="writing-assistant-disclaimer">{t('AI can make mistakes. Double-check suggestions before you post.')}</p>
      </div>
    </div>
  );
}
