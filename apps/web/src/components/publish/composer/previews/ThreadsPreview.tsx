import {Ellipsis, Heart, Mail, MessageCircle, Plus, Repeat2, RotateCcw, Send} from 'lucide-react';

import {previewPollOf} from '../../../../lib/composer/threadsSettings';
import {useTranslation} from '../../../../lib/i18n';
import {PostMediaPreview, PreviewAvatar, type PreviewProps, PreviewText} from './PreviewParts';
import {ThreadRepliesPreview} from './ThreadRepliesPreview';
import {ThreadsPreviewPoll} from './ThreadsPreviewPoll';

/**
 * Threads's own look (TryPost `ThreadsPreview.vue`): the avatar with its plus badge, the username, the text with links and tags
 * told apart, the media, the four actions. A poll draws its choices under the text. A ghost post is a dashed bubble with no media and
 * says it disappears; a poll or a ghost post shows no link card. The thread of replies follows under the post.
 */
export function ThreadsPreview({socialAccount, content, media, contentType, meta = {}}: PreviewProps) {
  const {t} = useTranslation();
  const ghost = contentType === 'threads_ghost_post';
  const poll = previewPollOf(contentType, meta);
  const shown = ghost ? [] : media;
  return (
    <div data-testid="threads-preview">
      <article className="flex gap-3 p-4 text-[13px] leading-[18px]">
        <span className="relative shrink-0 self-start">
          <PreviewAvatar account={socialAccount} className="size-9" />
          <span className="absolute -bottom-1 -right-1 flex size-4 items-center justify-center rounded-full bg-neutral-900 text-white ring-2 ring-white"><Plus className="size-2.5" strokeWidth={3} /></span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center">
            <p className="truncate font-semibold">{socialAccount.username || socialAccount.handle_label}</p>
            {ghost && <Ellipsis className="ml-auto size-4 shrink-0" />}
          </div>
          {content.trim() !== '' && (
            <p data-testid={ghost ? 'threads-ghost-bubble' : 'threads-preview-text'} className={ghost ? 'mt-1.5 w-fit rounded-2xl border border-dashed px-3 py-2' : 'mt-0.5'}>
              <PreviewText text={content} />
            </p>
          )}
          {shown.length > 0 && (
            <div className="relative mt-2 aspect-square overflow-hidden rounded-xl bg-neutral-100" data-testid="threads-preview-media">
              <PostMediaPreview media={shown} />
            </div>
          )}
          {poll && <ThreadsPreviewPoll options={poll} />}
          {ghost ? (
            <div className="flex items-center gap-6 pt-1 text-neutral-500">
              <Heart className="size-[18px]" strokeWidth={1.75} />
              <Mail className="size-[18px]" strokeWidth={1.75} />
              <span className="flex items-center gap-1.5 text-xs text-neutral-900" data-testid="threads-ghost-expiry"><RotateCcw className="size-4" strokeWidth={1.75} />{t('Disappears in 24 hours')}</span>
            </div>
          ) : (
            <div className="flex items-center gap-4 pt-2 text-neutral-500" data-testid="threads-preview-actions">
              <Heart className="size-[18px]" strokeWidth={1.75} />
              <MessageCircle className="size-[18px]" strokeWidth={1.75} />
              <Repeat2 className="size-[18px]" strokeWidth={1.75} />
              <Send className="size-[18px]" strokeWidth={1.75} />
            </div>
          )}
        </div>
      </article>
      <ThreadRepliesPreview socialAccount={socialAccount} contentType={contentType} meta={meta} />
    </div>
  );
}
