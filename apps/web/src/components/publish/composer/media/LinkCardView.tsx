import {ImagePlus, X} from 'lucide-react';

import type {LinkCard} from '../../../../lib/composer/linkCard';
import {useTranslation} from '../../../../lib/i18n';

/** The card of the link a network will publish, with its remove and "use as media" actions (TryPost `ComposerLinkCard`). */
export function ComposerLinkCard({card, testIdPrefix, removable = true, replacing = false, disabled = false, onRemove, onReplace}: {card: LinkCard; testIdPrefix: string; removable?: boolean; replacing?: boolean; disabled?: boolean; onRemove?: () => void; onReplace?: () => void}) {
  const {t} = useTranslation();
  return (
    <div className="space-y-2">
      <div className="relative flex gap-4 rounded-md bg-neutral-100 p-4" data-testid={testIdPrefix}>
        {card.image ? <img src={card.image} alt={card.title} className="aspect-[1.91/1] w-2/5 shrink-0 rounded-sm object-cover" /> : <div className="aspect-[1.91/1] w-2/5 shrink-0 rounded-sm bg-white" />}
        <div className="min-w-0 flex-1 space-y-1 pr-6">
          <p className="line-clamp-2 text-sm font-semibold" data-testid={`${testIdPrefix}-title`}>{card.title}</p>
          <p className="truncate text-xs text-neutral-500">{card.domain}</p>
          {card.description && <p className="line-clamp-3 text-xs">{card.description}</p>}
        </div>
        {removable && <button type="button" className="absolute right-2 top-2 rounded-sm p-1 text-neutral-500 hover:text-neutral-900" aria-label={t('Remove link preview')} disabled={disabled} data-testid={`${testIdPrefix}-remove`} onClick={onRemove}><X className="size-4" /></button>}
      </div>
      {onReplace && (
        <button type="button" className="flex items-center gap-1.5 rounded-sm text-sm text-neutral-500 hover:text-neutral-900 disabled:opacity-50" disabled={disabled || replacing} data-testid={`${testIdPrefix}-replace`} onClick={onReplace}>
          <ImagePlus className="size-4 shrink-0" />
          <span>{t('Replace link preview with media')}</span>
        </button>
      )}
    </div>
  );
}

/** The link card as a preview shows it (TryPost `previews/LinkCard`). */
export function LinkCardPreview({card, bleed = false, band = false, titleFirst = false, boldTitle = false}: {card: LinkCard; bleed?: boolean; band?: boolean; titleFirst?: boolean; boldTitle?: boolean}) {
  return (
    <div data-testid="link-card" className={`overflow-hidden ${bleed ? 'border-y' : 'rounded-xl border'}`}>
      {card.image && <img src={card.image} alt={card.title} className="aspect-[1.91/1] w-full object-cover" />}
      <div className={`flex gap-0.5 px-3 py-2.5 ${titleFirst ? 'flex-col-reverse' : 'flex-col'} ${band ? 'bg-neutral-100' : ''} ${bleed ? 'px-4' : ''}`}>
        <div className="text-[13px] leading-4 text-neutral-500">{card.domain}</div>
        {card.title && <div data-testid="link-card-title" className={`text-sm ${boldTitle ? 'line-clamp-2 font-semibold' : 'truncate'}`}>{card.title}</div>}
      </div>
    </div>
  );
}
