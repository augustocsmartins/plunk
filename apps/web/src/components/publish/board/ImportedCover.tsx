import {ExternalLink, ImageOff} from 'lucide-react';
import {useState} from 'react';

import {useTranslation} from '../../../lib/i18n';

interface Imported {
  permalink?: string | null;
  cover_url?: string | null;
  content_type?: string | null;
  media_count?: number;
}

const importedOf = (meta: Record<string, unknown> | null | undefined): Imported | null => {
  const value = meta?.imported;
  return value !== null && typeof value === 'object' ? (value as Imported) : null;
};

/**
 * The cover of a post imported from the network (block G3). Plunk never copies the media of an imported post: the card draws the cover from the
 * address the network returned and, when that address expired or fails to load, shows a placeholder with the link that opens the post there.
 */
export function ImportedCover({postId, meta, platformUrl}: {postId: string; meta: Record<string, unknown>; platformUrl: string | null}) {
  const {t} = useTranslation();
  const [failed, setFailed] = useState(false);
  const imported = importedOf(meta);
  const link = platformUrl ?? imported?.permalink ?? null;
  const cover = imported?.cover_url ?? null;
  if (!cover && !link) return null;
  return (
    <div className="relative z-10 flex w-24 shrink-0 flex-col gap-2 md:w-[180px]" data-testid={`post-imported-cover-${postId}`}>
      <div className="relative aspect-square overflow-hidden rounded-md border border-neutral-200 bg-neutral-100">
        {cover && !failed ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover} alt="" className="size-full object-cover" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} data-testid={`post-imported-image-${postId}`} />
        ) : (
          <span className="flex size-full items-center justify-center text-neutral-400" data-testid={`post-imported-placeholder-${postId}`}><ImageOff className="size-6" aria-hidden="true" /></span>
        )}
        {(imported?.media_count ?? 0) > 1 && <span className="absolute bottom-1.5 right-1.5 rounded-full bg-neutral-900/60 px-1.5 text-xs font-medium text-white">{imported?.media_count}</span>}
      </div>
      {link && (
        <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-neutral-600 hover:text-neutral-900" data-testid={`post-imported-link-${postId}`}>
          <ExternalLink className="size-3" aria-hidden="true" />{t('Open post')}
        </a>
      )}
    </div>
  );
}
