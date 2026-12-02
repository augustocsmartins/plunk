import {Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {AlertTriangle} from 'lucide-react';

import {useTranslation} from '../../lib/i18n';

/**
 * The warning on a sent Facebook video whose cover Facebook did not take (TryPost `publish.facebook_cover_warning`): a badge under the
 * card's time that opens a popover saying what happened and what to do. The post is published; only its cover is Facebook's own.
 */
export function FacebookCoverWarningCard({postId}: {postId: string}) {
  const {t} = useTranslation();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" data-testid={`post-facebook-cover-warning-${postId}`} className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800">
          <AlertTriangle className="size-3.5" aria-hidden="true" />
          {t('Warning')}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-1" data-testid={`post-facebook-cover-warning-popover-${postId}`}>
        <p className="text-sm font-semibold">{t('Cover not applied')}</p>
        <p className="text-sm text-neutral-500">{t("Your cover image wasn't applied to this video. You can set it on Facebook.")}</p>
      </PopoverContent>
    </Popover>
  );
}
