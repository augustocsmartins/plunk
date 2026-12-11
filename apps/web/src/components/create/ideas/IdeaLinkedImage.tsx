import {ImageOff, X} from 'lucide-react';
import {useState} from 'react';

import {useTranslation} from '../../../lib/i18n';

/**
 * The image of an idea saved from a feed, drawn from its link. Plunk keeps no file for it: it is only a preview, hidden or replaced by a placeholder when the
 * address fails to load, and the file is copied into storage only when the idea becomes a post (same "reference only" pattern as `ImportedCover`).
 * In the editor (`onRemove`) it is labelled as a preview and the link can be removed from the idea.
 */
export function IdeaLinkedImage({ideaId, url, onRemove, disabled}: {ideaId: string | null; url: string; onRemove?: () => void; disabled?: boolean}) {
  const {t} = useTranslation();
  const [failed, setFailed] = useState(false);
  const key = ideaId ?? 'new';
  if (!onRemove) {
    return failed ? null : (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={url} alt="" className="aspect-video w-full rounded-lg object-cover" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} data-testid={`idea-linked-image-${key}`} />
    );
  }
  return (
    <div className="flex items-start gap-3 rounded-lg border border-dashed border-neutral-300 bg-neutral-50 p-2" data-testid="idea-editor-linked-image">
      <div className="flex h-20 w-32 shrink-0 items-center justify-center overflow-hidden rounded-md bg-neutral-100">
        {failed ? (
          <ImageOff className="size-6 text-neutral-400" aria-hidden="true" data-testid="idea-editor-linked-image-placeholder" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" className="size-full object-cover" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} data-testid="idea-editor-linked-image-preview" />
        )}
      </div>
      <p className="flex-1 text-xs text-neutral-500">{t('Preview of the image linked to this idea. The file is only copied when you create a post.')}</p>
      <button type="button" className="rounded p-1 text-neutral-500 hover:bg-neutral-200 disabled:opacity-50" disabled={disabled} aria-label={t('Remove image link')} data-testid="idea-editor-linked-image-remove" onClick={onRemove}><X className="size-4" /></button>
    </div>
  );
}
