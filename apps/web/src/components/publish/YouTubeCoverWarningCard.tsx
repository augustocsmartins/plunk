import {Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {AlertTriangle} from 'lucide-react';

import {useTranslation} from '../../lib/i18n';

export type YouTubeThumbnailWarning = 'forbidden' | 'daily_limit' | 'invalid_image' | 'failed';

const VERIFY_URL = 'https://www.youtube.com/verify';

/**
 * The warning on a sent YouTube video whose cover YouTube did not take (TryPost `publish.youtube_thumbnail_warning`): a badge under the
 * card's time that opens a popover with what happened and what to do. The post is published; only its thumbnail is YouTube's own.
 */
export function YouTubeCoverWarningCard({postId, warning}: {postId: string; warning: YouTubeThumbnailWarning}) {
  const {t} = useTranslation();
  // The channel-not-verified text carries a link: its address sits where the translation puts it.
  const [before = '', after = ''] = t("Your YouTube channel isn't verified yet. To publish with your own cover, verify it at {url}", {url: '\u0000'}).split('\u0000');
  const reason = {
    forbidden: null,
    daily_limit: t("Your channel reached YouTube's daily limit of custom covers. Your posts take their covers again tomorrow, and you can set this one in YouTube Studio."),
    invalid_image: t("YouTube couldn't read your cover image. You can set another one in YouTube Studio."),
    failed: t("YouTube didn't apply your cover image. You can set it in YouTube Studio."),
  }[warning];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" data-testid={`post-cover-warning-${postId}`} className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800">
          <AlertTriangle className="size-3.5" aria-hidden="true" />
          {t('Warning')}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-1" data-testid={`post-cover-warning-popover-${postId}`}>
        <p className="text-sm font-semibold">{t('Cover not applied')}</p>
        <p className="text-sm text-neutral-500" data-testid={`post-cover-warning-reason-${postId}`}>
          {reason ?? (
            <>
              {before}
              <a href={VERIFY_URL} target="_blank" rel="noreferrer" className="underline" data-testid={`post-cover-warning-verify-${postId}`}>youtube.com/verify</a>
              {after}
            </>
          )}
        </p>
      </PopoverContent>
    </Popover>
  );
}
