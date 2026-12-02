import {Ellipsis, Image as ImageIcon, Upload} from 'lucide-react';

import {useTranslation} from '../../../../lib/i18n';
import {PostMediaPreview, PreviewAvatar, type PreviewProps} from './PreviewParts';

/** The host of the destination link, without `www.`; the text itself when it is not an address (TryPost `PinterestPreview.vue`). */
function linkDomain(link: unknown): string | null {
  if (typeof link !== 'string' || link.trim() === '') return null;
  try {
    return new URL(link).hostname.replace(/^www\./, '');
  } catch {
    return link;
  }
}

/** Pinterest's pin: the media on a 2:3 card, the link host, the Save pill, the title and the description, then the account (TryPost `PinterestPreview.vue`). */
export function PinterestPreview({socialAccount, content, media, meta = {}}: PreviewProps) {
  const {t} = useTranslation();
  const domain = linkDomain(meta.link);
  const title = typeof meta.title === 'string' ? meta.title : '';
  return (
    <article className="space-y-3 p-4 text-[15px] leading-5" data-testid="pinterest-preview">
      <div className="relative aspect-[2/3] overflow-hidden rounded-2xl bg-neutral-100" data-testid="pinterest-preview-media">
        <PostMediaPreview media={media} placeholderIcon={ImageIcon} showArrows={media.length > 1} mediaClass="size-full bg-black object-cover" />
      </div>
      {domain !== null && <p className="truncate text-[13px] text-neutral-500" data-testid="pinterest-preview-link">{domain}</p>}
      <div className="flex items-center gap-4">
        <Ellipsis className="size-5" aria-hidden />
        <Upload className="size-5" aria-hidden />
        <span className="ml-auto rounded-full bg-red-600 px-4 py-2 text-sm font-semibold text-white" data-testid="pinterest-preview-save">{t('Save')}</span>
      </div>
      {title !== '' && <p className="line-clamp-2 text-[17px] font-semibold leading-6" data-testid="pinterest-preview-title">{title}</p>}
      {content !== '' && <p className="line-clamp-3 text-neutral-500" data-testid="pinterest-preview-description">{content}</p>}
      <div className="flex items-center gap-2 text-sm font-medium">
        <PreviewAvatar account={socialAccount} className="size-8 text-xs" />
        <span className="truncate">{socialAccount.display_label}</span>
      </div>
    </article>
  );
}
