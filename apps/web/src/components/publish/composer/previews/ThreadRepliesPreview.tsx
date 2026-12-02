import {contentTypeNetwork, maxThreadReplies, sanitizeContent} from '@plunk/shared';
import type {ContentType} from '@plunk/shared';

import {threadRepliesOf} from '../../../../lib/composer/threadReplies';
import {isVideo} from '../../../../lib/media/mediaType';
import type {MediaItem} from '../../../../lib/composer/types';
import {PreviewAvatar, type PreviewAccount, PreviewText} from './PreviewParts';
import {ThreadsPreviewPoll} from './ThreadsPreviewPoll';

/**
 * The replies of a thread under its post, as the network will publish them (TryPost `ThreadRepliesPreview`): each reply's text through
 * the network's sanitizer, its media and its poll. Only a network that chains replies draws a thread (Threads); Instagram's single first
 * comment is drawn inside its own preview, and a post type that takes no replies (a ghost post) omits them.
 */
export function ThreadRepliesPreview({socialAccount, contentType, meta}: {socialAccount: PreviewAccount; contentType?: string; meta?: Record<string, unknown>}) {
  if (!contentType || contentTypeNetwork(contentType as ContentType) !== 'THREADS' || maxThreadReplies(contentType as ContentType) === 0) return null;
  const replies = threadRepliesOf(meta);
  if (replies.length === 0) return null;
  return (
    <div className="space-y-3 border-t px-4 py-3" data-testid="preview-thread-replies">
      {replies.map((reply, index) => {
        const text = sanitizeContent(reply.text, 'THREADS');
        const media = reply.media as MediaItem[];
        return (
          <div key={reply.key ?? index} className="flex gap-3" data-testid={`preview-thread-reply-${index}`}>
            <PreviewAvatar account={socialAccount} className="size-8 text-xs" />
            <div className="min-w-0 flex-1 text-[13px] leading-[18px]">
              <p className="truncate font-semibold">{socialAccount.username || socialAccount.handle_label}</p>
              {text.trim() !== '' && <p data-testid={`preview-thread-reply-${index}-text`}><PreviewText text={text} /></p>}
              {media.length > 0 && (
                <div className="mt-2 flex gap-1 overflow-hidden rounded-lg">
                  {media.slice(0, 3).map((item, position) => (isVideo(item) ? <video key={position} src={item.url} className="h-24 w-24 object-cover" /> : <img key={position} src={item.url} alt="" className="h-24 w-24 object-cover" />))}
                </div>
              )}
              {reply.poll && <ThreadsPreviewPoll options={reply.poll.options} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}
