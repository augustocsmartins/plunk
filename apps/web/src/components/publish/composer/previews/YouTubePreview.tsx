import {Youtube, MessageSquare, Share2, ThumbsDown, ThumbsUp} from 'lucide-react';

import {descriptionOf, titleOf, YOUTUBE_DESCRIPTION_MAX_BYTES, youtubeDescriptionBytes} from '../../../../lib/composer/youtubeSettings';
import {useTranslation} from '../../../../lib/i18n';
import {isVideo} from '../../../../lib/media/mediaType';
import {PostMediaPreview, PreviewAvatar, type PreviewProps, PreviewVerticalCard} from './PreviewParts';

/** The description of the video, folded under "Description": it scrolls inside the card instead of growing it (TryPost `YouTubePreview.vue`). */
function DescriptionDetails({description, className = ''}: {description: string; className?: string}) {
  const {t} = useTranslation();
  if (description === '') return null;
  return (
    <details className={`text-xs ${className}`}>
      <summary className="pointer-events-auto cursor-pointer">{t('Description')}</summary>
      <p className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap break-words" data-testid="youtube-preview-description">{description}</p>
      <p className="mt-1 opacity-70" data-testid="youtube-preview-description-bytes">{t('{used} / {limit} bytes', {used: String(youtubeDescriptionBytes(description)), limit: String(YOUTUBE_DESCRIPTION_MAX_BYTES)})}</p>
    </details>
  );
}

/**
 * YouTube's own chrome around the video (TryPost `YouTubePreview.vue`): a Short on the vertical card with its rail and the channel's
 * Subscribe pill, a normal video as the 16:9 player with its title and channel under it. The title is the one the video is published with,
 * the explicit one or the first line of the caption; the description is the one set on the post or the text of the post.
 */
export function YouTubePreview({socialAccount, content, media, contentType, meta = {}}: PreviewProps) {
  const {t} = useTranslation();
  const videos = media.filter(isVideo);
  const title = titleOf(meta, content);
  const description = descriptionOf(meta, content);
  const subscribe = <span className="shrink-0 rounded-full bg-white px-2.5 py-1 text-xs font-medium text-black" data-testid="youtube-preview-subscribe">{t('Subscribe')}</span>;

  if (contentType === 'youtube_video') {
    return (
      <article className="text-[13px] leading-[18px]" data-testid="youtube-preview">
        <div className="relative aspect-video w-full overflow-hidden bg-black" data-testid="youtube-preview-player">
          <PostMediaPreview media={videos} showArrows={false} showDots={false} mediaClass="size-full object-contain" placeholderIcon={Youtube} placeholderClass="flex size-full items-center justify-center bg-neutral-900" />
        </div>
        <div className="space-y-2 p-3">
          {title !== '' && <p className="line-clamp-2 text-sm font-semibold" data-testid="youtube-preview-title">{title}</p>}
          <div className="flex min-w-0 items-center gap-2">
            <PreviewAvatar account={socialAccount} className="size-8 text-xs" />
            <span className="truncate font-medium">{socialAccount.handle_label}</span>
            <span className="ml-auto shrink-0 rounded-full bg-neutral-900 px-2.5 py-1 text-xs font-medium text-white" data-testid="youtube-preview-subscribe">{t('Subscribe')}</span>
          </div>
          <DescriptionDetails description={description} className="rounded-lg bg-neutral-100 p-2" />
        </div>
      </article>
    );
  }

  return (
    <PreviewVerticalCard
      data-testid="youtube-preview"
      media={videos}
      actions={[{icon: ThumbsUp, label: t('Like')}, {icon: ThumbsDown, label: t('Dislike')}, {icon: MessageSquare, label: t('Comment')}, {icon: Share2, label: t('Share')}]}
      footer={
        <>
          <div className="flex min-w-0 items-center gap-2">
            <PreviewAvatar account={socialAccount} className="size-8 text-sm" />
            <span className="truncate font-semibold">{socialAccount.handle_label}</span>
            {subscribe}
          </div>
          {title !== '' && <p className="line-clamp-2" data-testid="youtube-preview-title">{title}</p>}
          <DescriptionDetails description={description} />
        </>
      }
      corner={<PreviewAvatar account={socialAccount} square className="size-8 text-sm" />}
    />
  );
}
