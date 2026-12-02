import {Bookmark, Heart, MessageCircle, Music, Plus, Search, Share2} from 'lucide-react';

import {useTranslation} from '../../../../lib/i18n';
import {isVideo} from '../../../../lib/media/mediaType';
import {PreviewAvatar, type PreviewProps, PreviewVerticalCard} from './PreviewParts';

const CAPTION_LIMIT = 80;

/**
 * TikTok's own look (TryPost `TikTokPreview.vue`): the For You header, the rail with the avatar and its plus badge, the username, the
 * caption cut at 80 characters, the sound line. A photo post says so and, like a video, sits on black: nothing is blurred around it.
 */
export function TikTokPreview({socialAccount, content, media}: PreviewProps) {
  const {t} = useTranslation();
  const username = socialAccount.username || socialAccount.handle_label;
  const isPhoto = media.length > 0 && !isVideo(media[0]);
  const caption = content.length > CAPTION_LIMIT ? content.slice(0, CAPTION_LIMIT).trimEnd() : content;
  return (
    <PreviewVerticalCard
      data-testid="tiktok-preview"
      media={media}
      actions={[{icon: Heart}, {icon: MessageCircle}, {icon: Bookmark}, {icon: Share2}]}
      top={
        <div className="absolute inset-x-0 top-0 flex items-center justify-center gap-4 p-4 text-[13px] font-medium drop-shadow-sm" data-testid="tiktok-preview-header">
          <span className="text-white/80">{t('Following')}</span>
          <span className="relative font-semibold">
            {t('For You')}
            <span className="absolute inset-x-1/4 -bottom-1.5 h-0.5 rounded-full bg-white" />
          </span>
          <Search className="absolute right-4 size-5" />
        </div>
      }
      footer={
        <>
          <div className="flex items-center gap-2 font-semibold">
            <span className="relative">
              <PreviewAvatar account={socialAccount} className="size-8 text-xs ring-1 ring-white" />
              <span className="absolute -bottom-1 left-1/2 flex size-4 -translate-x-1/2 items-center justify-center rounded-full bg-red-600 text-white"><Plus className="size-2.5" strokeWidth={3} /></span>
            </span>
            <span className="truncate">{username}</span>
            {isPhoto && <span className="inline-flex items-center gap-1 rounded bg-white/20 px-1.5 py-0.5 text-[11px] font-medium" data-testid="tiktok-preview-photo">{t('Photo')}</span>}
          </div>
          {content && (
            <p data-testid="tiktok-preview-caption">
              {caption}
              {caption !== content && <>… <span className="font-semibold">{t('more')}</span></>}
            </p>
          )}
          <p className="flex items-center gap-1.5" data-testid="tiktok-preview-sound">
            <Music className="size-4 shrink-0" />
            <span className="truncate">{t('original sound - {name}', {name: username})}</span>
          </p>
        </>
      }
      corner={<PreviewAvatar account={socialAccount} className="size-6 text-[10px] ring-4 ring-black/50" />}
    />
  );
}
