import {Button} from '@plunk/ui';
import {BarChart3, MessageSquarePlus, X} from 'lucide-react';

import {editablePollOptions} from '../../../../lib/composer/threadsSettings';
import {newThreadReply, repliesEnabled, replyRemaining, type ThreadReply, threadRepliesOf, withReplies} from '../../../../lib/composer/threadReplies';
import {useTranslation} from '../../../../lib/i18n';
import {maxContentLength, maxThreadReplies} from '@plunk/shared';
import type {ContentType} from '@plunk/shared';
import {PollChoices} from './PollChoices';
import {metaIssue, type NetworkSettingsProps} from './registry';
import {RowError, SettingsRow, SettingsSection} from './SettingsRow';

const GHOST_MESSAGE = "A ghost post can't have replies. Remove the replies or switch the post type to Thread.";

/**
 * The thread of a Threads post (TryPost `ThreadRepliesField.vue`): up to 24 replies, each under the one before it, written as text, as
 * a poll (the text is its question) or with the media it already holds. A reply that carries media cannot become a poll, and says
 * why. A ghost post takes none. A channel connected without the replies grant keeps the thread but cannot publish it.
 */
export function ThreadRepliesField({account: anchor, accounts = [anchor], contentType, meta, issues, disabled, onMeta, canManageAccounts = false, onReconnect}: NetworkSettingsProps) {
  const {t} = useTranslation();
  const replies = threadRepliesOf(meta);
  const account = accounts.find(candidate => !repliesEnabled(candidate)) ?? anchor;
  const permission = account.missing_permissions.thread_replies;
  const max = maxThreadReplies(contentType as ContentType);
  const limit = maxContentLength('THREADS');
  const write = (next: ThreadReply[]) => onMeta(withReplies(meta, next));
  const change = (index: number, patch: Partial<ThreadReply>) => write(replies.map((reply, position) => (position === index ? {...reply, ...patch} : reply)));

  if (contentType === 'threads_ghost_post') {
    if (replies.length === 0) return null;
    return (
      <SettingsSection>
        <p className="text-sm text-amber-700" data-testid="threads-replies-unavailable">{t(GHOST_MESSAGE)}</p>
        <Button type="button" size="sm" variant="outline" data-testid="threads-replies-remove" onClick={() => write([])}>{t('Remove replies')}</Button>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection>
      <SettingsRow label={t('Replies')} alignTop={replies.length > 0}>
        <div className="space-y-3">
          {replies.map((reply, index) => {
            const base = `thread-reply-${index}`;
            const remaining = replyRemaining(reply, limit);
            const error = metaIssue(issues, `thread_replies.${index}`);
            return (
              <div key={reply.key ?? index} className="space-y-1" data-testid={`${base}-card`}>
                <div className="flex items-start gap-2">
                  <textarea
                    value={reply.text}
                    rows={2}
                    disabled={disabled}
                    data-testid={base}
                    placeholder={reply.poll ? t('Write the poll question') : t('Add to the thread')}
                    aria-label={t('Reply {number}', {number: index + 1})}
                    aria-invalid={remaining < 0 || Boolean(error) ? true : undefined}
                    onChange={event => change(index, {text: event.target.value})}
                    className="min-h-16 w-full resize-y rounded-md border bg-transparent p-2 text-sm outline-none focus:ring-1"
                  />
                  <button type="button" data-testid={`thread-reply-remove-${index}`} aria-label={t('Remove reply')} disabled={disabled} onClick={() => write(replies.filter((_, position) => position !== index))} className="flex size-6 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100">
                    <X className="size-4" />
                  </button>
                </div>
                {reply.media.length > 0 && <p className="text-xs text-neutral-500" data-testid={`${base}-media-count`}>{t('{count} media attached', {count: reply.media.length})}</p>}
                {reply.poll ? (
                  <div className="space-y-2">
                    <PollChoices prefix={`${base}-poll`} options={editablePollOptions(reply.poll.options)} disabled={disabled} onChange={options => change(index, {poll: {...reply.poll, options}})} />
                    <Button type="button" variant="ghost" size="sm" disabled={disabled} data-testid={`${base}-poll-remove`} onClick={() => change(index, {poll: undefined})}>{t('Remove poll')}</Button>
                  </div>
                ) : reply.media.length > 0 ? (
                  <button type="button" disabled data-testid={`${base}-poll-disabled`} aria-label={t('A poll takes no media. Remove the media to add a poll.')} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs text-neutral-400">
                    <BarChart3 className="size-3.5" />
                    {t('Add poll')}
                  </button>
                ) : (
                  <button type="button" disabled={disabled} data-testid={`${base}-poll`} onClick={() => change(index, {poll: {options: ['', '']}})} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-neutral-50">
                    <BarChart3 className="size-3.5" />
                    {t('Add poll')}
                  </button>
                )}
                <p className={`text-xs ${remaining < 0 ? 'text-red-600' : 'text-neutral-500'}`} data-testid={`${base}-counter`}>{remaining}</p>
                <RowError message={error} />
              </div>
            );
          })}
          {replies.length < max && (
            <Button type="button" variant="outline" size="sm" data-testid={replies.length === 0 ? 'thread-start' : 'thread-add'} disabled={disabled} onClick={() => write([...replies, newThreadReply()])}>
              <MessageSquarePlus className="size-4" />
              {replies.length === 0 ? t('Start a thread') : t('Add reply')}
            </Button>
          )}
          <RowError message={metaIssue(issues, 'thread_replies') && !replies.some((_, index) => metaIssue(issues, `thread_replies.${index}`)) ? metaIssue(issues, 'thread_replies') : null} />
          {replies.length > 0 && permission && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900" data-testid={`channel-permission-warning-${account.id}`}>
              <p>{canManageAccounts ? permission.message : permission.memberMessage}</p>
              {canManageAccounts && onReconnect && (
                <Button type="button" size="sm" variant="outline" className="mt-2" data-testid={`channel-permission-warning-${account.id}-reconnect`} onClick={onReconnect}>{t('Save draft & reconnect')}</Button>
              )}
            </div>
          )}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
