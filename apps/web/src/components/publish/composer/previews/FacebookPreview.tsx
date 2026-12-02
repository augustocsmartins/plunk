import {facebookLinkPreviewUrl, plainText} from '@plunk/shared';
import {Ellipsis, Globe, MessageCircle, Share2, ThumbsUp} from 'lucide-react';

import {useTranslation} from '../../../../lib/i18n';
import type {MediaItem} from '../../../../lib/composer/types';
import {isVideo} from '../../../../lib/media/mediaType';
import {PostMediaPreview, PreviewAvatar, type PreviewProps, PreviewStoryHeader, PreviewText, PreviewVerticalCard, PreviewVideo} from './PreviewParts';

const TEXT_LIMIT = 110;

/** The tile classes of the feed collage (TryPost `PreviewMedia` `collage`): up to five tiles on a six-column grid, `+n` on the fifth. */
export function collageTiles(count: number): Array<{span: string; more: number}> {
  return Array.from({length: Math.min(count, 5)}, (_, index) => {
    const span =
      count === 3 ? (index === 0 ? 'col-span-6 aspect-[2/1]' : 'col-span-3 aspect-square') : count >= 5 ? (index < 2 ? 'col-span-3 aspect-square' : 'col-span-2 aspect-square') : count === 2 ? 'col-span-3 aspect-[1/2]' : 'col-span-3 aspect-square';
    return {span, more: count > 5 && index === 4 ? count - 5 : 0};
  });
}

/** Several photos laid out as Facebook's feed collage, not stacked. */
export function FacebookMediaCollage({media}: {media: MediaItem[]}) {
  const tiles = collageTiles(media.length);
  return (
    <div className="grid grid-cols-6 gap-0.5 overflow-hidden" data-testid="preview-media-collage">
      {tiles.map((tile, index) => {
        const item = media[index]!;
        return (
          <div key={item.id} className={`relative overflow-hidden bg-neutral-100 ${tile.span}`} data-testid="preview-media-collage-tile">
            {isVideo(item) ? <PreviewVideo item={item} className="size-full object-cover" /> : <img src={item.url} alt={item.original_filename ?? ''} className="size-full object-cover" />}
            {tile.more > 0 && <span className="absolute inset-0 flex items-center justify-center bg-black/50 text-2xl font-medium text-white" data-testid="preview-media-collage-more">+{tile.more}</span>}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Facebook's own chrome around the post (TryPost `FacebookPreview.vue`): a feed post with its square avatar, the Page name, the text cut
 * at 110 characters, the collage of its photos, the card of the link Facebook will unfurl, and Like / Comment / Share; a Reel with its
 * rail; a Story with its header. The link card shows only for a text post (media hides it) whose link preview was not turned off.
 */
export function FacebookPreview({socialAccount, content, media, contentType, meta = {}}: PreviewProps) {
  const {t} = useTranslation();

  if (contentType === 'facebook_reel') {
    return (
      <PreviewVerticalCard
        data-testid="facebook-reel-preview"
        media={media}
        actions={[{icon: ThumbsUp}, {icon: MessageCircle}, {icon: Share2}, {icon: Ellipsis}]}
        footer={
          <>
            <div className="flex items-center gap-2 font-semibold"><PreviewAvatar account={socialAccount} className="size-8 text-xs" /><span className="truncate">{socialAccount.display_label}</span></div>
            {content && <p className="truncate">{plainText(content)}</p>}
          </>
        }
      />
    );
  }

  if (contentType === 'facebook_story') {
    return <PreviewVerticalCard data-testid="facebook-story-preview" media={media} top={<PreviewStoryHeader account={socialAccount} name={socialAccount.display_label} />} />;
  }

  const text = plainText(content);
  const shown = Array.from(text).length > TEXT_LIMIT ? `${Array.from(text).slice(0, TEXT_LIMIT).join('').trimEnd()}` : text;
  const link = media.length === 0 && meta.link_preview !== false ? facebookLinkPreviewUrl(text) : null;
  const linkHost = link === null ? null : (() => {
    try {
      return new URL(link).hostname.replace(/^www\./, '');
    } catch {
      return link;
    }
  })();

  return (
    <article className="text-[13px] leading-[18px]" data-testid="facebook-preview">
      <div className="flex items-start gap-2.5 px-3 pt-3">
        <PreviewAvatar account={socialAccount} square className="size-10 text-xs" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold" data-testid="facebook-preview-name">{socialAccount.display_label}</p>
          <p className="flex items-center gap-1 text-xs text-neutral-500">{t('Just now')} <Globe className="size-3" aria-hidden="true" /></p>
        </div>
        <Ellipsis className="size-5 shrink-0 text-neutral-500" aria-hidden="true" />
      </div>
      {text.trim() !== '' && (
        <p className="px-3 pb-2 pt-2" data-testid="facebook-preview-text">
          <PreviewText text={shown} />
          {shown !== text && <>… <span className="text-neutral-500">{t('more')}</span></>}
        </p>
      )}
      {media.length > 1 ? (
        <FacebookMediaCollage media={media} />
      ) : media.length === 1 ? (
        <div className="relative w-full overflow-hidden bg-neutral-100"><PostMediaPreview media={media} showArrows={false} showDots={false} mediaClass="max-h-[28rem] w-full object-cover" /></div>
      ) : null}
      {linkHost !== null && (
        <div className="border-y bg-neutral-100 px-4 py-2.5" data-testid="facebook-preview-link-card">
          <p className="text-xs uppercase text-neutral-500">{linkHost}</p>
        </div>
      )}
      <div className="flex items-center justify-around border-t px-3 py-2 text-neutral-700" data-testid="facebook-preview-actions">
        <span className="flex items-center gap-1.5"><ThumbsUp className="size-[18px]" strokeWidth={1.75} />{t('Like')}</span>
        <span className="flex items-center gap-1.5"><MessageCircle className="size-[18px]" strokeWidth={1.75} />{t('Comment')}</span>
        <span className="flex items-center gap-1.5"><Share2 className="size-[18px]" strokeWidth={1.75} />{t('Share')}</span>
      </div>
    </article>
  );
}
