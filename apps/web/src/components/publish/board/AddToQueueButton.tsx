import type {PostCardDto, PublishChannelSummary} from '@plunk/types';
import {Button, Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {ListOrdered} from 'lucide-react';
import Link from 'next/link';
import {useState} from 'react';

import {useTranslation} from '../../../lib/i18n';
import {Hint} from './Hint';
import {usePostActions} from './PostActionsContext';

/**
 * "Add to queue" on a draft's card: with posting times it puts the draft in the channel's next free time; without them it explains how to set
 * the queue up (admins get the link to the channel's posting times, members are told to ask one) (TryPost `AddToQueueButton`).
 */
export function AddToQueueButton({post, account}: {post: PostCardDto; account: PublishChannelSummary}) {
  const {t} = useTranslation();
  const actions = usePostActions();
  const [open, setOpen] = useState(false);
  const button = (
    <Button type="button" variant="outline" data-testid={`post-add-to-queue-${post.id}`} onClick={account.hasPostingSchedule ? () => void actions.schedule(post, 'queue_next') : undefined}>
      <ListOrdered className="size-4" />{t('Add to queue')}
    </Button>
  );
  if (account.hasPostingSchedule) return <Hint label={t("Add to the channel's next free posting time.")} testId={`post-add-to-queue-tooltip-${post.id}`}>{button}</Hint>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{button}</PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-80 space-y-3" data-testid={`post-queue-setup-${post.id}`}>
        <p className="text-sm font-semibold">{t("You haven't set up this channel's queue yet")}</p>
        <p className="text-sm text-neutral-500">{actions.canManageAccounts ? t("To add posts to the queue, set this channel's posting times. Each queued post goes out at the next open time.") : t("To add posts to the queue, a workspace admin needs to set this channel's posting times.")}</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" data-testid={`post-queue-setup-not-now-${post.id}`} onClick={() => setOpen(false)}>{t('Not now')}</Button>
          {actions.canManageAccounts && <Button asChild size="sm" data-testid={`post-queue-setup-action-${post.id}`}><Link href={actions.postingTimesHref(account.id)}>{t('Set posting times')}</Link></Button>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
