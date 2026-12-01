import {Button} from '@plunk/ui';
import {MessageSquarePlus, X} from 'lucide-react';

import {useTranslation} from '../../../../lib/i18n';
import {commentUnavailableMessage, newThreadReply, repliesEnabled, replyRemaining, threadRepliesOf, withReplies} from '../../../../lib/composer/threadReplies';
import {INSTAGRAM_FIRST_COMMENT_MAX_LENGTH} from '@plunk/shared';
import {RowError, SettingsRow, SettingsSection} from './SettingsRow';
import {metaIssue, type NetworkSettingsProps} from './registry';

/**
 * The first comment of an Instagram post (TryPost's thread of one comment): one text comment, never on a story, never with media,
 * counted the way the publisher sends it. A channel connected without the comment grant keeps the comment but cannot publish it,
 * and says so with a reconnect action for whoever manages channels.
 */
export function FirstCommentField({account: anchor, accounts = [anchor], contentType, meta, issues, disabled, onMeta, canManageAccounts = false, onReconnect}: NetworkSettingsProps) {
  const {t} = useTranslation();
  const replies = threadRepliesOf(meta);
  const comment = replies[0];
  // A card of several channels warns about the first one that lacks the comment grant.
  const account = accounts.find(candidate => !repliesEnabled(candidate)) ?? anchor;
  const enabled = repliesEnabled(account);
  const unavailable = commentUnavailableMessage(contentType, true);
  const error = metaIssue(issues, 'thread_replies');
  const permission = account.missing_permissions.thread_replies;

  if (contentType === 'instagram_story' && !comment) return null;
  if (unavailable && contentType === 'instagram_story' && comment) {
    return (
      <SettingsSection>
        <p className="text-sm text-amber-700" data-testid="instagram-first-comment-unavailable">{t(unavailable)}</p>
        <Button type="button" size="sm" variant="outline" data-testid="instagram-first-comment-remove" onClick={() => onMeta(withReplies(meta, []))}>{t('Remove comment')}</Button>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection>
      <SettingsRow label={t('Your comment')} alignTop={Boolean(comment)}>
        {!comment ? (
          <Button type="button" variant="outline" size="sm" data-testid="thread-start" disabled={disabled} onClick={() => onMeta(withReplies(meta, [newThreadReply()]))}>
            <MessageSquarePlus className="size-4" />
            {t('Add first comment')}
          </Button>
        ) : (
          <div className="space-y-1">
            <div className="flex items-start gap-2">
              <textarea
                value={comment.text}
                rows={2}
                disabled={disabled}
                data-testid="thread-reply-0"
                placeholder={t('Add a link or more context')}
                aria-label={t('Your comment')}
                aria-invalid={replyRemaining(comment, INSTAGRAM_FIRST_COMMENT_MAX_LENGTH) < 0 || Boolean(error) ? true : undefined}
                onChange={event => onMeta(withReplies(meta, [{...comment, text: event.target.value}]))}
                className="min-h-16 w-full resize-y rounded-md border bg-transparent p-2 text-sm outline-none focus:ring-1"
              />
              <button type="button" data-testid="thread-reply-remove-0" aria-label={t('Remove comment')} disabled={disabled} onClick={() => onMeta(withReplies(meta, []))} className="flex size-6 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100">
                <X className="size-4" />
              </button>
            </div>
            <p className={`text-xs ${replyRemaining(comment, INSTAGRAM_FIRST_COMMENT_MAX_LENGTH) < 0 ? 'text-red-600' : 'text-neutral-500'}`} data-testid="thread-reply-counter">{replyRemaining(comment, INSTAGRAM_FIRST_COMMENT_MAX_LENGTH)}</p>
            <RowError message={error} />
            {!enabled && permission && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900" data-testid={`channel-permission-warning-${account.id}`}>
                <p>{canManageAccounts ? permission.message : permission.memberMessage}</p>
                {canManageAccounts && onReconnect && (
                  <Button type="button" size="sm" variant="outline" className="mt-2" data-testid={`channel-permission-warning-${account.id}-reconnect`} onClick={onReconnect}>{t('Save draft & reconnect')}</Button>
                )}
              </div>
            )}
          </div>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
