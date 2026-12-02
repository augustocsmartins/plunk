import {AI_IDEA_ANSWER_MAX_LENGTH, AI_PROMPT_MAX_LENGTH} from '@plunk/shared';
import {Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Label, Textarea} from '@plunk/ui';
import {Loader2, RefreshCw, Sparkles} from 'lucide-react';
import {useState} from 'react';

import {useTranslation} from '../../../lib/i18n';
import {generateIdea, type GeneratedIdea} from '../../../lib/ideas/ideasApi';

/**
 * "Generate ideas" (TryPost `GenerateIdeaDialog`, `POST create/ideas/generate`): three answers about the business give one idea. It is shown here, never
 * stored: "Generate again" asks once more, "Use this idea" opens it unsaved in the new idea editor. A refusal (the plan, or the provider failing) shows inline and a retry recovers.
 */
export function IdeaGenerateDialog({open, workspaceId, onOpenChange, onUse}: {open: boolean; workspaceId: string; onOpenChange: (open: boolean) => void; onUse: (idea: GeneratedIdea) => void}) {
  const {t, locale} = useTranslation();
  const [business, setBusiness] = useState('');
  const [audience, setAudience] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<GeneratedIdea | null>(null);
  const ready = business.trim() !== '' && audience.trim() !== '';

  const run = async () => {
    setBusy(true);
    setError('');
    try {
      setResult(await generateIdea(workspaceId, {business: business.trim(), audience: audience.trim(), ...(notes.trim() ? {notes: notes.trim()} : {}), locale}));
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : t('Could not generate ideas. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="idea-generate-dialog">
        <DialogHeader>
          <DialogTitle>{t('Generate ideas')}</DialogTitle>
          <DialogDescription>{t("Let's begin with a few questions")}</DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="space-y-2 rounded-lg border bg-neutral-50 p-4" data-testid="idea-generate-result">
            <h3 className="font-semibold" data-testid="idea-generate-result-title">{result.title}</h3>
            <p className="whitespace-pre-line text-sm text-neutral-700" data-testid="idea-generate-result-body">{result.body}</p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="idea-generate-business">{t('What is your business about?')}</Label>
              <Textarea id="idea-generate-business" data-testid="idea-generate-business" rows={3} maxLength={AI_IDEA_ANSWER_MAX_LENGTH} value={business} onChange={event => setBusiness(event.target.value)} placeholder={t('e.g. A handmade ceramics studio selling mugs and plates')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="idea-generate-audience">{t('Who is your audience?')}</Label>
              <Textarea id="idea-generate-audience" data-testid="idea-generate-audience" rows={3} maxLength={AI_IDEA_ANSWER_MAX_LENGTH} value={audience} onChange={event => setAudience(event.target.value)} placeholder={t('e.g. People who love home decor and handmade gifts')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="idea-generate-notes">{t('Anything else? (optional)')}</Label>
              <Textarea id="idea-generate-notes" data-testid="idea-generate-notes" rows={3} maxLength={AI_PROMPT_MAX_LENGTH} value={notes} onChange={event => setNotes(event.target.value)} placeholder={t('Tone, topics to cover or avoid, upcoming launches')} />
            </div>
          </div>
        )}
        {error && <p className="text-sm text-red-600" role="alert" data-testid="idea-generate-error">{error}</p>}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" data-testid="idea-generate-cancel" onClick={() => onOpenChange(false)}>{t('Cancel')}</Button>
          {result ? (
            <>
              <Button type="button" variant="outline" disabled={busy} data-testid="idea-generate-again" onClick={() => void run()}>{busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}{t('Generate again')}</Button>
              <Button type="button" data-testid="idea-generate-use" onClick={() => onUse(result)}>{t('Use this idea')}</Button>
            </>
          ) : (
            <Button type="button" disabled={!ready || busy} data-testid="idea-generate-submit" onClick={() => void run()}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}{t('Generate ideas')}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
