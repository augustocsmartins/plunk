import type {PostCardDto} from '@plunk/types';
import {Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger} from '@plunk/ui';
import {ArrowBigUpDash, ArrowDown, ArrowUp, Copy, FileInput, Link as LinkIcon, Maximize2, MoreVertical, Repeat, RotateCw, Send, Share2, Trash2} from 'lucide-react';

import {useTranslation} from '../../../lib/i18n';
import {postPermalink} from '../../../lib/publish/postCard';
import {Hint} from './Hint';
import {usePostActions} from './PostActionsContext';

export type PostCardMenuAction = 'retry' | 'recurrence' | 'publish_now' | 'move_drafts' | 'duplicate' | 'details' | 'share_link' | 'copy_link' | 'move_top' | 'move_up' | 'move_down' | 'delete';

/** The card's menu: what applies to the post's status, in the order of TryPost's `PostCardMenu`. Moves show only for a scheduled post of a queue. */
export function PostCardMenu({post, testKey, canMoveToTop = false, canMoveUp = false, canMoveDown = false, movable = true, details = true, triggerTestId, recurrence = false, onSelect}: {
  post: PostCardDto;
  testKey: string;
  canMoveToTop?: boolean;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  movable?: boolean;
  details?: boolean;
  triggerTestId?: string | null;
  /** Whether the caller opens the recurrence dialog (the cards of the list do). */
  recurrence?: boolean;
  onSelect: (action: PostCardMenuAction) => void;
}) {
  const {t} = useTranslation();
  const {canPublishDirectly} = usePostActions();
  const scheduled = post.status === 'scheduled';
  const draft = post.status === 'draft';
  const permalink = postPermalink(post);
  const isMovable = canPublishDirectly && scheduled && movable;
  const item = (action: PostCardMenuAction, label: string, icon: React.ReactNode, extra: {disabled?: boolean; destructive?: boolean} = {}) => (
    <DropdownMenuItem key={action} disabled={extra.disabled} className={extra.destructive ? 'text-red-600 focus:text-red-700' : undefined} data-testid={`post-${action === 'details' ? 'details-open' : action.replaceAll('_', '-')}-${testKey}`} onSelect={() => onSelect(action)}>
      {icon}{label}
    </DropdownMenuItem>
  );
  return (
    <Hint label={t('More actions')} testId={`post-card-menu-tooltip-${testKey}`}>
      <span className="inline-flex">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" className="data-[state=open]:bg-neutral-100" aria-label={t('More actions')} data-testid={triggerTestId ?? `post-card-menu-${testKey}`}>
              <MoreVertical className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" data-testid={`post-card-menu-content-${testKey}`}>
            {post.canRetry && item('retry', t('Try again'), <RotateCw className="mr-2 size-4" />)}
            {draft && canPublishDirectly && item('publish_now', t('Publish Now'), <Send className="mr-2 size-4" />)}
            {scheduled && item('move_drafts', t('Move to Drafts'), <FileInput className="mr-2 size-4" />)}
            {recurrence && scheduled && post.scheduledAt && (canPublishDirectly || post.recurrence) && item('recurrence', post.recurrence ? t('Edit Recurrence') : t('Make Recurring'), <Repeat className="mr-2 size-4" />)}
            {item('duplicate', t('Duplicate Post'), <Copy className="mr-2 size-4" />)}
            {details && item('details', t('Post Details'), <Maximize2 className="mr-2 size-4" />)}
            {permalink && (
              <>
                <DropdownMenuSeparator />
                {item('share_link', t('Share link in a post'), <Share2 className="mr-2 size-4" />)}
                {item('copy_link', t('Copy link'), <LinkIcon className="mr-2 size-4" />)}
              </>
            )}
            {isMovable && (
              <>
                <DropdownMenuSeparator />
                {item('move_top', t('Move to top'), <ArrowBigUpDash className="mr-2 size-4" />, {disabled: !canMoveToTop})}
                {item('move_up', t('Move up'), <ArrowUp className="mr-2 size-4" />, {disabled: !canMoveUp})}
                {item('move_down', t('Move down'), <ArrowDown className="mr-2 size-4" />, {disabled: !canMoveDown})}
              </>
            )}
            {post.canDelete && (
              <>
                <DropdownMenuSeparator />
                {item('delete', t('Delete Post'), <Trash2 className="mr-2 size-4" />, {destructive: true})}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </Hint>
  );
}
