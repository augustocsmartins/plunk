import {IDEA_TITLE_MAX} from '@plunk/shared';
import {Button} from '@plunk/ui';
import type {InsightsAiSummary} from '@plunk/types';
import {Check, Lightbulb, Loader2, Sparkles} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {toast} from 'sonner';

import {useActiveWorkspace} from '../../../lib/contexts/ActiveWorkspaceProvider';
import {useConfig} from '../../../lib/hooks/useConfig';
import {t, useTranslation} from '../../../lib/i18n';
import {network} from '../../../lib/network';
import {Panel} from '../primitives';

/**
 * The AI reading of the period on screen (stage 6, H2): a short summary of the numbers and ideas that follow from them. A person asks for it
 * (nothing is sent on load) and nothing is published from here; an idea is saved only when the person clicks "Save as idea" on it. It renders nothing when the server has no AI key. A reading is
 * dropped when the period or the filters change, so it never describes other numbers than the ones shown.
 */
export function ResultsAiSummary({query}: {query: string}) {
  const {locale} = useTranslation();
  const {data: config} = useConfig();
  const {activeWorkspace} = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? null;
  // A reading belongs to the workspace and the period it was asked for: anything else on screen is dropped, and a late answer is ignored.
  const scope = `${workspaceId ?? ''}|${query}`;
  const [shown, setShown] = useState<{scope: string; result: InsightsAiSummary | null; error: string}>({scope, result: null, error: ''});
  const [busy, setBusy] = useState(false);
  // Leaving a scope clears what was shown, so coming back to an earlier filter starts empty instead of resurrecting its old reading or error.
  const [seenScope, setSeenScope] = useState(scope);
  if (seenScope !== scope) {
    setSeenScope(scope);
    setShown({scope, result: null, error: ''});
  }
  const latest = useRef({scope, request: 0});
  latest.current.scope = scope;
  useEffect(() => {
    latest.current.request += 1;
    setBusy(false);
  }, [scope]);

  if (config?.features.ai?.enabled !== true || !workspaceId) return null;
  const result = shown.scope === scope ? shown.result : null;
  const error = shown.scope === scope ? shown.error : '';

  const ask = async () => {
    if (busy) return;
    const asked = {scope, request: ++latest.current.request};
    setBusy(true);
    setShown({scope, result: null, error: ''});
    const current = () => latest.current.scope === asked.scope && latest.current.request === asked.request;
    try {
      const response = await network.fetch<{success: true; data: InsightsAiSummary}>('POST', `/workspaces/${encodeURIComponent(workspaceId)}/insights/ai/summary?${query}`, {locale} as never);
      if (current()) setShown({scope, result: response.data, error: ''});
    } catch (failure) {
      if (current()) setShown({scope, result: null, error: failure instanceof Error && failure.message ? failure.message : t('Could not summarize the results. Please try again.')});
    } finally {
      if (current()) setBusy(false);
    }
  };

  return (
    <Panel title={t('AI reading')} description={t('Only totals and your top posts are sent to the AI, never names or contacts.')}>
      <div className="space-y-3 px-5 pb-4" data-testid="results-ai-summary">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void ask()}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
          {t('Summarize with AI')}
        </Button>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        {result && (
          <div className="space-y-3">
            <p className="whitespace-pre-wrap break-words text-sm text-neutral-800">{result.summary}</p>
            {result.ideas.length > 0 && (
              <div>
                <h3 className="text-xs font-medium text-neutral-500">{t('Ideas from these results')}</h3>
                <ul className="mt-1 space-y-2">
                  {result.ideas.map((idea, index) => (
                    <li key={index} className="rounded-md border bg-white p-2 text-sm">
                      <span className="block font-medium">{idea.title}</span>
                      {idea.body && <span className="block whitespace-pre-wrap break-words text-neutral-600">{idea.body}</span>}
                      <SaveIdeaButton workspaceId={workspaceId} idea={idea} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-neutral-500">{t('AI can make mistakes. Double-check suggestions before you post.')}</p>
          </div>
        )}
      </div>
    </Panel>
  );
}

/** Saves one AI idea as a new idea (no stage, like any idea created without one); once saved it stays marked so it is not saved twice. */
function SaveIdeaButton({workspaceId, idea}: {workspaceId: string; idea: InsightsAiSummary['ideas'][number]}) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const save = async () => {
    if (state !== 'idle') return;
    setState('saving');
    try {
      const title = [...idea.title.trim()].slice(0, IDEA_TITLE_MAX).join('');
      const body = idea.body.trim() || null;
      await network.fetch('POST', `/workspaces/${encodeURIComponent(workspaceId)}/create/ideas`, {title, body, idea_stage_id: null, media_ids: []} as never);
      setState('saved');
      toast.success(t('Saved as an idea'));
    } catch (failure) {
      setState('idle');
      toast.error(failure instanceof Error && failure.message ? failure.message : t('Something went wrong.'));
    }
  };
  return (
    <Button type="button" variant="ghost" size="sm" className="mt-1" disabled={state !== 'idle'} onClick={() => void save()}>
      {state === 'saving' ? <Loader2 className="size-4 animate-spin" /> : state === 'saved' ? <Check className="size-4" /> : <Lightbulb className="size-4" />}
      {state === 'saved' ? t('Saved') : t('Save as idea')}
    </Button>
  );
}
