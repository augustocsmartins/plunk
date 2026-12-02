import {Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {AlertTriangle} from 'lucide-react';

import {useTranslation} from '../../lib/i18n';

/** The key `errorContext` carries when Instagram did not return the post's id and the first comment was left out (`COMMENT_SKIPPED`). */
export const INSTAGRAM_COMMENT_SKIPPED = 'instagram_comment_skipped';

/** Whether a sent post's first comment was skipped: it had one and the publication says so. */
export const commentWasSkipped = (post: {meta?: Record<string, unknown> | null; errorContext?: Record<string, unknown> | null}): boolean => post.errorContext?.[INSTAGRAM_COMMENT_SKIPPED] === true && Array.isArray(post.meta?.thread_replies) && (post.meta!.thread_replies as unknown[]).length > 0;

/**
 * The warning on a sent Instagram post card whose first comment was not added (TryPost `publish.instagram_comment_warning`): a
 * badge that opens a popover saying what happened and what to do. Shows nothing when the comment went out.
 */
export function InstagramCommentWarningCard({postId, post, skipped}: {postId: string; post?: {meta?: Record<string, unknown> | null; errorContext?: Record<string, unknown> | null}; skipped?: boolean}) {
  const {t} = useTranslation();
  if (!(skipped ?? (post ? commentWasSkipped(post) : false))) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" data-testid={`post-comment-warning-${postId}`} className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800">
          <AlertTriangle className="size-3.5" aria-hidden="true" />
          {t('Warning')}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-1" data-testid={`post-comment-warning-popover-${postId}`}>
        <p className="text-sm font-semibold">{t('First comment not added')}</p>
        <p className="text-sm text-neutral-500">{t("Instagram didn't return this post's ID, so Plunk couldn't add your first comment. Add it on Instagram.")}</p>
      </PopoverContent>
    </Popover>
  );
}
