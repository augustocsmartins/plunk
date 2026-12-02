import {Send} from 'lucide-react';

import {useTranslation} from '../../../../lib/i18n';
import {PostMediaPreview, PreviewAvatar, type PreviewProps, PreviewText} from './PreviewParts';

/** One album takes ten files: the publisher sends the first ten and drops the rest (TryPost `TelegramPublisher::ALBUM_CHUNK`). */
export const TELEGRAM_MAX_MEDIA = 10;

/**
 * Telegram's look (TryPost `TelegramPreview.vue`, a stacked text post): the channel's avatar and name above the message, the media of
 * the album (the first ten) and the text. More than ten files get a note, since the rest is dropped silently when publishing.
 */
export function TelegramPreview({socialAccount, content, media}: PreviewProps) {
  const {t} = useTranslation();
  const sent = media.slice(0, TELEGRAM_MAX_MEDIA);
  const dropped = media.length - sent.length;
  return (
    <div className="flex flex-col gap-3 p-4" data-testid="telegram-preview">
      <div className="flex items-center gap-2">
        <PreviewAvatar account={socialAccount} className="size-8" />
        <div className="min-w-0 leading-tight">
          <p className="truncate text-sm font-medium">{socialAccount.display_label}</p>
          <p className="truncate text-xs text-neutral-500">{socialAccount.handle_label}</p>
        </div>
        <Send className="ml-auto size-4 shrink-0 text-sky-500" aria-hidden />
      </div>
      {sent.length > 0 && (
        <div className="relative aspect-square overflow-hidden rounded-lg bg-neutral-100" data-testid="telegram-preview-media">
          <PostMediaPreview media={sent} />
        </div>
      )}
      {content.trim() !== '' && <p className="whitespace-pre-wrap text-sm" data-testid="telegram-preview-text"><PreviewText text={content} /></p>}
      {dropped > 0 && <p className="text-xs text-amber-700" data-testid="telegram-preview-media-cap">{t('Telegram sends up to 10 files. The last {count} will not be sent.', {count: dropped})}</p>}
    </div>
  );
}
